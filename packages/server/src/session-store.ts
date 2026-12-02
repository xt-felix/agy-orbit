import crypto from 'node:crypto';
import type {
  AttachmentItem,
  AvailableCommand,
  PendingElicitationRequest,
  PendingPermissionRequest,
  PlanEntry,
  SessionConfigOption,
  SessionDelta,
  SessionModeInfo,
  SessionState,
  SessionSummary,
  SessionUsage,
  SubagentItem,
  TimelineItem,
  ToolCallContentBlock,
  ToolCallItem,
  ToolCallLocation,
} from '@agy-client/shared';
import { normalizeFsPath } from './workspace-service.js';

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function normalizeToolContent(rawContent: unknown): ToolCallContentBlock[] {
  if (!Array.isArray(rawContent)) return [];
  const blocks: ToolCallContentBlock[] = [];

  for (const item of rawContent) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;

    if (obj.type === 'diff' && typeof obj.path === 'string' && typeof obj.newText === 'string') {
      blocks.push({
        type: 'diff',
        path: obj.path,
        oldText: typeof obj.oldText === 'string' ? obj.oldText : null,
        newText: obj.newText,
      });
      continue;
    }

    if (obj.type === 'terminal' && typeof obj.terminalId === 'string') {
      blocks.push({
        type: 'terminal',
        terminalId: obj.terminalId,
      });
      continue;
    }

    // Standard ACP wraps ContentBlock as { type: "content", content: { type: "text", text: "..." } }
    if (obj.type === 'content' && obj.content && typeof obj.content === 'object') {
      const inner = obj.content as Record<string, unknown>;
      if (inner.type === 'text' && typeof inner.text === 'string') {
        blocks.push({ type: 'text', text: inner.text });
        continue;
      }
      if (
        inner.type === 'image' &&
        typeof inner.mimeType === 'string' &&
        typeof inner.data === 'string'
      ) {
        blocks.push({ type: 'image', mimeType: inner.mimeType, data: inner.data });
        continue;
      }
      if (inner.type === 'resource' && inner.resource && typeof inner.resource === 'object') {
        const res = inner.resource as Record<string, unknown>;
        if (typeof res.text === 'string') {
          blocks.push({ type: 'text', text: res.text });
          continue;
        }
      }
    }

    // Fallback: direct text block
    if (obj.type === 'text' && typeof obj.text === 'string') {
      blocks.push({ type: 'text', text: obj.text });
    }
  }

  return blocks;
}

export function normalizeLocations(rawLocations: unknown): ToolCallLocation[] {
  if (!Array.isArray(rawLocations)) return [];
  const locs: ToolCallLocation[] = [];
  for (const loc of rawLocations) {
    if (!loc || typeof loc !== 'object') continue;
    const obj = loc as Record<string, unknown>;
    if (typeof obj.path === 'string') {
      locs.push({
        path: obj.path,
        line: typeof obj.line === 'number' ? obj.line : null,
      });
    }
  }
  return locs;
}

export function normalizeConfigOptions(raw: unknown): SessionConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionConfigOption[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== 'string' || typeof obj.name !== 'string') continue;

    if (obj.type === 'boolean') {
      out.push({
        id: obj.id,
        name: obj.name,
        description: typeof obj.description === 'string' ? obj.description : null,
        category: typeof obj.category === 'string' ? obj.category : null,
        type: 'boolean',
        currentValue: Boolean(obj.currentValue),
      });
      continue;
    }

    // Select option (flat options or grouped options)
    const flatOptions: { value: string; name: string; description?: string | null }[] = [];
    if (Array.isArray(obj.options)) {
      for (const opt of obj.options) {
        if (!opt || typeof opt !== 'object') continue;
        const o = opt as Record<string, unknown>;
        if (typeof o.value === 'string' && typeof o.name === 'string') {
          flatOptions.push({
            value: o.value,
            name: o.name,
            description: typeof o.description === 'string' ? o.description : null,
          });
        } else if (Array.isArray(o.options)) {
          for (const sub of o.options) {
            if (!sub || typeof sub !== 'object') continue;
            const s = sub as Record<string, unknown>;
            if (typeof s.value === 'string' && typeof s.name === 'string') {
              flatOptions.push({
                value: s.value,
                name: s.name,
                description: typeof s.description === 'string' ? s.description : null,
              });
            }
          }
        }
      }
    }

    out.push({
      id: obj.id,
      name: obj.name,
      description: typeof obj.description === 'string' ? obj.description : null,
      category: typeof obj.category === 'string' ? obj.category : null,
      type: 'select',
      currentValue: typeof obj.currentValue === 'string' ? obj.currentValue : '',
      options: flatOptions,
    });
  }

  return out;
}

export class SessionStore {
  private sessions = new Map<string, SessionState>();
  private remoteSessions = new Map<string, SessionSummary>();

  setRemoteSessions(
    list: Array<{ sessionId: string; cwd: string; title?: string | null; updatedAt?: string | null }>,
    replaceCwd?: string,
  ): void {
    if (replaceCwd) {
      const normalizedCwd = normalizeFsPath(replaceCwd).replace(/\/+$/, '');
      for (const [id, existing] of this.remoteSessions.entries()) {
        if (existing.cwd.replace(/\/+$/, '') === normalizedCwd) {
          this.remoteSessions.delete(id);
        }
      }
    } else {
      this.remoteSessions.clear();
    }

    for (const s of list) {
      const cleanCwd = s.cwd ? normalizeFsPath(s.cwd) : '';
      this.remoteSessions.set(s.sessionId, {
        sessionId: s.sessionId,
        cwd: cleanCwd,
        title: s.title ?? null,
        updatedAt: s.updatedAt ?? null,
        isLoaded: this.sessions.has(s.sessionId),
        isRunning: this.sessions.get(s.sessionId)?.isRunning ?? false,
      });
    }
  }

  getSessionSummaries(): SessionSummary[] {
    const map = new Map<string, SessionSummary>();

    for (const remote of this.remoteSessions.values()) {
      map.set(remote.sessionId, {
        ...remote,
        isLoaded: this.sessions.has(remote.sessionId),
        isRunning: this.sessions.get(remote.sessionId)?.isRunning ?? false,
      });
    }

    for (const active of this.sessions.values()) {
      const existing = map.get(active.sessionId);
      map.set(active.sessionId, {
        sessionId: active.sessionId,
        cwd: active.cwd || existing?.cwd || '',
        title: active.title ?? existing?.title ?? null,
        updatedAt: active.updatedAt ?? existing?.updatedAt ?? null,
        isLoaded: true,
        isRunning: active.isRunning,
        additionalDirectories: active.additionalDirectories,
      });
    }

    return Array.from(map.values()).sort((a, b) => {
      const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
      const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
      return tb - ta;
    });
  }

  getActiveSessionsRecord(): Record<string, SessionState> {
    const out: Record<string, SessionState> = {};
    for (const [id, session] of this.sessions.entries()) {
      out[id] = session;
    }
    return out;
  }

  getSession(sessionId: string): SessionState | undefined {
    return this.sessions.get(sessionId);
  }

  upsertSession(params: {
    sessionId: string;
    cwd: string;
    additionalDirectories?: string[];
    title?: string | null;
    configOptions?: unknown;
    modes?: { currentModeId?: string; availableModes?: SessionModeInfo[] } | null;
    resetTimeline?: boolean;
  }): SessionState {
    const existing = this.sessions.get(params.sessionId);
    const configOptions =
      params.configOptions !== undefined
        ? normalizeConfigOptions(params.configOptions)
        : existing?.configOptions ?? [];

    const modes = params.modes?.availableModes ?? existing?.modes ?? [];
    const currentModeId = params.modes?.currentModeId ?? existing?.currentModeId ?? null;

    const session: SessionState = {
      sessionId: params.sessionId,
      cwd: params.cwd ? normalizeFsPath(params.cwd) : existing?.cwd || process.cwd(),
      additionalDirectories: params.additionalDirectories ?? existing?.additionalDirectories ?? [],
      title: params.title !== undefined ? params.title : existing?.title ?? null,
      updatedAt: existing?.updatedAt ?? nowIso(),
      isRunning: existing?.isRunning ?? false,
      stopReason: existing?.stopReason ?? null,
      configOptions,
      modes,
      currentModeId,
      availableCommands: existing?.availableCommands ?? [],
      usage: existing?.usage ?? null,
      plan: params.resetTimeline ? [] : existing?.plan ?? [],
      subagents: params.resetTimeline ? [] : existing?.subagents ?? [],
      promptSuggestions: params.resetTimeline ? [] : existing?.promptSuggestions ?? [],
      timeline: params.resetTimeline ? [] : existing?.timeline ?? [],
      pendingPermissions: existing?.pendingPermissions ?? [],
      pendingElicitations: existing?.pendingElicitations ?? [],
    };

    this.sessions.set(params.sessionId, session);
    return session;
  }

  removeSession(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  appendUserMessage(
    sessionId: string,
    text: string,
    attachments?: AttachmentItem[],
    checkpointId?: string,
  ): SessionDelta | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;

    const item: TimelineItem = {
      id: makeId('user'),
      type: 'user',
      text,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
      checkpointId,
      timestamp: nowIso(),
    };
    session.timeline.push(item);
    session.updatedAt = item.timestamp;
    if (!session.title && text.trim()) {
      session.title = text.trim().slice(0, 60);
    }
    return { kind: 'timeline_append', item };
  }

  appendSystemNotice(
    sessionId: string,
    level: 'info' | 'warning' | 'error',
    text: string,
  ): SessionDelta | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;

    const item: TimelineItem = {
      id: makeId('sys'),
      type: 'system',
      level,
      text,
      timestamp: nowIso(),
    };
    session.timeline.push(item);
    session.updatedAt = item.timestamp;
    return { kind: 'timeline_append', item };
  }

  setRunning(sessionId: string, isRunning: boolean, stopReason?: string | null): SessionDelta | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    session.isRunning = isRunning;
    if (stopReason !== undefined) {
      session.stopReason = stopReason;
    }
    session.updatedAt = nowIso();
    return {
      kind: 'meta',
      isRunning: session.isRunning,
      stopReason: session.stopReason,
      updatedAt: session.updatedAt,
    };
  }

  addPendingPermission(req: PendingPermissionRequest): void {
    const session = this.sessions.get(req.sessionId);
    if (!session) return;
    session.pendingPermissions.push(req);
  }

  removePendingPermission(sessionId: string, requestId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.pendingPermissions = session.pendingPermissions.filter((p) => p.requestId !== requestId);
  }

  clearPendingPermissions(sessionId: string): PendingPermissionRequest[] {
    const session = this.sessions.get(sessionId);
    if (!session) return [];
    const removed = [...session.pendingPermissions];
    session.pendingPermissions = [];
    return removed;
  }

  addPendingElicitation(req: PendingElicitationRequest): void {
    const session = this.sessions.get(req.sessionId);
    if (!session) return;
    session.pendingElicitations.push(req);
  }

  removePendingElicitation(sessionId: string, requestId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.pendingElicitations = session.pendingElicitations.filter(
      (e) => e.requestId !== requestId,
    );
  }

  clearPendingElicitations(sessionId: string): PendingElicitationRequest[] {
    const session = this.sessions.get(sessionId);
    if (!session) return [];
    const removed = [...session.pendingElicitations];
    session.pendingElicitations = [];
    return removed;
  }

  applyConfigOptions(sessionId: string, rawConfigOptions: unknown): SessionDelta | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const normalized = normalizeConfigOptions(rawConfigOptions);
    session.configOptions = normalized;
    const modeOpt = normalized.find((o) => o.category === 'mode' || o.id === 'mode');
    if (modeOpt && typeof modeOpt.currentValue === 'string') {
      session.currentModeId = modeOpt.currentValue;
    }
    return { kind: 'config_options', configOptions: normalized };
  }

  applySessionUpdate(sessionId: string, rawUpdate: Record<string, unknown>): SessionDelta[] {
    let session = this.sessions.get(sessionId);
    if (!session) {
      session = this.upsertSession({ sessionId, cwd: process.cwd() });
    }

    const deltas: SessionDelta[] = [];
    const kind = rawUpdate.sessionUpdate;
    const ts = nowIso();
    session.updatedAt = ts;

    if (
      kind === 'agent_message_chunk' ||
      kind === 'agent_thought_chunk' ||
      kind === 'user_message_chunk'
    ) {
      const text = this.extractChunkText(rawUpdate.content);
      if (!text) return deltas;

      const itemType =
        kind === 'agent_thought_chunk'
          ? 'thought'
          : kind === 'user_message_chunk'
            ? 'user'
            : 'assistant';

      const last = session.timeline[session.timeline.length - 1];
      if (last && last.type === itemType) {
        last.text += text;
        last.timestamp = ts;
        deltas.push({
          kind: 'timeline_text_delta',
          itemId: last.id,
          itemType,
          delta: text,
          timestamp: ts,
        });
      } else {
        const newItem: TimelineItem = {
          id: makeId(itemType),
          type: itemType,
          text,
          timestamp: ts,
        };
        session.timeline.push(newItem);
        deltas.push({ kind: 'timeline_append', item: newItem });
      }
      return deltas;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolCallId =
        typeof rawUpdate.toolCallId === 'string' ? rawUpdate.toolCallId : makeId('tool');

      const existingIdx = session.timeline.findIndex(
        (it) => it.type === 'tool_call' && it.toolCall.toolCallId === toolCallId,
      );
      const existing =
        existingIdx >= 0 && session.timeline[existingIdx].type === 'tool_call'
          ? session.timeline[existingIdx].toolCall
          : null;

      const incomingContent = normalizeToolContent(rawUpdate.content);
      const incomingLocations = normalizeLocations(rawUpdate.locations);
      const nameStr = typeof rawUpdate.name === 'string' ? rawUpdate.name : undefined;
      const titleStr =
        typeof rawUpdate.title === 'string' && rawUpdate.title.trim()
          ? rawUpdate.title
          : existing?.title || nameStr || 'Tool Call';

      const statusRaw = rawUpdate.status;
      const status: ToolCallItem['status'] =
        statusRaw === 'pending' ||
        statusRaw === 'in_progress' ||
        statusRaw === 'completed' ||
        statusRaw === 'failed'
          ? statusRaw
          : existing?.status ?? 'in_progress';

      const rawInput =
        rawUpdate.rawInput !== undefined
          ? rawUpdate.rawInput
          : rawUpdate.args !== undefined
            ? rawUpdate.args
            : existing?.rawInput;

      const merged: ToolCallItem = {
        toolCallId,
        title: titleStr,
        kind: typeof rawUpdate.kind === 'string' ? rawUpdate.kind : existing?.kind,
        status,
        rawInput,
        rawOutput: rawUpdate.rawOutput !== undefined ? rawUpdate.rawOutput : existing?.rawOutput,
        content: incomingContent.length > 0 ? incomingContent : existing?.content ?? [],
        locations: incomingLocations.length > 0 ? incomingLocations : existing?.locations ?? [],
        startedAt: existing?.startedAt ?? ts,
        updatedAt: ts,
      };

      if (existingIdx >= 0) {
        session.timeline[existingIdx] = {
          id: session.timeline[existingIdx].id,
          type: 'tool_call',
          toolCall: merged,
          timestamp: existing?.startedAt ?? ts,
        };
      } else {
        session.timeline.push({
          id: makeId('tc'),
          type: 'tool_call',
          toolCall: merged,
          timestamp: ts,
        });
      }

      deltas.push({ kind: 'tool_call_upsert', toolCall: merged, timestamp: ts });
      return deltas;
    }

    if (kind === 'available_commands_update') {
      const rawCmds = Array.isArray(rawUpdate.availableCommands) ? rawUpdate.availableCommands : [];
      const cmds: AvailableCommand[] = rawCmds
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((c) => {
          const inputObj = c.input as Record<string, unknown> | undefined;
          return {
            name: String(c.name || ''),
            description: String(c.description || ''),
            inputHint: typeof inputObj?.hint === 'string' ? inputObj.hint : null,
          };
        })
        .filter((c) => c.name.length > 0);
      session.availableCommands = cmds;
      deltas.push({ kind: 'available_commands', commands: cmds });
      return deltas;
    }

    if (kind === 'config_option_update') {
      const d = this.applyConfigOptions(sessionId, rawUpdate.configOptions);
      if (d) deltas.push(d);
      return deltas;
    }

    if (kind === 'current_mode_update' && typeof rawUpdate.currentModeId === 'string') {
      session.currentModeId = rawUpdate.currentModeId;
      for (const opt of session.configOptions) {
        if (opt.category === 'mode' || opt.id === 'mode') {
          opt.currentValue = rawUpdate.currentModeId;
        }
      }
      deltas.push({ kind: 'current_mode', modeId: rawUpdate.currentModeId });
      return deltas;
    }

    if (kind === 'session_info_update') {
      if (typeof rawUpdate.title === 'string') {
        session.title = rawUpdate.title;
      }
      if (typeof rawUpdate.updatedAt === 'string') {
        session.updatedAt = rawUpdate.updatedAt;
      }
      deltas.push({ kind: 'meta', title: session.title, updatedAt: session.updatedAt });
      return deltas;
    }

    if (kind === 'usage_update') {
      const used = typeof rawUpdate.used === 'number' ? rawUpdate.used : 0;
      const size = typeof rawUpdate.size === 'number' ? rawUpdate.size : 0;
      const costObj = rawUpdate.cost as Record<string, unknown> | undefined;
      const usage: SessionUsage = {
        used,
        size,
        costAmount: typeof costObj?.amount === 'number' ? costObj.amount : undefined,
        costCurrency: typeof costObj?.currency === 'string' ? costObj.currency : undefined,
      };
      session.usage = usage;
      deltas.push({ kind: 'usage', usage });
      return deltas;
    }

    if (kind === 'plan' || kind === 'plan_update') {
      const rawEntries = Array.isArray(rawUpdate.entries) ? rawUpdate.entries : [];
      const plan: PlanEntry[] = rawEntries
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .map((e): PlanEntry => ({
          content: String(e.content || ''),
          priority:
            e.priority === 'high' || e.priority === 'low' || e.priority === 'medium'
              ? e.priority
              : 'medium',
          status:
            e.status === 'completed' || e.status === 'in_progress' || e.status === 'pending'
              ? e.status
              : 'pending',
        }))
        .filter((e) => e.content.length > 0);
      session.plan = plan;
      deltas.push({ kind: 'plan', plan });
      return deltas;
    }

    if (kind === 'plan_removed') {
      session.plan = [];
      deltas.push({ kind: 'plan', plan: [] });
      return deltas;
    }

    if (kind === 'notice' && typeof rawUpdate.message === 'string') {
      const d = this.appendSystemNotice(sessionId, 'info', rawUpdate.message);
      if (d) deltas.push(d);
      return deltas;
    }

    if (kind === 'compaction_update' && typeof rawUpdate.status === 'string') {
      const d = this.appendSystemNotice(
        sessionId,
        'info',
        `Context compaction: ${rawUpdate.status}`,
      );
      if (d) deltas.push(d);
      return deltas;
    }

    if (kind === 'subagent_update' && typeof rawUpdate.sessionId === 'string') {
      const childId = rawUpdate.sessionId;
      const existing = session.subagents.find((s) => s.sessionId === childId);
      const stateObj =
        rawUpdate.state && typeof rawUpdate.state === 'object'
          ? (rawUpdate.state as Record<string, unknown>)
          : null;
      const statusStr =
        typeof stateObj?.state === 'string'
          ? stateObj.state
          : typeof stateObj?.status === 'string'
            ? stateObj.status
            : typeof rawUpdate.status === 'string'
              ? rawUpdate.status
              : existing?.status || 'running';
      const detailStr =
        typeof stateObj?.message === 'string'
          ? stateObj.message
          : typeof stateObj?.detail === 'string'
            ? stateObj.detail
            : existing?.detail ?? null;

      const subagent: SubagentItem = {
        sessionId: childId,
        title:
          typeof rawUpdate.title === 'string' && rawUpdate.title.trim()
            ? rawUpdate.title
            : existing?.title || `Subagent ${childId.slice(0, 8)}`,
        description:
          rawUpdate.description === null
            ? null
            : typeof rawUpdate.description === 'string'
              ? rawUpdate.description
              : existing?.description ?? null,
        status: statusStr,
        detail: detailStr,
        cwd:
          rawUpdate.cwd === null
            ? null
            : typeof rawUpdate.cwd === 'string'
              ? rawUpdate.cwd
              : existing?.cwd ?? null,
        updatedAt: ts,
      };

      const idx = session.subagents.findIndex((s) => s.sessionId === childId);
      if (idx >= 0) {
        session.subagents[idx] = subagent;
      } else {
        session.subagents.push(subagent);
      }
      deltas.push({ kind: 'subagent_upsert', subagent });
      return deltas;
    }

    if (kind === 'prompt_suggestions_update') {
      const rawSug = Array.isArray(rawUpdate.suggestions) ? rawUpdate.suggestions : [];
      const suggestions = rawSug
        .map((s) => {
          if (typeof s === 'string') return s.trim();
          if (s && typeof s === 'object') {
            const o = s as Record<string, unknown>;
            if (typeof o.text === 'string') return o.text.trim();
            if (typeof o.prompt === 'string') return o.prompt.trim();
            if (typeof o.label === 'string') return o.label.trim();
          }
          return '';
        })
        .filter(Boolean)
        .slice(0, 6);
      session.promptSuggestions = suggestions;
      deltas.push({ kind: 'prompt_suggestions', suggestions });
      return deltas;
    }

    return deltas;
  }

  private extractChunkText(content: unknown): string {
    if (!content || typeof content !== 'object') return '';
    const c = content as Record<string, unknown>;
    if (c.type === 'text' && typeof c.text === 'string') return c.text;
    if (c.type === 'resource' && c.resource && typeof c.resource === 'object') {
      const r = c.resource as Record<string, unknown>;
      if (typeof r.text === 'string') return r.text;
    }
    return '';
  }
}
