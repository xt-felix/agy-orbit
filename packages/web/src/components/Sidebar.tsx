import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Folder,
  FolderTree,
  KeyRound,
  Layers,
  List,
  Loader2,
  MessageSquare,
  Monitor,
  Moon,
  Orbit,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sun,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { ServerStatus, SessionSummary } from '@agy-client/shared';
import type { ThemePreference } from '../hooks/useUiPreferences';

function safeDecode(p: string): string {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

function basename(p: string): string {
  const clean = safeDecode(p).replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) || '/' : clean || '.';
}

function relativeTime(iso: string | null): string {
  if (!iso) return '';
  const diff = Date.now() - Date.parse(iso);
  if (Number.isNaN(diff) || diff < 0) return '';
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

export function Sidebar({
  status,
  wsConnected,
  sessions,
  selectedSessionId,
  splitSessionId,
  onNewSessionModal,
  onQuickNewSession,
  onSelectSession,
  onOpenSessionInSplit,
  onCloseSession,
  onRefreshSessions,
  onOpenAuthModal,
  onRestartAcp,
  onSelectProfile,
  theme,
  onCycleTheme,
}: {
  status: ServerStatus | null;
  wsConnected: boolean;
  sessions: SessionSummary[];
  selectedSessionId: string | null;
  splitSessionId?: string | null;
  onNewSessionModal: () => void;
  onQuickNewSession: () => Promise<void>;
  onSelectSession: (session: SessionSummary) => Promise<void>;
  onOpenSessionInSplit?: (session: SessionSummary) => Promise<void>;
  onCloseSession: (sessionId: string) => Promise<void>;
  onRefreshSessions: () => Promise<void>;
  onOpenAuthModal: () => void;
  onRestartAcp: () => Promise<void>;
  onSelectProfile: (profileId: string) => Promise<void>;
  theme?: ThemePreference;
  onCycleTheme?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [switchingProfile, setSwitchingProfile] = useState(false);
  const [groupByDir, setGroupByDir] = useState(() => {
    try {
      return localStorage.getItem('agy_sidebar_grouped') === '1';
    } catch {
      return false;
    }
  });
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        (s.title || '').toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q) ||
        s.sessionId.toLowerCase().includes(q),
    );
  }, [sessions, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const s of filtered) {
      const key = s.cwd || '(unknown)';
      const list = map.get(key) || [];
      list.push(s);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  function toggleGroupMode() {
    const next = !groupByDir;
    setGroupByDir(next);
    try {
      localStorage.setItem('agy_sidebar_grouped', next ? '1' : '0');
    } catch {
      // ignore
    }
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await onRefreshSessions();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <aside className="w-72 shrink-0 border-r border-zinc-800/90 bg-zinc-950 flex flex-col h-full">
      {/* Brand Header */}
      <div className="h-13 px-3.5 border-b border-zinc-800/90 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center shrink-0">
            <Orbit className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-100 truncate">Orbit</div>
            <div className="text-[10px] text-zinc-500 font-mono truncate">
              {status?.agentInfo?.version ? `ACP v${status.agentInfo.version}` : 'Connecting…'}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleRefresh()}
          title="刷新会话列表"
          className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* New Session Buttons */}
      <div className="p-3 space-y-2 border-b border-zinc-900">
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => void onQuickNewSession()}
            disabled={!status?.connected || status.authRequired}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-3 py-2 text-xs font-medium text-white transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Session</span>
          </button>
          <button
            type="button"
            onClick={onNewSessionModal}
            disabled={!status?.connected || status.authRequired}
            title="选择工作区目录与额外目录新建会话"
            className="rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 px-2.5 py-2 text-xs text-zinc-300 transition-colors cursor-pointer"
          >
            目录…
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索会话或路径…"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900/70 pl-8 pr-2.5 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/60"
            />
          </div>
          <button
            type="button"
            onClick={toggleGroupMode}
            title={groupByDir ? '切换为按时间平铺列表' : '按项目目录分组显示'}
            className={`rounded-lg border p-1.5 transition-colors cursor-pointer shrink-0 ${
              groupByDir
                ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-300'
                : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800'
            }`}
          >
            {groupByDir ? <FolderTree className="w-3.5 h-3.5" /> : <List className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Session List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {filtered.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-zinc-500">
            {sessions.length === 0
              ? '暂无会话，点击上方 New Session 开始'
              : '没有匹配的会话'}
          </div>
        ) : groupByDir ? (
          grouped.map(([cwdKey, groupSessions]) => {
            const collapsed = Boolean(collapsedGroups[cwdKey]);
            return (
              <div key={cwdKey} className="mb-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedGroups((prev) => ({ ...prev, [cwdKey]: !prev[cwdKey] }))
                  }
                  title={cwdKey}
                  className="w-full flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium text-zinc-400 hover:text-zinc-200 rounded-lg hover:bg-zinc-900/60 cursor-pointer"
                >
                  {collapsed ? (
                    <ChevronRight className="w-3 h-3 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3 h-3 shrink-0" />
                  )}
                  <Folder className="w-3 h-3 text-amber-400/80 shrink-0" />
                  <span className="font-mono truncate">{basename(cwdKey)}</span>
                  <span className="ml-auto text-[10px] text-zinc-600 font-mono">
                    {groupSessions.length}
                  </span>
                </button>
                {!collapsed && (
                  <div className="pl-2 mt-0.5 space-y-0.5">
                    {groupSessions.map((s) => {
                      const selected = s.sessionId === selectedSessionId;
                      const inSplit = Boolean(splitSessionId && s.sessionId === splitSessionId);
                      return (
                        <div
                          key={s.sessionId}
                          onClick={() => void onSelectSession(s)}
                          className={`group flex items-start justify-between gap-1.5 rounded-xl px-2.5 py-1.5 cursor-pointer transition-colors border ${
                            selected
                              ? 'bg-indigo-600/15 border-indigo-500/35 text-zinc-100'
                              : inSplit
                                ? 'bg-sky-600/10 border-sky-500/30 text-zinc-100'
                                : 'border-transparent hover:bg-zinc-900/90 text-zinc-300'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              {s.isRunning ? (
                                <Loader2 className="w-3 h-3 text-indigo-400 animate-spin shrink-0" />
                              ) : (
                                <MessageSquare
                                  className={`w-3 h-3 shrink-0 ${
                                    inSplit
                                      ? 'text-sky-400'
                                      : s.isLoaded
                                        ? 'text-indigo-400'
                                        : 'text-zinc-600'
                                  }`}
                                />
                              )}
                              <span className="text-xs font-medium truncate">
                                {s.title || `Session ${s.sessionId.slice(0, 8)}`}
                              </span>
                              {inSplit && (
                                <span className="rounded bg-sky-500/15 border border-sky-500/30 px-1 py-0.2 text-[9px] text-sky-300 shrink-0">
                                  分屏
                                </span>
                              )}
                            </div>
                            {s.updatedAt && (
                              <div className="mt-0.5 text-[10px] text-zinc-500 font-mono pl-4.5">
                                {relativeTime(s.updatedAt)}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            {onOpenSessionInSplit && !selected && (
                              <button
                                type="button"
                                title="在右侧分屏打开"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onOpenSessionInSplit(s);
                                }}
                                className="opacity-0 group-hover:opacity-100 rounded p-1 text-zinc-500 hover:text-sky-300 hover:bg-zinc-800 transition-all cursor-pointer"
                              >
                                <Columns2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {s.isLoaded && (
                              <button
                                type="button"
                                title="关闭此会话"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onCloseSession(s.sessionId);
                                }}
                                className="opacity-0 group-hover:opacity-100 rounded p-1 text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 transition-all cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        ) : (
          filtered.map((s) => {
            const selected = s.sessionId === selectedSessionId;
            const inSplit = Boolean(splitSessionId && s.sessionId === splitSessionId);
            return (
              <div
                key={s.sessionId}
                onClick={() => void onSelectSession(s)}
                className={`group flex items-start justify-between gap-1.5 rounded-xl px-2.5 py-2 cursor-pointer transition-colors border ${
                  selected
                    ? 'bg-indigo-600/15 border-indigo-500/35 text-zinc-100'
                    : inSplit
                      ? 'bg-sky-600/10 border-sky-500/30 text-zinc-100'
                      : 'border-transparent hover:bg-zinc-900/90 text-zinc-300'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    {s.isRunning ? (
                      <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                    ) : (
                      <MessageSquare
                        className={`w-3.5 h-3.5 shrink-0 ${
                          inSplit ? 'text-sky-400' : s.isLoaded ? 'text-indigo-400' : 'text-zinc-600'
                        }`}
                      />
                    )}
                    <span className="text-xs font-medium truncate">
                      {s.title || `Session ${s.sessionId.slice(0, 8)}`}
                    </span>
                    {inSplit && (
                      <span className="rounded bg-sky-500/15 border border-sky-500/30 px-1 py-0.2 text-[9px] text-sky-300 shrink-0">
                        分屏
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[10px] text-zinc-500 font-mono">
                    <span className="truncate">{basename(s.cwd)}</span>
                    {s.updatedAt && <span className="shrink-0">· {relativeTime(s.updatedAt)}</span>}
                  </div>
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  {onOpenSessionInSplit && !selected && (
                    <button
                      type="button"
                      title="在右侧分屏打开"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onOpenSessionInSplit(s);
                      }}
                      className="opacity-0 group-hover:opacity-100 rounded p-1 text-zinc-500 hover:text-sky-300 hover:bg-zinc-800 transition-all cursor-pointer"
                    >
                      <Columns2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {s.isLoaded && (
                    <button
                      type="button"
                      title="关闭此会话"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onCloseSession(s.sessionId);
                      }}
                      className="opacity-0 group-hover:opacity-100 rounded p-1 text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 transition-all cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer Status */}
      <div className="border-t border-zinc-800/90 p-3 space-y-2.5 bg-zinc-950/80 text-xs">
        {status && status.availableProfiles.length > 1 && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-zinc-500">
              <span className="inline-flex items-center gap-1 uppercase tracking-wider font-semibold">
                <Layers className="w-3 h-3 text-indigo-400" />
                cc-switch Profile
              </span>
              {switchingProfile && <Loader2 className="w-3 h-3 animate-spin text-indigo-400" />}
            </div>
            <select
              disabled={switchingProfile}
              value={status.activeProfileId || ''}
              title={status.activeProfile?.name || ''}
              onChange={(e) => {
                const nextId = e.target.value;
                if (!nextId) return;
                setSwitchingProfile(true);
                void onSelectProfile(nextId).finally(() => setSwitchingProfile(false));
              }}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 pl-2 pr-6 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-indigo-500/60 cursor-pointer disabled:opacity-50 truncate"
            >
              {status.availableProfiles.map((p) => (
                <option key={p.id} value={p.id} className="bg-zinc-900 text-zinc-100">
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {wsConnected && status?.connected ? (
              <Wifi className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            )}
            <span className="text-[11px] text-zinc-300 truncate">
              {!wsConnected
                ? 'WS Disconnected'
                : !status?.connected
                  ? 'ACP Offline'
                  : status.authRequired
                    ? 'Auth Required'
                    : 'ACP Connected'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => void onRestartAcp()}
            title="重启 agy acp 进程"
            className="text-[11px] text-zinc-400 hover:text-zinc-100 underline underline-offset-2 cursor-pointer"
          >
            Restart
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {status?.sandbox && (
            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] text-emerald-300">
              <Shield className="w-2.5 h-2.5" /> Sandbox
            </span>
          )}
          {status?.dangerouslySkipPermissions && (
            <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-300">
              Auto-Approve
            </span>
          )}
          {onCycleTheme && (
            <button
              type="button"
              onClick={onCycleTheme}
              title={`切换外观主题（当前: ${theme === 'light' ? '浅色' : theme === 'system' ? '跟随系统' : '深色'}）`}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] border border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
            >
              {theme === 'light' ? (
                <Sun className="w-2.5 h-2.5 text-amber-400" />
              ) : theme === 'system' ? (
                <Monitor className="w-2.5 h-2.5" />
              ) : (
                <Moon className="w-2.5 h-2.5 text-indigo-400" />
              )}
              <span>{theme === 'light' ? 'Light' : theme === 'system' ? 'Auto' : 'Dark'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAuthModal}
            className={`ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] border transition-colors cursor-pointer ${
              status?.authRequired
                ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <KeyRound className="w-2.5 h-2.5" />
            <span>{status?.authenticated ? 'Auth OK' : 'Sign in'}</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
