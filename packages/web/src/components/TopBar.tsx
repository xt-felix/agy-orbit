import {
  Activity,
  Bell,
  BellOff,
  Columns2,
  Command,
  Download,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  PanelLeft,
  Search,
  Settings,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Terminal,
} from 'lucide-react';
import type { SessionState } from '@agy-client/shared';

export type DrawerTab = 'files' | 'search' | 'git' | 'settings' | 'protocol';

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function safeDecode(p: string): string {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

export function TopBar({
  session,
  autoApprove,
  notificationsEnabled,
  splitOpen,
  terminalOpen,
  sidebarOpen,
  onToggleSidebar,
  onToggleAutoApprove,
  onToggleNotifications,
  onToggleSplit,
  onToggleTerminal,
  onOpenCommandPalette,
  onOpenInVsCode,
  onExportMarkdown,
  drawerTab,
  onSelectDrawerTab,
  onChangeConfig,
  onChangeMode,
}: {
  session: SessionState | null;
  autoApprove: boolean;
  notificationsEnabled: boolean;
  splitOpen: boolean;
  terminalOpen: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onToggleAutoApprove: (enabled: boolean) => Promise<void>;
  onToggleNotifications: () => Promise<void>;
  onToggleSplit: () => void;
  onToggleTerminal: () => void;
  onOpenCommandPalette: () => void;
  onOpenInVsCode: () => void;
  onExportMarkdown: () => void;
  drawerTab: DrawerTab | null;
  onSelectDrawerTab: (tab: DrawerTab) => void;
  onChangeConfig: (configId: string, value: string | boolean) => Promise<void>;
  onChangeMode: (modeId: string) => Promise<void>;
}) {
  const usagePct =
    session?.usage && session.usage.size > 0
      ? Math.min(100, (session.usage.used / session.usage.size) * 100)
      : 0;

  const hasModeConfig = session?.configOptions.some(
    (o) => o.category === 'mode' || o.id === 'mode',
  );

  const selectConfigs = (session?.configOptions || []).filter(
    (o) => o.type === 'select' && o.options && o.options.length > 0,
  );
  const showSubBar =
    Boolean(session) &&
    (selectConfigs.length > 0 ||
      (!hasModeConfig && (session?.modes.length || 0) > 0) ||
      Boolean(session?.usage && session.usage.size > 0));

  return (
    <div className="shrink-0 bg-zinc-950/95">
      {/* Row 1: Primary Header (container-responsive, never clips even in Wide Drawer mode) */}
      <header className="@container h-13 border-b border-zinc-800/90 px-2.5 flex items-center justify-between gap-1.5 overflow-hidden">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={onToggleSidebar}
            title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
            className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
          >
            <PanelLeft className="w-4 h-4" />
          </button>

          {session ? (
            <div className="min-w-0 flex-1 hidden @[360px]:block">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-xs font-semibold text-zinc-100 truncate">
                  {session.title || 'New Conversation'}
                </h1>
                {session.additionalDirectories.length > 0 && (
                  <span className="rounded bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300 shrink-0">
                    +{session.additionalDirectories.length} dirs
                  </span>
                )}
              </div>
              <div
                className="text-[11px] font-mono text-zinc-500 truncate"
                title={safeDecode(session.cwd)}
              >
                {safeDecode(session.cwd)}
              </div>
            </div>
          ) : (
            <div className="text-xs font-medium text-zinc-400 truncate hidden @[360px]:block">
              No active session
            </div>
          )}
        </div>

        {/* Always-visible compact action buttons */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => void onToggleAutoApprove(!autoApprove)}
            title={
              autoApprove
                ? '自动批准已开启（点击关闭，无需重启）'
                : '点击开启自动批准模式（即时生效，无需重启，且自动记住）'
            }
            className={`inline-flex items-center gap-1 rounded-lg border px-1.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              autoApprove
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                : 'border-zinc-800 bg-zinc-900/90 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800'
            }`}
          >
            {autoApprove ? (
              <ShieldOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            )}
            <span className="hidden @[540px]:inline">{autoApprove ? 'Auto' : 'Ask'}</span>
          </button>

          <button
            type="button"
            onClick={() => void onToggleNotifications()}
            title={notificationsEnabled ? '后台完成/审批桌面通知已开启' : '开启后台任务桌面通知'}
            className={`hidden @[420px]:inline-flex rounded-lg p-1.5 border transition-colors cursor-pointer shrink-0 ${
              notificationsEnabled
                ? 'border-indigo-500/35 bg-indigo-500/15 text-indigo-300'
                : 'border-transparent text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800'
            }`}
          >
            {notificationsEnabled ? (
              <Bell className="w-3.5 h-3.5" />
            ) : (
              <BellOff className="w-3.5 h-3.5" />
            )}
          </button>

          {session && session.timeline.length > 0 && (
            <button
              type="button"
              onClick={onExportMarkdown}
              title="导出当前会话为 Markdown (.md)"
              className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          )}

          <div className="flex items-center gap-0.5 pl-1 ml-0.5 border-l border-zinc-800 shrink-0">
            <button
              type="button"
              onClick={onOpenCommandPalette}
              title="快速打开文件 / 命令面板 (Cmd+P / Cmd+Shift+P)"
              className="inline-flex items-center gap-1 rounded-lg p-1.5 text-xs text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 border border-transparent transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Command className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden @[620px]:inline text-[10px] font-mono text-zinc-500">⌘P</span>
            </button>
            <button
              type="button"
              onClick={onOpenInVsCode}
              title="在 VS Code 中打开当前工作区"
              className="hidden @[450px]:inline-flex rounded-lg p-1.5 text-zinc-400 hover:text-indigo-300 hover:bg-zinc-800 border border-transparent transition-colors cursor-pointer shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </button>
            <button
              type="button"
              data-testid="toggle-split-view"
              onClick={onToggleSplit}
              title={splitOpen ? '关闭双会话分屏对比' : '双会话分屏对比（并行运行两个 Agent）'}
              className={`inline-flex items-center gap-1 rounded-lg p-1.5 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                splitOpen
                  ? 'bg-sky-500/15 text-sky-300 border border-sky-500/35'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 border border-transparent'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden @[980px]:inline">分屏</span>
            </button>
            <button
              type="button"
              onClick={onToggleTerminal}
              title="内置终端面板 (Ctrl+`)"
              className={`inline-flex items-center gap-1 rounded-lg p-1.5 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                terminalOpen
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 border border-transparent'
              }`}
            >
              <Terminal className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden @[980px]:inline">Terminal</span>
            </button>
            {(
              [
                { id: 'files', icon: FolderOpen, label: 'Files & Editor' },
                { id: 'search', icon: Search, label: 'Search (⌘⇧F)' },
                { id: 'git', icon: FolderGit2, label: 'Git' },
                { id: 'settings', icon: Settings, label: 'Settings' },
                { id: 'protocol', icon: Activity, label: 'ACP Log' },
              ] as const
            ).map(({ id, icon: Icon, label }) => {
              const active = drawerTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectDrawerTab(id)}
                  title={label}
                  className={`inline-flex items-center gap-1 rounded-lg p-1.5 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/30'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden @[1080px]:inline">{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Row 2: Dedicated Session Controls Strip (Model / Thinking / Mode / Context Meter) */}
      {showSubBar && session && (
        <div className="border-b border-zinc-800/70 bg-zinc-900/35 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {selectConfigs.map((opt) => (
              <label
                key={opt.id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800/90 bg-zinc-900/90 px-2 py-1 text-xs whitespace-nowrap"
              >
                <span className="text-[10px] uppercase tracking-wider text-zinc-500 whitespace-nowrap">
                  {opt.name === 'Thinking Level' ? 'Think' : opt.name}
                </span>
                <select
                  value={String(opt.currentValue)}
                  onChange={(e) => void onChangeConfig(opt.id, e.target.value)}
                  className="bg-transparent text-xs text-zinc-200 focus:outline-none cursor-pointer"
                >
                  {opt.options!.map((o) => (
                    <option key={o.value} value={o.value} className="bg-zinc-900 text-zinc-100">
                      {o.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}

            {!hasModeConfig && session.modes.length > 0 && (
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800/90 bg-zinc-900/90 px-2 py-1 text-xs whitespace-nowrap">
                <SlidersHorizontal className="w-3 h-3 text-zinc-500 shrink-0" />
                <select
                  value={session.currentModeId || ''}
                  onChange={(e) => void onChangeMode(e.target.value)}
                  className="bg-transparent text-xs text-zinc-200 focus:outline-none cursor-pointer"
                >
                  {session.modes.map((m) => (
                    <option key={m.id} value={m.id} className="bg-zinc-900 text-zinc-100">
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {session.usage && session.usage.size > 0 && (
            <div
              title={`Context usage: ${session.usage.used.toLocaleString()} / ${session.usage.size.toLocaleString()} tokens`}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/70 px-2.5 py-1 text-[11px] font-mono text-zinc-400 whitespace-nowrap shrink-0"
            >
              <div className="w-12 h-1.5 rounded-full bg-zinc-800 overflow-hidden shrink-0">
                <div
                  className={`h-full rounded-full ${
                    usagePct > 80 ? 'bg-amber-400' : 'bg-indigo-400'
                  }`}
                  style={{ width: `${Math.max(2, usagePct)}%` }}
                />
              </div>
              <span className="whitespace-nowrap">
                {formatTokens(session.usage.used)} / {formatTokens(session.usage.size)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
