import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  AgentInfo,
  AttachmentItem,
  AuthMethodInfo,
  ElicitationChoiceOption,
  ElicitationFieldSchema,
  PendingElicitationRequest,
  PendingPermissionRequest,
  PermissionOption,
  ProtocolLogEntry,
  ServerStatus,
  ServerToClientMessage,
  SessionModeInfo,
  SessionState,
} from '@agy-client/shared';
import { AcpTransport, type JsonRpcNotification, type JsonRpcRequest } from './acp-transport.js';
import {
  loadCcSwitchProfiles,
  parsePreferredModel,
  pickDefaultProfile,
  type ResolvedCcSwitchProfile,
} from './cc-switch-service.js';
import { SessionStore, normalizeLocations, normalizeToolContent } from './session-store.js';
import { createCheckpoint, listCheckpoints } from './checkpoint-service.js';
import { loadPreferences, rememberModelChoice, savePreferences } from './preferences-service.js';
import type { SettingsContext } from './settings-service.js';
import { getRecentWorkspaces, normalizeFsPath, recordRecentWorkspace } from './workspace-service.js';

interface PendingPermissionEntry {
  rpcId: string | number;
  request: PendingPermissionRequest;
}

interface PendingElicitationEntry {
  rpcId: string | number;
  request: PendingElicitationRequest;
}

function parseElicitationFields(rawSchema: unknown): {
  title: string | null;
  description: string | null;
  fields: ElicitationFieldSchema[];
} {
  if (!rawSchema || typeof rawSchema !== 'object') {
    return { title: null, description: null, fields: [] };
  }
  const schema = rawSchema as Record<string, unknown>;
  const requiredSet = new Set<string>(
    Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === 'string') : [],
  );
  const props =
    schema.properties && typeof schema.properties === 'object'
      ? (schema.properties as Record<string, unknown>)
      : {};
  const fields: ElicitationFieldSchema[] = [];

  for (const [key, rawProp] of Object.entries(props)) {
    if (!rawProp || typeof rawProp !== 'object') continue;
    const p = rawProp as Record<string, unknown>;
    const rawType = typeof p.type === 'string' ? p.type : 'string';
    const type: ElicitationFieldSchema['type'] =
      rawType === 'number' || rawType === 'integer' || rawType === 'boolean' || rawType === 'array'
        ? rawType
        : 'string';

    let options: ElicitationChoiceOption[] | undefined;
    if (Array.isArray(p.enum)) {
      const enumNames = Array.isArray(p.enumNames) ? p.enumNames : [];
      options = p.enum.map((val, idx) => ({
        value: String(val),
        label: typeof enumNames[idx] === 'string' ? String(enumNames[idx]) : String(val),
      }));
    } else if (Array.isArray(p.oneOf)) {
      options = p.oneOf
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          value: String(item.const ?? item.value ?? ''),
          label: String(item.title ?? item.const ?? item.value ?? ''),
        }))
        .filter((o) => o.value.length > 0);
    } else if (type === 'array' && p.items && typeof p.items === 'object') {
      const items = p.items as Record<string, unknown>;
      if (Array.isArray(items.enum)) {
        options = items.enum.map((v) => ({ value: String(v), label: String(v) }));
      } else if (Array.isArray(items.anyOf)) {
        options = items.anyOf
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            value: String(item.const ?? item.value ?? ''),
            label: String(item.title ?? item.const ?? item.value ?? ''),
          }))
          .filter((o) => o.value.length > 0);
      }
    }

    fields.push({
      key,
      type,
      title: typeof p.title === 'string' ? p.title : undefined,
      description: typeof p.description === 'string' ? p.description : undefined,
      required: requiredSet.has(key),
      defaultValue: p.default,
      options: options && options.length > 0 ? options : undefined,
      minLength: typeof p.minLength === 'number' ? p.minLength : undefined,
      maxLength: typeof p.maxLength === 'number' ? p.maxLength : undefined,
      minimum: typeof p.minimum === 'number' ? p.minimum : undefined,
      maximum: typeof p.maximum === 'number' ? p.maximum : undefined,
    });
  }

  return {
    title: typeof schema.title === 'string' ? schema.title : null,
    description: typeof schema.description === 'string' ? schema.description : null,
    fields,
  };
}

export interface AcpManagerConfig {
  defaultCwd: string;
  sandbox: boolean;
  dangerouslySkipPermissions: boolean;
  processPerSession: boolean;
  profileId?: string;
  extraEnv?: NodeJS.ProcessEnv;
}

const MAX_PROTOCOL_LOGS = 250;
const MAX_EMBEDDED_FILE_BYTES = 256 * 1024;

export class AcpManager extends EventEmitter {
  readonly store = new SessionStore();
  private transport: AcpTransport | null = null;
  private config: AcpManagerConfig;
  private status: ServerStatus;
  private protocolLogs: ProtocolLogEntry[] = [];
  private pendingPermissions = new Map<string, PendingPermissionEntry>();
  private pendingElicitations = new Map<string, PendingElicitationEntry>();
  private inFlightTurns = new Map<string, number>();
  private profiles: ResolvedCcSwitchProfile[] = [];
  private activeProfile: ResolvedCcSwitchProfile | null = null;
  private lifecycleLock: Promise<void> = Promise.resolve();

  constructor(config: AcpManagerConfig) {
    super();
    this.config = { ...config };
    this.status = {
      connected: false,
      authenticated: false,
      authRequired: false,
      authMethods: [],
      agentInfo: null,
      defaultCwd: config.defaultCwd,
      sandbox: config.sandbox,
      dangerouslySkipPermissions: config.dangerouslySkipPermissions,
      processPerSession: config.processPerSession,
      activeProfileId: null,
      activeProfile: null,
      availableProfiles: [],
      lastError: null,
    };
  }

  getActiveSettingsContext(): SettingsContext {
    return {
      appDataDir: this.activeProfile?.info.appDataDir ?? null,
      env: this.buildChildEnv(),
    };
  }

  getActiveAiRunContext(): { env: NodeJS.ProcessEnv; model: string | null } {
    const pref = parsePreferredModel(this.activeProfile?.info.defaultModel ?? null);
    return {
      env: this.buildChildEnv(),
      model: pref?.modelHint ?? null,
    };
  }

  private buildChildEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of this.activeProfile?.unsetEnvKeys || []) {
      delete env[k];
    }
    if (this.activeProfile?.env) {
      Object.assign(env, this.activeProfile.env);
    }
    if (this.config.extraEnv) {
      Object.assign(env, this.config.extraEnv);
    }
    return env;
  }

  async reloadProfiles(requestedProfileId?: string): Promise<void> {
    this.profiles = await loadCcSwitchProfiles();
    const targetId =
      requestedProfileId ?? this.config.profileId ?? this.activeProfile?.info.id ?? undefined;
    this.activeProfile = pickDefaultProfile(this.profiles, targetId);
    this.status = {
      ...this.status,
      activeProfileId: this.activeProfile?.info.id ?? null,
      activeProfile: this.activeProfile?.info ?? null,
      availableProfiles: this.profiles.map((p) => p.info),
    };
    this.broadcast({ type: 'status_update', status: this.getStatus() });
  }

  async selectProfile(profileId: string): Promise<void> {
    await this.reloadProfiles(profileId);
    if (!this.activeProfile || this.activeProfile.info.id !== profileId) {
      const exact = this.profiles.find((p) => p.info.id === profileId);
      if (!exact) {
        throw new Error(`cc-switch profile not found: ${profileId}`);
      }
      this.activeProfile = exact;
    }
    await this.restart({
      profileId: this.activeProfile.info.id,
      extraEnv: undefined,
    });
  }

  getStatus(): ServerStatus {
    return { ...this.status };
  }

  getProtocolLogs(): ProtocolLogEntry[] {
    return [...this.protocolLogs];
  }

  getInitPayload(): Extract<ServerToClientMessage, { type: 'init' }> {
    return {
      type: 'init',
      status: this.getStatus(),
      sessions: this.store.getSessionSummaries(),
      activeSessions: this.store.getActiveSessionsRecord(),
      protocolLogs: this.getProtocolLogs(),
    };
  }

  async start(): Promise<void> {
    if (this.transport?.isRunning) return;

    await this.reloadProfiles(this.config.profileId);

    const args = ['acp'];
    if (this.config.sandbox) args.push('--sandbox');
    if (this.config.dangerouslySkipPermissions) args.push('--dangerously-skip-permissions');
    if (this.config.processPerSession) args.push('--process-per-session');

    this.logProtocol('sys', `Spawning: agy ${args.join(' ')}`, {
      cwd: this.config.defaultCwd,
      args,
      profile: this.activeProfile?.info ?? null,
    });

    const mergedEnv: NodeJS.ProcessEnv = {
      ...(this.activeProfile?.env || {}),
      ...(this.config.extraEnv || {}),
    };

    const transport = new AcpTransport({
      command: process.env.AGY_BIN || 'agy',
      args,
      cwd: this.config.defaultCwd,
      env: mergedEnv,
      unsetEnvKeys: this.activeProfile?.unsetEnvKeys,
    });

    this.transport = transport;
    this.wireTransport(transport);
    transport.start();

    try {
      const initResult = (await transport.request('initialize', {
        protocolVersion: 1,
        clientInfo: {
          name: 'Antigravity Web Client',
          version: '0.1.0',
        },
        clientCapabilities: {
          fs: {
            readTextFile: false,
            writeTextFile: false,
          },
          terminal: false,
          elicitation: {
            form: {},
            url: {},
          },
        },
      })) as Record<string, unknown>;

      const agentInfoRaw = initResult.agentInfo as Record<string, unknown> | undefined;
      const agentInfo: AgentInfo | null = agentInfoRaw
        ? {
            name: String(agentInfoRaw.name || 'Antigravity ACP Server'),
            version: String(agentInfoRaw.version || ''),
            title: typeof agentInfoRaw.title === 'string' ? agentInfoRaw.title : null,
          }
        : null;

      const authMethodsRaw = Array.isArray(initResult.authMethods) ? initResult.authMethods : [];
      const authMethods: AuthMethodInfo[] = authMethodsRaw
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
        .map((m) => ({
          id: String(m.id || ''),
          name: String(m.name || m.id || ''),
          description: typeof m.description === 'string' ? m.description : null,
        }))
        .filter((m) => m.id.length > 0);

      this.status = {
        ...this.status,
        connected: true,
        agentInfo,
        authMethods,
        lastError: null,
      };
      this.broadcast({ type: 'status_update', status: this.getStatus() });

      await this.checkOrAutoAuthenticate();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.status = {
        ...this.status,
        connected: false,
        lastError: message,
      };
      this.broadcast({ type: 'status_update', status: this.getStatus() });
      throw err;
    }
  }

  setAutoApprove(enabled: boolean): ServerStatus {
    this.config.dangerouslySkipPermissions = enabled;
    this.status = {
      ...this.status,
      dangerouslySkipPermissions: enabled,
    };
    savePreferences({ dangerouslySkipPermissions: enabled });
    this.logProtocol('sys', `Auto-Approve ${enabled ? 'enabled' : 'disabled'}`, { enabled });

    // If enabling Auto-Approve while permission prompts are already waiting, approve them immediately
    if (enabled && this.pendingPermissions.size > 0) {
      for (const [reqId, entry] of Array.from(this.pendingPermissions.entries())) {
        const allowOpt = this.pickAutoApproveOption(entry.request.options);
        if (allowOpt) {
          this.resolvePermission(reqId, allowOpt.optionId);
        }
      }
    }

    this.broadcast({ type: 'status_update', status: this.getStatus() });
    return this.getStatus();
  }

  private pickAutoApproveOption(options: PermissionOption[]): PermissionOption | undefined {
    return (
      options.find((o) => o.kind === 'allow_once') ||
      options.find((o) => o.kind === 'allow_always') ||
      options.find((o) => o.kind.startsWith('allow')) ||
      options.find((o) => /^allow/i.test(o.optionId) || /^allow/i.test(o.name))
    );
  }

  async restart(opts?: Partial<AcpManagerConfig>): Promise<void> {
    const run = this.lifecycleLock.then(() => this.restartImpl(opts));
    this.lifecycleLock = run.catch(() => {});
    return run;
  }

  private async restartImpl(opts?: Partial<AcpManagerConfig>): Promise<void> {
    const prevProfileId = this.activeProfile?.info.id ?? this.config.profileId;
    const prevOpenSessions = Object.values(this.store.getActiveSessionsRecord()).map((s) => ({
      sessionId: s.sessionId,
      cwd: s.cwd,
    }));

    if (opts) {
      if (opts.defaultCwd !== undefined) this.config.defaultCwd = opts.defaultCwd;
      if (opts.sandbox !== undefined) this.config.sandbox = opts.sandbox;
      if (opts.dangerouslySkipPermissions !== undefined) {
        this.config.dangerouslySkipPermissions = opts.dangerouslySkipPermissions;
      }
      if (opts.processPerSession !== undefined) {
        this.config.processPerSession = opts.processPerSession;
      }
      if (opts.profileId !== undefined) this.config.profileId = opts.profileId;
      if ('extraEnv' in opts) this.config.extraEnv = opts.extraEnv;
    }

    const profileChanged =
      opts?.profileId !== undefined && opts.profileId !== prevProfileId;

    savePreferences({
      sandbox: this.config.sandbox,
      dangerouslySkipPermissions: this.config.dangerouslySkipPermissions,
      processPerSession: this.config.processPerSession,
      profileId: this.config.profileId,
    });

    // Cancel any lingering permission & elicitation requests cleanly
    for (const [reqId, entry] of this.pendingPermissions.entries()) {
      this.store.removePendingPermission(entry.request.sessionId, reqId);
      this.broadcast({
        type: 'permission_resolved',
        requestId: reqId,
        sessionId: entry.request.sessionId,
      });
    }
    this.pendingPermissions.clear();
    for (const [reqId, entry] of this.pendingElicitations.entries()) {
      this.store.removePendingElicitation(entry.request.sessionId, reqId);
      this.broadcast({
        type: 'elicitation_resolved',
        requestId: reqId,
        sessionId: entry.request.sessionId,
      });
    }
    this.pendingElicitations.clear();
    this.inFlightTurns.clear();

    if (this.transport) {
      await this.transport.stop();
      this.transport = null;
    }

    // Reset running status on active sessions since worker restarted
    for (const session of Object.values(this.store.getActiveSessionsRecord())) {
      this.store.removeSession(session.sessionId);
      this.broadcast({ type: 'session_removed', sessionId: session.sessionId });
    }

    this.status = {
      ...this.status,
      connected: false,
      authenticated: false,
      authRequired: false,
      sandbox: this.config.sandbox,
      dangerouslySkipPermissions: this.config.dangerouslySkipPermissions,
      processPerSession: this.config.processPerSession,
      lastError: null,
    };
    this.broadcast({ type: 'status_update', status: this.getStatus() });

    await this.start();

    // Seamlessly restore previously open sessions when staying on the same profile
    if (!profileChanged && this.status.connected && this.status.authenticated) {
      for (const prev of prevOpenSessions) {
        try {
          await this.loadSession(prev.sessionId, prev.cwd);
        } catch {
          // Ignore sessions that could not be reloaded
        }
      }
    }
  }

  async stop(): Promise<void> {
    if (this.transport) {
      await this.transport.stop();
      this.transport = null;
    }
    this.status.connected = false;
  }

  async authenticate(methodId: string, apiKey?: string): Promise<void> {
    if (methodId === 'gemini-api-key' && apiKey && apiKey.trim()) {
      // Restart with the API key injected strictly in child-process memory
      await this.restart({
        extraEnv: { ...this.config.extraEnv, GEMINI_API_KEY: apiKey.trim() },
      });
      return;
    }

    if (!this.transport?.isRunning) {
      await this.start();
    }

    await this.transport!.request('authenticate', { methodId });
    this.status = {
      ...this.status,
      authenticated: true,
      authRequired: false,
      lastError: null,
    };
    this.broadcast({ type: 'status_update', status: this.getStatus() });
    await this.refreshSessions();
  }

  async refreshSessions(cwd?: string): Promise<void> {
    if (!this.transport?.isRunning) return;
    if (cwd) {
      const targetCwd = normalizeFsPath(cwd);
      await this.fetchSessionListForCwd(targetCwd, true);
      return;
    }

    // Aggregate sessions across defaultCwd + recent workspaces so restarting from another folder
    // does not hide historical sessions from other projects.
    const recent = await getRecentWorkspaces().catch(() => []);
    const dirs = Array.from(
      new Set([normalizeFsPath(this.config.defaultCwd), ...recent.slice(0, 6)]),
    );
    for (const dir of dirs) {
      await this.fetchSessionListForCwd(dir, true);
    }
  }

  private async fetchSessionListForCwd(targetCwd: string, replaceOnlyCwd: boolean): Promise<void> {
    if (!this.transport?.isRunning) return;
    try {
      const res = (await this.transport.request('session/list', {
        cwd: targetCwd,
      })) as {
        sessions?: Array<{
          sessionId: string;
          cwd: string;
          title?: string | null;
          updatedAt?: string | null;
        }>;
      };

      this.store.setRemoteSessions(
        Array.isArray(res?.sessions) ? res.sessions : [],
        replaceOnlyCwd ? targetCwd : undefined,
      );
      this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });
    } catch (err) {
      const code = (err as { code?: number })?.code;
      if (code === -32000) {
        this.status = { ...this.status, authenticated: false, authRequired: true };
        this.broadcast({ type: 'status_update', status: this.getStatus() });
      }
    }
  }

  async createSession(cwd?: string, additionalDirectories?: string[]): Promise<SessionState> {
    this.ensureReady();
    const resolvedCwd = normalizeFsPath(cwd || this.config.defaultCwd);
    try {
      const st = await fs.stat(resolvedCwd);
      if (!st.isDirectory()) {
        throw new Error(`Path is not a directory: ${resolvedCwd}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error(`Directory does not exist: ${resolvedCwd}`);
      }
      throw err;
    }

    const extraDirs = (additionalDirectories || [])
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => normalizeFsPath(d));

    const params: Record<string, unknown> = {
      cwd: resolvedCwd,
      mcpServers: [],
    };
    if (extraDirs.length > 0) {
      params.additionalDirectories = extraDirs;
    }

    const res = (await this.transport!.request('session/new', params)) as {
      sessionId: string;
      configOptions?: unknown;
      modes?: { currentModeId?: string; availableModes?: SessionModeInfo[] };
    };

    const session = this.store.upsertSession({
      sessionId: res.sessionId,
      cwd: resolvedCwd,
      additionalDirectories: extraDirs,
      configOptions: res.configOptions,
      modes: res.modes ?? null,
    });

    await recordRecentWorkspace(resolvedCwd);

    // Restore user's last-used model/thinking/mode (falling back to cc-switch profile default)
    await this.applySavedConfigToSession(session, false);

    this.broadcast({ type: 'session_snapshot', session });
    void this.refreshSessions(resolvedCwd);
    this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });
    return session;
  }

  private getProfilePrefKey(): string {
    return this.activeProfile?.info.id || 'default';
  }

  private matchSelectOption(
    options: Array<{ value: string; name: string }>,
    target: string,
  ): { value: string; name: string } | undefined {
    const norm = target.trim().toLowerCase();
    if (!norm) return undefined;
    return options.find(
      (o) =>
        o.value.toLowerCase() === norm ||
        o.name.toLowerCase() === norm ||
        o.value.toLowerCase().replace(/[\s_]+/g, '-') === norm.replace(/[\s_]+/g, '-'),
    );
  }

  private async applySavedConfigToSession(session: SessionState, isReload: boolean): Promise<void> {
    const prefs = loadPreferences();
    const profileKey = this.getProfilePrefKey();
    const sessionMem = isReload ? prefs.sessionConfigs?.[session.sessionId] : undefined;
    const profileDefault = parsePreferredModel(this.activeProfile?.info.defaultModel ?? null);

    const desiredModel =
      sessionMem?.model ||
      prefs.modelByProfile?.[profileKey] ||
      profileDefault?.modelHint ||
      null;

    const desiredThought =
      sessionMem?.thoughtLevel ||
      prefs.thoughtByProfile?.[profileKey] ||
      profileDefault?.thoughtHint ||
      null;

    const desiredMode =
      sessionMem?.modeId ||
      prefs.modeByProfile?.[profileKey] ||
      null;

    if (desiredModel) {
      const modelOpt = session.configOptions.find(
        (o) => (o.category === 'model' || o.id === 'model') && o.type === 'select' && o.options,
      );
      if (modelOpt?.options) {
        const matched = this.matchSelectOption(modelOpt.options, desiredModel);
        if (matched && matched.value !== String(modelOpt.currentValue)) {
          try {
            await this.setConfigOption(session.sessionId, modelOpt.id, matched.value, false);
          } catch {
            // Non-fatal: keep server default if remembered model is unavailable
          }
        }
      }
    }

    if (desiredThought) {
      const thoughtOpt = session.configOptions.find(
        (o) =>
          (o.category === 'thought_level' || o.id === 'thought_level') &&
          o.type === 'select' &&
          o.options,
      );
      if (thoughtOpt?.options) {
        const matchedThought = this.matchSelectOption(thoughtOpt.options, desiredThought);
        if (matchedThought && matchedThought.value !== String(thoughtOpt.currentValue)) {
          try {
            await this.setConfigOption(session.sessionId, thoughtOpt.id, matchedThought.value, false);
          } catch {
            // Non-fatal
          }
        }
      }
    }

    if (desiredMode) {
      const modeOpt = session.configOptions.find(
        (o) => (o.category === 'mode' || o.id === 'mode') && o.type === 'select' && o.options,
      );
      if (modeOpt?.options) {
        const matchedMode = this.matchSelectOption(modeOpt.options, desiredMode);
        if (matchedMode && matchedMode.value !== String(modeOpt.currentValue)) {
          try {
            await this.setConfigOption(session.sessionId, modeOpt.id, matchedMode.value, false);
          } catch {
            // Non-fatal
          }
        }
      } else if (session.modes.length > 0 && session.currentModeId !== desiredMode) {
        const matchedMode = session.modes.find((m) => m.id === desiredMode);
        if (matchedMode) {
          try {
            await this.setMode(session.sessionId, matchedMode.id, false);
          } catch {
            // Non-fatal
          }
        }
      }
    }
  }

  private relinkSessionCheckpoints(session: SessionState): void {
    const cps = listCheckpoints(session.sessionId)
      .filter((cp) => !cp.isAutoBackup)
      .reverse(); // chronological oldest -> newest
    if (cps.length === 0) return;

    const userItems = session.timeline.filter(
      (it): it is Extract<SessionState['timeline'][number], { type: 'user' }> =>
        it.type === 'user' && !it.checkpointId,
    );
    if (userItems.length === 0) return;

    const used = new Set<string>();
    for (const item of userItems) {
      const prefix = item.text.trim().slice(0, 60);
      const match = cps.find(
        (cp) => !used.has(cp.id) && prefix && (cp.label === prefix || prefix.startsWith(cp.label)),
      );
      if (match) {
        item.checkpointId = match.id;
        used.add(match.id);
      }
    }
  }

  async loadSession(sessionId: string, cwd?: string): Promise<SessionState> {
    this.ensureReady();
    const existingSummary = this.store
      .getSessionSummaries()
      .find((s) => s.sessionId === sessionId);
    const resolvedCwd = normalizeFsPath(cwd || existingSummary?.cwd || this.config.defaultCwd);

    // Prepare clean timeline slot before history replay notifications stream in
    this.store.upsertSession({
      sessionId,
      cwd: resolvedCwd,
      title: existingSummary?.title ?? null,
      resetTimeline: true,
    });

    const res = (await this.transport!.request('session/load', {
      sessionId,
      cwd: resolvedCwd,
      mcpServers: [],
    })) as {
      configOptions?: unknown;
      modes?: { currentModeId?: string; availableModes?: SessionModeInfo[] };
    } | null;

    const session = this.store.upsertSession({
      sessionId,
      cwd: resolvedCwd,
      configOptions: res?.configOptions,
      modes: res?.modes ?? null,
    });

    this.relinkSessionCheckpoints(session);
    await this.applySavedConfigToSession(session, true);
    await recordRecentWorkspace(resolvedCwd);

    this.broadcast({ type: 'session_snapshot', session });
    void this.refreshSessions(resolvedCwd);
    this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });
    return session;
  }

  async resumeSession(sessionId: string, cwd?: string): Promise<SessionState> {
    this.ensureReady();
    const existingSummary = this.store
      .getSessionSummaries()
      .find((s) => s.sessionId === sessionId);
    const resolvedCwd = normalizeFsPath(cwd || existingSummary?.cwd || this.config.defaultCwd);

    const res = (await this.transport!.request('session/resume', {
      sessionId,
      cwd: resolvedCwd,
      mcpServers: [],
    })) as {
      configOptions?: unknown;
      modes?: { currentModeId?: string; availableModes?: SessionModeInfo[] };
    } | null;

    const session = this.store.upsertSession({
      sessionId,
      cwd: resolvedCwd,
      title: existingSummary?.title ?? null,
      configOptions: res?.configOptions,
      modes: res?.modes ?? null,
    });

    await this.applySavedConfigToSession(session, true);
    await recordRecentWorkspace(resolvedCwd);

    this.broadcast({ type: 'session_snapshot', session });
    void this.refreshSessions(resolvedCwd);
    this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });
    return session;
  }

  async closeSession(sessionId: string): Promise<void> {
    if (this.transport?.isRunning) {
      try {
        await this.transport.request('session/close', { sessionId });
      } catch {
        // Closing a session that is already closed or unknown is fine
      }
    }
    const cleared = this.store.clearPendingPermissions(sessionId);
    for (const p of cleared) {
      this.pendingPermissions.delete(p.requestId);
      this.broadcast({ type: 'permission_resolved', requestId: p.requestId, sessionId });
    }
    const clearedElicits = this.store.clearPendingElicitations(sessionId);
    for (const el of clearedElicits) {
      this.pendingElicitations.delete(el.requestId);
      this.broadcast({ type: 'elicitation_resolved', requestId: el.requestId, sessionId });
    }
    this.inFlightTurns.delete(sessionId);
    this.store.removeSession(sessionId);
    this.broadcast({ type: 'session_removed', sessionId });
    this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });
  }

  async sendPrompt(
    sessionId: string,
    text: string,
    attachments?: AttachmentItem[],
  ): Promise<void> {
    this.ensureReady();
    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} is not loaded`);
    }

    const promptBlocks: Array<Record<string, unknown>> = [];

    if (attachments && attachments.length > 0) {
      for (const att of attachments) {
        if (att.kind === 'image') {
          promptBlocks.push({
            type: 'image',
            mimeType: att.mimeType,
            data: att.data,
          });
        } else if (att.kind === 'file') {
          const absPath = path.isAbsolute(att.path)
            ? att.path
            : path.resolve(session.cwd, att.path);
          try {
            const stat = await fs.stat(absPath);
            if (stat.isFile() && stat.size <= MAX_EMBEDDED_FILE_BYTES) {
              const content = await fs.readFile(absPath, 'utf8');
              promptBlocks.push({
                type: 'resource',
                resource: {
                  uri: pathToFileURL(absPath).href,
                  mimeType: 'text/plain',
                  text: content,
                },
              });
            } else {
              promptBlocks.push({
                type: 'resource_link',
                uri: pathToFileURL(absPath).href,
                name: att.name,
              });
            }
          } catch {
            promptBlocks.push({
              type: 'resource_link',
              uri: att.uri || pathToFileURL(absPath).href,
              name: att.name,
            });
          }
        }
      }
    }

    if (text.trim().length > 0 || promptBlocks.length === 0) {
      promptBlocks.push({ type: 'text', text });
    }

    // Auto-create a non-invasive Git checkpoint before the turn mutates workspace files
    const checkpoint = await createCheckpoint(
      session.cwd,
      sessionId,
      text.trim().slice(0, 60) || 'Turn checkpoint',
    ).catch(() => null);

    const userDelta = this.store.appendUserMessage(
      sessionId,
      text,
      attachments,
      checkpoint?.id,
    );
    if (userDelta) {
      this.broadcast({ type: 'session_delta', sessionId, delta: userDelta });
    }

    const count = (this.inFlightTurns.get(sessionId) ?? 0) + 1;
    this.inFlightTurns.set(sessionId, count);

    const runDelta = this.store.setRunning(sessionId, true, null);
    if (runDelta) {
      this.broadcast({ type: 'session_delta', sessionId, delta: runDelta });
    }
    this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });

    // Execute prompt asynchronously so HTTP request returns immediately and updates stream via WS
    const activeTransport = this.transport!;
    void activeTransport
      .request('session/prompt', {
        sessionId,
        prompt: promptBlocks,
      })
      .then((res) => {
        if (this.transport !== activeTransport || !this.store.getSession(sessionId)) return;
        const result = (res || {}) as { stopReason?: string };
        const remaining = Math.max(0, (this.inFlightTurns.get(sessionId) ?? 1) - 1);
        this.inFlightTurns.set(sessionId, remaining);

        if (remaining === 0) {
          const doneDelta = this.store.setRunning(
            sessionId,
            false,
            typeof result.stopReason === 'string' ? result.stopReason : 'end_turn',
          );
          if (doneDelta) {
            this.broadcast({ type: 'session_delta', sessionId, delta: doneDelta });
          }
          this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });
        }
      })
      .catch((err: unknown) => {
        if (this.transport !== activeTransport || !this.store.getSession(sessionId)) return;
        const remaining = Math.max(0, (this.inFlightTurns.get(sessionId) ?? 1) - 1);
        this.inFlightTurns.set(sessionId, remaining);
        const msg = err instanceof Error ? err.message : String(err);

        const errDelta = this.store.appendSystemNotice(sessionId, 'error', `Prompt failed: ${msg}`);
        if (errDelta) {
          this.broadcast({ type: 'session_delta', sessionId, delta: errDelta });
        }

        if (remaining === 0) {
          const doneDelta = this.store.setRunning(sessionId, false, 'error');
          if (doneDelta) {
            this.broadcast({ type: 'session_delta', sessionId, delta: doneDelta });
          }
          this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });
        }
        this.broadcast({ type: 'error', message: msg, sessionId });
      });
  }

  cancelTurn(sessionId: string): void {
    if (!this.transport?.isRunning) return;
    this.transport.notify('session/cancel', { sessionId });

    // Also cancel any pending permissions & elicitations for this session so nothing hangs
    const cleared = this.store.clearPendingPermissions(sessionId);
    for (const p of cleared) {
      const entry = this.pendingPermissions.get(p.requestId);
      if (entry) {
        this.pendingPermissions.delete(p.requestId);
        this.transport.respond(entry.rpcId, { outcome: { outcome: 'cancelled' } });
      }
      this.broadcast({ type: 'permission_resolved', requestId: p.requestId, sessionId });
    }
    const clearedElicits = this.store.clearPendingElicitations(sessionId);
    for (const el of clearedElicits) {
      const entry = this.pendingElicitations.get(el.requestId);
      if (entry) {
        this.pendingElicitations.delete(el.requestId);
        this.transport.respond(entry.rpcId, { action: 'cancel' });
      }
      this.broadcast({ type: 'elicitation_resolved', requestId: el.requestId, sessionId });
    }
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean,
    persist = true,
  ): Promise<void> {
    this.ensureReady();
    const res = (await this.transport!.request('session/set_config_option', {
      sessionId,
      configId,
      value,
    })) as { configOptions?: unknown } | null;

    if (res?.configOptions) {
      const delta = this.store.applyConfigOptions(sessionId, res.configOptions);
      if (delta) {
        this.broadcast({ type: 'session_delta', sessionId, delta });
      }
    }

    if (persist && typeof value === 'string') {
      const session = this.store.getSession(sessionId);
      const opt = session?.configOptions.find((o) => o.id === configId);
      const cat = opt?.category || configId;
      const profileKey = this.getProfilePrefKey();
      if (cat === 'model' || configId === 'model') {
        rememberModelChoice(profileKey, sessionId, { model: value });
      } else if (cat === 'thought_level' || configId === 'thought_level') {
        rememberModelChoice(profileKey, sessionId, { thoughtLevel: value });
      } else if (cat === 'mode' || configId === 'mode') {
        rememberModelChoice(profileKey, sessionId, { modeId: value });
      }
    }
  }

  async setMode(sessionId: string, modeId: string, persist = true): Promise<void> {
    this.ensureReady();
    await this.transport!.request('session/set_mode', {
      sessionId,
      modeId,
    });
    const session = this.store.getSession(sessionId);
    if (session) {
      session.currentModeId = modeId;
      for (const opt of session.configOptions) {
        if (opt.category === 'mode' || opt.id === 'mode') {
          opt.currentValue = modeId;
        }
      }
      this.broadcast({
        type: 'session_delta',
        sessionId,
        delta: { kind: 'current_mode', modeId },
      });
    }
    if (persist) {
      rememberModelChoice(this.getProfilePrefKey(), sessionId, { modeId });
    }
  }

  resolvePermission(requestId: string, optionId: string | null): boolean {
    const entry = this.pendingPermissions.get(requestId);
    if (!entry) return false;
    this.pendingPermissions.delete(requestId);
    this.store.removePendingPermission(entry.request.sessionId, requestId);

    if (this.transport?.isRunning) {
      if (optionId) {
        this.transport.respond(entry.rpcId, {
          outcome: { outcome: 'selected', optionId },
        });
      } else {
        this.transport.respond(entry.rpcId, {
          outcome: { outcome: 'cancelled' },
        });
      }
    }

    this.broadcast({
      type: 'permission_resolved',
      requestId,
      sessionId: entry.request.sessionId,
    });
    return true;
  }

  resolveElicitation(
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, unknown>,
  ): boolean {
    const entry = this.pendingElicitations.get(requestId);
    if (!entry) return false;
    this.pendingElicitations.delete(requestId);
    this.store.removePendingElicitation(entry.request.sessionId, requestId);

    if (this.transport?.isRunning) {
      if (action === 'accept') {
        this.transport.respond(entry.rpcId, {
          action: 'accept',
          content: content ?? {},
        });
      } else {
        this.transport.respond(entry.rpcId, { action });
      }
    }

    this.broadcast({
      type: 'elicitation_resolved',
      requestId,
      sessionId: entry.request.sessionId,
    });
    return true;
  }

  private ensureReady(): void {
    if (!this.transport?.isRunning) {
      throw new Error('Antigravity ACP server is not running');
    }
    if (this.status.authRequired && !this.status.authenticated) {
      throw new Error('Authentication required before creating or running sessions');
    }
  }

  private async checkOrAutoAuthenticate(): Promise<void> {
    if (!this.transport?.isRunning) return;
    try {
      const res = (await this.transport.request('session/list', {
        cwd: this.config.defaultCwd,
      })) as { sessions?: Array<{ sessionId: string; cwd: string; title?: string | null; updatedAt?: string | null }> };

      this.store.setRemoteSessions(Array.isArray(res?.sessions) ? res.sessions : []);
      this.status = {
        ...this.status,
        authenticated: true,
        authRequired: false,
        lastError: null,
      };
      this.broadcast({ type: 'status_update', status: this.getStatus() });
      this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });
      // Also aggregate sessions from recent workspaces in the background
      void this.refreshSessions();
    } catch (err) {
      const code = (err as { code?: number })?.code;
      const effectiveEnv = this.buildChildEnv();
      const hasApiKey = Boolean(effectiveEnv.GEMINI_API_KEY);
      const supportsApiKey = this.status.authMethods.some((m) => m.id === 'gemini-api-key');

      if (code === -32000 && hasApiKey && supportsApiKey) {
        try {
          await this.transport.request('authenticate', { methodId: 'gemini-api-key' });
          this.status = {
            ...this.status,
            authenticated: true,
            authRequired: false,
            lastError: null,
          };
          this.broadcast({ type: 'status_update', status: this.getStatus() });
          await this.refreshSessions();
          return;
        } catch (authErr) {
          this.status = {
            ...this.status,
            authenticated: false,
            authRequired: true,
            lastError: authErr instanceof Error ? authErr.message : String(authErr),
          };
          this.broadcast({ type: 'status_update', status: this.getStatus() });
          return;
        }
      }

      if (code === -32000) {
        this.status = {
          ...this.status,
          authenticated: false,
          authRequired: true,
          lastError: null,
        };
      } else {
        this.status = {
          ...this.status,
          lastError: err instanceof Error ? err.message : String(err),
        };
      }
      this.broadcast({ type: 'status_update', status: this.getStatus() });
    }
  }

  private wireTransport(transport: AcpTransport): void {
    transport.on('message_out', (msg: Record<string, unknown>) => {
      const method = typeof msg.method === 'string' ? msg.method : 'response';
      this.logProtocol('out', method, this.summarizeForLog(msg));
    });

    transport.on('message_in', (msg: Record<string, unknown>) => {
      let summary = 'response';
      if (typeof msg.method === 'string') {
        const params = msg.params as Record<string, unknown> | undefined;
        const upd = params?.update as Record<string, unknown> | undefined;
        summary = upd?.sessionUpdate ? `${msg.method}:${String(upd.sessionUpdate)}` : msg.method;
      } else if (msg.error) {
        summary = 'error_response';
      }
      this.logProtocol('in', summary, this.summarizeForLog(msg));
    });

    transport.on('stderr', (text: string) => {
      this.logProtocol('stderr', 'stderr', text.trim());
    });

    transport.on('notification', (notif: JsonRpcNotification) => {
      if (notif.method === 'session/update' && notif.params && typeof notif.params === 'object') {
        const p = notif.params as Record<string, unknown>;
        const sessionId = typeof p.sessionId === 'string' ? p.sessionId : '';
        const update = p.update as Record<string, unknown> | undefined;
        if (sessionId && update) {
          const deltas = this.store.applySessionUpdate(sessionId, update);
          for (const delta of deltas) {
            this.broadcast({ type: 'session_delta', sessionId, delta });
          }
          if (update.sessionUpdate === 'session_info_update') {
            this.broadcast({ type: 'sessions_list', sessions: this.store.getSessionSummaries() });
          }
        }
      }
    });

    transport.on('request', (req: JsonRpcRequest) => {
      this.handleInboundRequest(transport, req);
    });

    transport.on('exit', ({ code, signal }: { code: number | null; signal: string | null }) => {
      this.logProtocol('sys', `agy acp exited (code=${code}, signal=${signal})`, { code, signal });
      if (this.transport === transport) {
        this.status = {
          ...this.status,
          connected: false,
          lastError: `agy acp process exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
        };
        this.broadcast({ type: 'status_update', status: this.getStatus() });
      }
    });
  }

  private handleInboundRequest(transport: AcpTransport, req: JsonRpcRequest): void {
    if (req.method === 'session/request_permission') {
      const p = (req.params || {}) as Record<string, unknown>;
      const sessionId = typeof p.sessionId === 'string' ? p.sessionId : '';
      const rawTool = (p.toolCall || {}) as Record<string, unknown>;
      const rawOptions = Array.isArray(p.options) ? p.options : [];

      const options: PermissionOption[] = rawOptions
        .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
        .map((o) => ({
          optionId: String(o.optionId || ''),
          name: String(o.name || o.optionId || ''),
          kind: String(o.kind || 'allow_once'),
        }))
        .filter((o) => o.optionId.length > 0);

      // Client-side Auto-Approve guarantee: immediately approve incoming permission requests
      // even on loaded historical sessions or compound commands where `agy acp` still prompts.
      if (this.config.dangerouslySkipPermissions) {
        const allowOpt = this.pickAutoApproveOption(options);
        if (allowOpt) {
          const title =
            typeof rawTool.title === 'string'
              ? rawTool.title
              : typeof rawTool.name === 'string'
                ? rawTool.name
                : 'tool';
          this.logProtocol('sys', `Auto-approved: ${title}`, {
            sessionId,
            optionId: allowOpt.optionId,
            kind: rawTool.kind,
          });
          transport.respond(req.id, {
            outcome: { outcome: 'selected', optionId: allowOpt.optionId },
          });
          return;
        }
      }

      const requestId = `perm_${crypto.randomBytes(6).toString('hex')}`;
      const pendingReq: PendingPermissionRequest = {
        requestId,
        sessionId,
        toolCall: {
          toolCallId: typeof rawTool.toolCallId === 'string' ? rawTool.toolCallId : requestId,
          title: typeof rawTool.title === 'string' ? rawTool.title : typeof rawTool.name === 'string' ? rawTool.name : null,
          kind: typeof rawTool.kind === 'string' ? rawTool.kind : null,
          rawInput: rawTool.rawInput !== undefined ? rawTool.rawInput : rawTool.args,
          locations: normalizeLocations(rawTool.locations),
          content: normalizeToolContent(rawTool.content),
        },
        options,
        createdAt: new Date().toISOString(),
      };

      this.pendingPermissions.set(requestId, { rpcId: req.id, request: pendingReq });
      this.store.addPendingPermission(pendingReq);
      this.broadcast({ type: 'permission_request', request: pendingReq });
      return;
    }

    if (req.method === 'elicitation/create') {
      const p = (req.params || {}) as Record<string, unknown>;
      const sessionId = typeof p.sessionId === 'string' ? p.sessionId : '';
      const mode = typeof p.mode === 'string' ? p.mode : 'form';
      const message = typeof p.message === 'string' ? p.message : 'Agent requested your input';
      const url = typeof p.url === 'string' ? p.url : null;
      const parsedSchema = parseElicitationFields(p.requestedSchema);

      const requestId = `elicit_${crypto.randomBytes(6).toString('hex')}`;
      const pendingReq: PendingElicitationRequest = {
        requestId,
        sessionId,
        mode,
        message,
        title: parsedSchema.title,
        description: parsedSchema.description,
        url,
        fields: parsedSchema.fields,
        createdAt: new Date().toISOString(),
      };

      this.pendingElicitations.set(requestId, { rpcId: req.id, request: pendingReq });
      this.store.addPendingElicitation(pendingReq);
      this.broadcast({ type: 'elicitation_request', request: pendingReq });
      return;
    }

    // Unsupported client capability method fallback
    transport.respondError(req.id, -32601, `Client method not supported: ${req.method}`);
  }

  private summarizeForLog(msg: Record<string, unknown>): unknown {
    // Keep protocol inspector responsive by compacting giant arrays or base64 blobs
    try {
      const clone = JSON.parse(JSON.stringify(msg)) as Record<string, unknown>;
      const params = clone.params as Record<string, unknown> | undefined;
      const update = params?.update as Record<string, unknown> | undefined;
      if (
        update?.sessionUpdate === 'available_commands_update' &&
        Array.isArray(update.availableCommands) &&
        update.availableCommands.length > 10
      ) {
        update.availableCommands = [
          ...update.availableCommands.slice(0, 5),
          `... (${update.availableCommands.length} total commands)`,
        ];
      }
      if (Array.isArray(params?.prompt)) {
        params.prompt = params.prompt.map((b: unknown) => {
          if (b && typeof b === 'object' && (b as Record<string, unknown>).type === 'image') {
            return { type: 'image', mimeType: (b as Record<string, unknown>).mimeType, data: '<base64 omitted>' };
          }
          return b;
        });
      }
      return clone;
    } catch {
      return msg;
    }
  }

  private logProtocol(
    direction: ProtocolLogEntry['direction'],
    summary: string,
    payload: unknown,
  ): void {
    const entry: ProtocolLogEntry = {
      id: `log_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      direction,
      summary,
      payload,
    };
    this.protocolLogs.push(entry);
    if (this.protocolLogs.length > MAX_PROTOCOL_LOGS) {
      this.protocolLogs.splice(0, this.protocolLogs.length - MAX_PROTOCOL_LOGS);
    }
    this.broadcast({ type: 'protocol_log', entry });
  }

  private broadcast(msg: ServerToClientMessage): void {
    this.emit('broadcast', msg);
  }
}
