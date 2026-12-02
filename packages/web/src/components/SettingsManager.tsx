import { useEffect, useState } from 'react';
import {
  Code2,
  Monitor,
  Moon,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Sliders,
  Sun,
  Trash2,
} from 'lucide-react';
import type { CliSettingsSnapshot, McpServerItem, ServerStatus } from '@agy-client/shared';
import type { ThemePreference, UiPreferences } from '../hooks/useUiPreferences';
import * as api from '../lib/api';

type SettingsSubTab = 'general' | 'permissions' | 'mcp' | 'raw';
type RuleBucket = 'allow' | 'ask' | 'deny';

interface PermissionsShape {
  allow: string[];
  ask: string[];
  deny: string[];
}

function extractPermissions(settings: Record<string, unknown>): PermissionsShape {
  const p =
    settings.permissions && typeof settings.permissions === 'object'
      ? (settings.permissions as Record<string, unknown>)
      : {};
  return {
    allow: Array.isArray(p.allow) ? p.allow.filter((x): x is string => typeof x === 'string') : [],
    ask: Array.isArray(p.ask) ? p.ask.filter((x): x is string => typeof x === 'string') : [],
    deny: Array.isArray(p.deny) ? p.deny.filter((x): x is string => typeof x === 'string') : [],
  };
}

const RULE_ACTIONS = ['command', 'read_file', 'write_file', 'web_fetch', 'mcp'] as const;

/** Split command arguments respecting single/double quotes (e.g. paths containing spaces). */
function splitShellArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) args.push(current);
  return args;
}

export function SettingsManager({
  status,
  settingsSnap,
  settingsLoading,
  uiPrefs,
  onUpdateUiPrefs,
  onReloadSettings,
  onSettingsUpdated,
  onRestartWithFlags,
  onToggleAutoApprove,
  onSelectProfile,
  onReloadProfiles,
  onToast,
}: {
  status: ServerStatus | null;
  settingsSnap: CliSettingsSnapshot | null;
  settingsLoading: boolean;
  uiPrefs?: UiPreferences;
  onUpdateUiPrefs?: (patch: Partial<UiPreferences>) => void;
  onReloadSettings: () => Promise<void>;
  onSettingsUpdated?: (nextSettings: Record<string, unknown>) => void;
  onRestartWithFlags: (opts: {
    sandbox: boolean;
    dangerouslySkipPermissions: boolean;
    processPerSession: boolean;
  }) => Promise<void>;
  onToggleAutoApprove: (enabled: boolean) => Promise<void>;
  onSelectProfile: (profileId: string) => Promise<void>;
  onReloadProfiles: () => Promise<void>;
  onToast: (level: 'error' | 'info' | 'success', text: string) => void;
}) {
  const [subTab, setSubTab] = useState<SettingsSubTab>('general');
  const [sandboxFlag, setSandboxFlag] = useState(status?.sandbox ?? false);
  const [skipPermFlag, setSkipPermFlag] = useState(status?.dangerouslySkipPermissions ?? false);
  const [procPerSessionFlag, setProcPerSessionFlag] = useState(status?.processPerSession ?? false);
  const [restartingAcp, setRestartingAcp] = useState(false);

  // Settings object + raw JSON mirror
  const [settingsObj, setSettingsObj] = useState<Record<string, unknown>>(
    settingsSnap?.settings || {},
  );
  const [rawJson, setRawJson] = useState(
    settingsSnap ? JSON.stringify(settingsSnap.settings, null, 2) : '',
  );
  const [saving, setSaving] = useState(false);

  // Permissions add form
  const [ruleBucket, setRuleBucket] = useState<RuleBucket>('allow');
  const [ruleAction, setRuleAction] = useState<string>('command');
  const [ruleTarget, setRuleTarget] = useState('');

  // MCP & Agents lazy-loaded state (doesn't block fast settings.json rendering)
  const [mcpServers, setMcpServers] = useState<McpServerItem[]>([]);
  const [mcpLoaded, setMcpLoaded] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [agentsOutput, setAgentsOutput] = useState<string | null>(null);
  const [showAddMcp, setShowAddMcp] = useState(false);
  const [mcpName, setMcpName] = useState('');
  const [mcpType, setMcpType] = useState<'stdio' | 'http'>('stdio');
  const [mcpCommandOrUrl, setMcpCommandOrUrl] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpEnvOrHeaders, setMcpEnvOrHeaders] = useState('');

  useEffect(() => {
    setSandboxFlag(status?.sandbox ?? false);
    setSkipPermFlag(status?.dangerouslySkipPermissions ?? false);
    setProcPerSessionFlag(status?.processPerSession ?? false);
  }, [status?.sandbox, status?.dangerouslySkipPermissions, status?.processPerSession]);

  useEffect(() => {
    if (settingsSnap) {
      setSettingsObj(settingsSnap.settings);
      setRawJson(JSON.stringify(settingsSnap.settings, null, 2));
    }
  }, [settingsSnap]);

  // Load MCP servers asynchronously in the background without blocking settings.json
  useEffect(() => {
    let cancelled = false;
    setMcpBusy(true);
    void api
      .listMcpServers()
      .then((res) => {
        if (!cancelled) {
          setMcpServers(res.servers);
          setMcpLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setMcpLoaded(true);
      })
      .finally(() => {
        if (!cancelled) setMcpBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [status?.activeProfileId]);

  useEffect(() => {
    setAgentsOutput(null);
  }, [status?.activeProfileId]);

  useEffect(() => {
    if (subTab === 'raw' && agentsOutput === null) {
      void api
        .getAgentsOutput()
        .then((res) => setAgentsOutput(res.output))
        .catch(() => setAgentsOutput(''));
    }
  }, [subTab, agentsOutput]);

  async function persistSettings(next: Record<string, unknown>, successMsg = 'settings.json 已保存') {
    setSaving(true);
    try {
      await api.saveSettings(next);
      setSettingsObj(next);
      setRawJson(JSON.stringify(next, null, 2));
      onSettingsUpdated?.(next);
      onToast('success', successMsg);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleAddPermissionRule(e: React.FormEvent) {
    e.preventDefault();
    const target = ruleTarget.trim();
    if (!target) return;
    const formatted = target.includes('(') && target.endsWith(')')
      ? target
      : `${ruleAction}(${target})`;

    const perms = extractPermissions(settingsObj);
    if (perms[ruleBucket].includes(formatted)) {
      onToast('info', '该规则已存在');
      return;
    }

    const nextPerms: PermissionsShape = {
      ...perms,
      [ruleBucket]: [...perms[ruleBucket], formatted],
    };
    const nextSettings: Record<string, unknown> = {
      ...settingsObj,
      permissions: nextPerms,
    };
    setRuleTarget('');
    await persistSettings(nextSettings, `已添加到 permissions.${ruleBucket}`);
  }

  async function handleRemovePermissionRule(bucket: RuleBucket, rule: string) {
    const perms = extractPermissions(settingsObj);
    const nextPerms: PermissionsShape = {
      ...perms,
      [bucket]: perms[bucket].filter((r) => r !== rule),
    };
    await persistSettings(
      { ...settingsObj, permissions: nextPerms },
      `已从 permissions.${bucket} 移除规则`,
    );
  }

  async function handleAddMcp(e: React.FormEvent) {
    e.preventDefault();
    setMcpBusy(true);
    try {
      const extraLines = mcpEnvOrHeaders
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const parsedArgs = mcpArgs.trim() ? splitShellArgs(mcpArgs.trim()) : [];
      const res = await api.addMcpServer({
        name: mcpName.trim(),
        type: mcpType,
        commandOrUrl: mcpCommandOrUrl.trim(),
        args: mcpType === 'stdio' ? parsedArgs : undefined,
        env: mcpType === 'stdio' ? extraLines : undefined,
        headers: mcpType === 'http' ? extraLines : undefined,
      });
      setMcpServers(res.servers);
      setShowAddMcp(false);
      setMcpName('');
      setMcpCommandOrUrl('');
      setMcpArgs('');
      setMcpEnvOrHeaders('');
      onToast('success', res.message || 'MCP 服务器已添加（重启 ACP 后在会话生效）');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setMcpBusy(false);
    }
  }

  async function handleToggleMcp(server: McpServerItem) {
    setMcpBusy(true);
    try {
      const res = await api.toggleMcpServer(server.name, !server.enabled);
      setMcpServers(res.servers);
      onToast('success', res.message || `${server.name} 已${!server.enabled ? '启用' : '禁用'}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setMcpBusy(false);
    }
  }

  async function handleRemoveMcp(name: string) {
    setMcpBusy(true);
    try {
      const res = await api.removeMcpServer(name);
      setMcpServers(res.servers);
      onToast('success', res.message || `已删除 MCP: ${name}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setMcpBusy(false);
    }
  }

  async function handleRefreshMcp() {
    setMcpBusy(true);
    try {
      const res = await api.listMcpServers();
      setMcpServers(res.servers);
      setMcpLoaded(true);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setMcpBusy(false);
    }
  }

  const perms = extractPermissions(settingsObj);

  return (
    <div className="flex-1 min-h-0 flex flex-col text-xs">
      {/* Sub-navigation */}
      <div className="px-2.5 py-2 border-b border-zinc-800/80 bg-zinc-900/40 flex items-center gap-1 shrink-0">
        {(
          [
            { id: 'general', label: '常规', icon: Sliders },
            { id: 'permissions', label: '权限规则', icon: Shield },
            { id: 'mcp', label: `MCP (${mcpServers.length})`, icon: Plug },
            { id: 'raw', label: 'JSON', icon: Code2 },
          ] as const
        ).map(({ id, label, icon: Icon }) => {
          const active = subTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/35'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 border border-transparent'
              }`}
            >
              <Icon className="w-3 h-3" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* GENERAL SUB-TAB */}
      {subTab === 'general' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-3.5">
          {uiPrefs && onUpdateUiPrefs && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 space-y-2.5">
              <div className="font-semibold text-zinc-200">外观主题与字体大小</div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'dark', label: '深色', icon: Moon },
                    { id: 'light', label: '浅色', icon: Sun },
                    { id: 'system', label: '跟随系统', icon: Monitor },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = uiPrefs.theme === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onUpdateUiPrefs({ theme: id as ThemePreference })}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'border-indigo-500/50 bg-indigo-600/20 text-indigo-200'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2 pt-1">
                <label className="flex items-center justify-between gap-3">
                  <span className="text-zinc-300">编辑器字号</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={10}
                      max={18}
                      step={1}
                      value={uiPrefs.editorFontSize}
                      onChange={(e) =>
                        onUpdateUiPrefs({ editorFontSize: Number(e.target.value) })
                      }
                      className="w-24 accent-indigo-500 cursor-pointer"
                    />
                    <span className="font-mono text-[11px] text-zinc-400 w-9 text-right">
                      {uiPrefs.editorFontSize}px
                    </span>
                  </div>
                </label>

                <label className="flex items-center justify-between gap-3">
                  <span className="text-zinc-300">终端字号</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="range"
                      min={10}
                      max={18}
                      step={0.5}
                      value={uiPrefs.terminalFontSize}
                      onChange={(e) =>
                        onUpdateUiPrefs({ terminalFontSize: Number(e.target.value) })
                      }
                      className="w-24 accent-indigo-500 cursor-pointer"
                    />
                    <span className="font-mono text-[11px] text-zinc-400 w-9 text-right">
                      {uiPrefs.terminalFontSize}px
                    </span>
                  </div>
                </label>
              </div>
            </div>
          )}

          {status && status.availableProfiles.length > 0 && (
            <div className="rounded-xl border border-indigo-500/25 bg-indigo-950/15 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-indigo-200">cc-switch Profile</span>
                <button
                  type="button"
                  onClick={() => void onReloadProfiles().then(() => onReloadSettings())}
                  title="重新读取 ~/.cc-switch/cc-switch.db"
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" /> Sync
                </button>
              </div>
              <select
                value={status.activeProfileId || ''}
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) void onSelectProfile(id).then(() => onReloadSettings());
                }}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
              >
                {status.availableProfiles.map((p) => (
                  <option key={p.id} value={p.id} className="bg-zinc-900">
                    {p.name}
                  </option>
                ))}
              </select>
              {status.activeProfile && (
                <div className="space-y-1 text-[11px] font-mono text-zinc-400 pt-1">
                  {status.activeProfile.baseUrl && (
                    <div className="truncate">
                      <span className="text-zinc-500">Base URL: </span>
                      <span className="text-zinc-200">{status.activeProfile.baseUrl}</span>
                    </div>
                  )}
                  {status.activeProfile.defaultModel && (
                    <div className="truncate">
                      <span className="text-zinc-500">Default Model: </span>
                      <span className="text-indigo-300">{status.activeProfile.defaultModel}</span>
                    </div>
                  )}
                  {status.activeProfile.appDataDir && (
                    <div className="truncate" title={status.activeProfile.appDataDir}>
                      <span className="text-zinc-500">Data Dir: </span>
                      <span className="text-zinc-300">{status.activeProfile.appDataDir}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 space-y-2.5">
            <div className="font-semibold text-zinc-200">ACP Server Runtime Flags</div>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-zinc-300">--sandbox (终端沙盒限制)</span>
              <input
                type="checkbox"
                checked={sandboxFlag}
                onChange={(e) => setSandboxFlag(e.target.checked)}
                className="accent-indigo-500"
              />
            </label>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-zinc-300">--dangerously-skip-permissions (自动批准，即时)</span>
              <input
                type="checkbox"
                checked={skipPermFlag}
                onChange={(e) => {
                  const next = e.target.checked;
                  setSkipPermFlag(next);
                  void onToggleAutoApprove(next);
                }}
                className="accent-amber-500"
              />
            </label>
            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-zinc-300">--process-per-session (每会话独立进程)</span>
              <input
                type="checkbox"
                checked={procPerSessionFlag}
                onChange={(e) => setProcPerSessionFlag(e.target.checked)}
                className="accent-indigo-500"
              />
            </label>
            <button
              type="button"
              disabled={restartingAcp}
              onClick={() => {
                setRestartingAcp(true);
                void onRestartWithFlags({
                  sandbox: sandboxFlag,
                  dangerouslySkipPermissions: skipPermFlag,
                  processPerSession: procPerSessionFlag,
                }).finally(() => setRestartingAcp(false));
              }}
              className="w-full rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer"
            >
              {restartingAcp ? 'Restarting agy acp…' : 'Apply & Restart agy acp'}
            </button>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 space-y-2.5">
            <div className="font-semibold text-zinc-200">CLI 默认安全策略 (`settings.json`)</div>
            <label className="block space-y-1">
              <span className="text-zinc-400 text-[11px]">toolPermission</span>
              <select
                disabled={saving || settingsLoading}
                value={String(settingsObj.toolPermission || 'request-review')}
                onChange={(e) =>
                  void persistSettings({ ...settingsObj, toolPermission: e.target.value })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
              >
                <option value="request-review">request-review（默认询问）</option>
                <option value="proceed-in-sandbox">proceed-in-sandbox（沙盒内自动放行）</option>
                <option value="always-proceed">always-proceed（始终放行）</option>
                <option value="strict">strict（严格每步询问）</option>
              </select>
            </label>

            <label className="flex items-center justify-between gap-2 cursor-pointer pt-1">
              <span className="text-zinc-300">enableTerminalSandbox</span>
              <input
                type="checkbox"
                disabled={saving}
                checked={Boolean(settingsObj.enableTerminalSandbox)}
                onChange={(e) =>
                  void persistSettings({
                    ...settingsObj,
                    enableTerminalSandbox: e.target.checked,
                  })
                }
                className="accent-indigo-500"
              />
            </label>

            <label className="flex items-center justify-between gap-2 cursor-pointer">
              <span className="text-zinc-300">allowNonWorkspaceAccess</span>
              <input
                type="checkbox"
                disabled={saving}
                checked={Boolean(settingsObj.allowNonWorkspaceAccess)}
                onChange={(e) =>
                  void persistSettings({
                    ...settingsObj,
                    allowNonWorkspaceAccess: e.target.checked,
                  })
                }
                className="accent-indigo-500"
              />
            </label>
          </div>
        </div>
      )}

      {/* PERMISSIONS RULES SUB-TAB */}
      {subTab === 'permissions' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-3.5">
          {settingsLoading && !settingsSnap ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 py-10 flex items-center justify-center gap-2 text-zinc-500">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>正在加载权限规则…</span>
            </div>
          ) : (
            <>
          <form
            onSubmit={(e) => void handleAddPermissionRule(e)}
            className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 space-y-2"
          >
            <div className="font-semibold text-zinc-200">新增权限规则</div>
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={ruleBucket}
                onChange={(e) => setRuleBucket(e.target.value as RuleBucket)}
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
              >
                <option value="allow">Allow（允许）</option>
                <option value="ask">Ask（询问）</option>
                <option value="deny">Deny（禁止）</option>
              </select>
              <select
                value={ruleAction}
                onChange={(e) => setRuleAction(e.target.value)}
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs font-mono text-zinc-200 focus:outline-none focus:border-indigo-500"
              >
                {RULE_ACTIONS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={ruleTarget}
                onChange={(e) => setRuleTarget(e.target.value)}
                placeholder="例如: git status 或 regex:pnpm (test|lint)"
                className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
              />
              <button
                type="submit"
                disabled={saving || !ruleTarget.trim()}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-2.5 py-1.5 text-xs font-medium text-white cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" /> 添加
              </button>
            </div>
          </form>

          {(
            [
              { bucket: 'allow' as const, label: 'Allow 规则', badge: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30' },
              { bucket: 'ask' as const, label: 'Ask 规则', badge: 'text-amber-300 bg-amber-500/15 border-amber-500/30' },
              { bucket: 'deny' as const, label: 'Deny 规则', badge: 'text-rose-300 bg-rose-500/15 border-rose-500/30' },
            ]
          ).map(({ bucket, label, badge }) => (
            <div key={bucket} className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-300">{label}</span>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-mono ${badge}`}>
                  {perms[bucket].length}
                </span>
              </div>
              {perms[bucket].length === 0 ? (
                <div className="rounded-lg border border-dashed border-zinc-800 py-2.5 text-center text-[11px] text-zinc-500">
                  暂无 {bucket} 规则
                </div>
              ) : (
                <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                  {perms[bucket].map((rule) => (
                    <div
                      key={rule}
                      className="group flex items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-1.5"
                    >
                      <span className="font-mono text-[11px] text-zinc-300 break-all">{rule}</span>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleRemovePermissionRule(bucket, rule)}
                        title="删除规则"
                        className="opacity-60 group-hover:opacity-100 rounded p-1 text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
            </>
          )}
        </div>
      )}

      {/* MCP SERVERS SUB-TAB */}
      {subTab === 'mcp' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-zinc-200">
              MCP 服务器 ({mcpServers.length})
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={mcpBusy}
                onClick={() => void handleRefreshMcp()}
                title="刷新 MCP 列表"
                className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${mcpBusy ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => setShowAddMcp((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> 添加 MCP
              </button>
            </div>
          </div>

          {showAddMcp && (
            <form
              onSubmit={(e) => void handleAddMcp(e)}
              className="rounded-xl border border-indigo-500/35 bg-indigo-950/15 p-3 space-y-2.5"
            >
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="text"
                  required
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="名称 (如 fs)"
                  className="col-span-2 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                />
                <select
                  value={mcpType}
                  onChange={(e) => setMcpType(e.target.value as 'stdio' | 'http')}
                  className="rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
                >
                  <option value="stdio">stdio</option>
                  <option value="http">http</option>
                </select>
              </div>
              <input
                type="text"
                required
                value={mcpCommandOrUrl}
                onChange={(e) => setMcpCommandOrUrl(e.target.value)}
                placeholder={mcpType === 'stdio' ? '命令 (如 npx)' : 'URL (如 https://example.com/mcp)'}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
              />
              {mcpType === 'stdio' && (
                <input
                  type="text"
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder="参数 (空格分隔, 如 -y @modelcontextprotocol/server-filesystem /work)"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                />
              )}
              <textarea
                rows={2}
                value={mcpEnvOrHeaders}
                onChange={(e) => setMcpEnvOrHeaders(e.target.value)}
                placeholder={
                  mcpType === 'stdio'
                    ? '可选环境变量，每行一条 KEY=VALUE'
                    : '可选 HTTP Header，每行一条 Key: Value'
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-100 focus:outline-none focus:border-indigo-500"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowAddMcp(false)}
                  className="rounded-lg border border-zinc-800 px-2.5 py-1 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={mcpBusy}
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3 py-1 font-medium text-white cursor-pointer"
                >
                  保存 MCP
                </button>
              </div>
            </form>
          )}

          {mcpBusy && !mcpLoaded ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 py-8 flex items-center justify-center gap-2 text-zinc-500">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>正在加载 MCP 服务器…</span>
            </div>
          ) : mcpServers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-800 py-8 px-4 text-center text-zinc-500 space-y-1">
              <Plug className="w-5 h-5 mx-auto text-zinc-600 mb-1.5" />
              <div>暂无已配置的 MCP 服务器</div>
              <div className="text-[11px] text-zinc-600">
                点击右上角「添加 MCP」即可直接调用 <code>agy mcp add</code>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {mcpServers.map((s) => (
                <div
                  key={s.name}
                  className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono font-semibold text-zinc-100 truncate">
                        {s.name}
                      </span>
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-mono text-zinc-400">
                        {s.type}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={mcpBusy}
                        onClick={() => void handleToggleMcp(s)}
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                          s.enabled
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                            : 'border-zinc-700 bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {s.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                      <button
                        type="button"
                        disabled={mcpBusy}
                        onClick={() => void handleRemoveMcp(s.name)}
                        title="移除此 MCP 服务器"
                        className="rounded p-1 text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-zinc-400 break-all">{s.target}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* RAW JSON & AGENTS SUB-TAB */}
      {subTab === 'raw' && (
        <div className="flex-1 overflow-y-auto p-3 space-y-3.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-zinc-200">settings.json</span>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  try {
                    const parsed = JSON.parse(rawJson);
                    void persistSettings(parsed);
                  } catch (err) {
                    onToast('error', err instanceof Error ? err.message : 'Invalid JSON');
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
              >
                <Save className="w-3 h-3" /> Save
              </button>
            </div>
            {settingsSnap && (
              <div className="text-[10px] font-mono text-zinc-500 truncate">
                {settingsSnap.settingsPath}
              </div>
            )}
            {settingsLoading && !settingsSnap ? (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950 py-10 flex items-center justify-center gap-2 text-zinc-500">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Loading settings.json…</span>
              </div>
            ) : (
              <textarea
                rows={13}
                value={rawJson}
                onChange={(e) => setRawJson(e.target.value)}
                spellCheck={false}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-200 focus:outline-none focus:border-indigo-500/60"
              />
            )}
          </div>

          <div className="space-y-1">
            <div className="font-semibold text-zinc-300">Agents (`agy agents`)</div>
            <pre className="rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-400 whitespace-pre-wrap max-h-40 overflow-auto">
              {agentsOutput === null ? 'Loading agents…' : agentsOutput || '(none)'}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
