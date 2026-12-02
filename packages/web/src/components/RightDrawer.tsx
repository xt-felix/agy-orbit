import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  FolderOpen,
  Maximize2,
  Minimize2,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type { CliSettingsSnapshot, ProtocolLogEntry, ServerStatus } from '@agy-client/shared';
import type { UiPreferences } from '../hooks/useUiPreferences';
import * as api from '../lib/api';
import { FilesPanel } from './FilesPanel';
import { GitPanel } from './GitPanel';
import { SearchPanel } from './SearchPanel';
import { SettingsManager } from './SettingsManager';
import type { DrawerTab } from './TopBar';

export function RightDrawer({
  tab,
  cwd,
  sessionId,
  status,
  protocolLogs,
  fileRequest,
  refreshNonce = 0,
  onWorkspaceMutated,
  resolvedTheme,
  uiPrefs,
  onUpdateUiPrefs,
  onClose,
  onOpenFileAtLine,
  onOpenWorktreeSession,
  onAttachFile,
  onInsertSnippetToChat,
  onClearLogs,
  onRestartWithFlags,
  onToggleAutoApprove,
  onSelectProfile,
  onReloadProfiles,
  onToast,
}: {
  tab: DrawerTab;
  cwd: string;
  sessionId?: string;
  status: ServerStatus | null;
  protocolLogs: ProtocolLogEntry[];
  fileRequest?: { path: string; line?: number | null; nonce: number } | null;
  refreshNonce?: number;
  onWorkspaceMutated?: () => void;
  resolvedTheme: 'dark' | 'light';
  uiPrefs: UiPreferences;
  onUpdateUiPrefs: (patch: Partial<UiPreferences>) => void;
  onClose: () => void;
  onOpenFileAtLine: (path: string, line?: number | null) => void;
  onOpenWorktreeSession?: (worktreePath: string, openInSplit?: boolean) => Promise<void> | void;
  onAttachFile: (entry: { path: string; relativePath: string }) => void;
  onInsertSnippetToChat?: (snippet: string, file?: { path: string; relativePath: string }) => void;
  onClearLogs: () => void;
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
  // Resizable drawer width + Wide Workbench toggle (persisted)
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('agy_drawer_width'));
      if (saved >= 320 && saved <= 960) return saved;
    } catch {
      // ignore
    }
    return 460;
  });
  const [wideMode, setWideMode] = useState(false);

  function startResize(e: React.MouseEvent) {
    e.preventDefault();
    setWideMode(false);
    const startX = e.clientX;
    const startW = width;
    let latestW = startW;

    function onMove(ev: MouseEvent) {
      latestW = Math.max(320, Math.min(960, startW + (startX - ev.clientX)));
      setWidth(latestW);
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try {
        localStorage.setItem('agy_drawer_width', String(latestW));
      } catch {
        // ignore
      }
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // Settings state
  const [settingsSnap, setSettingsSnap] = useState<CliSettingsSnapshot | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);

  // Protocol Inspector state
  const [logFilter, setLogFilter] = useState('');
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      const snap = await api.getSettings();
      setSettingsSnap(snap);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setSettingsLoading(false);
    }
  }, [onToast]);

  const handleSettingsUpdated = useCallback((nextSettings: Record<string, unknown>) => {
    setSettingsSnap((prev) => (prev ? { ...prev, settings: nextSettings } : prev));
  }, []);

  useEffect(() => {
    if (tab === 'settings') {
      void loadSettings();
    }
  }, [tab, loadSettings]);

  const filteredLogs = useMemo(() => {
    const q = logFilter.trim().toLowerCase();
    const list = [...protocolLogs].reverse();
    if (!q) return list;
    return list.filter(
      (l) =>
        l.summary.toLowerCase().includes(q) ||
        l.direction.toLowerCase().includes(q) ||
        JSON.stringify(l.payload).toLowerCase().includes(q),
    );
  }, [protocolLogs, logFilter]);

  const titleMap: Record<DrawerTab, { label: string; icon: React.ReactNode }> = {
    files: { label: 'Explorer & Editor', icon: <FolderOpen className="w-4 h-4 text-indigo-400" /> },
    search: { label: 'Global Search', icon: <Search className="w-4 h-4 text-indigo-400" /> },
    git: { label: 'Git Source Control', icon: <FolderGit2 className="w-4 h-4 text-indigo-400" /> },
    settings: { label: 'Settings, Permissions & MCP', icon: <Settings className="w-4 h-4 text-indigo-400" /> },
    protocol: { label: 'ACP Protocol Inspector', icon: <Activity className="w-4 h-4 text-indigo-400" /> },
  };

  const drawerWidthStyle = wideMode
    ? 'min(760px, max(420px, calc(100vw - 680px)))'
    : `min(${width}px, max(300px, calc(100vw - 680px)))`;

  return (
    <aside
      style={{ width: drawerWidthStyle }}
      className="relative shrink-0 min-w-[300px] border-l border-zinc-800/90 bg-zinc-950 flex flex-col h-full transition-[width] duration-150"
    >
      {/* Left-edge drag handle for resizing */}
      <div
        onMouseDown={startResize}
        title="拖拽调整抽屉宽度"
        className="absolute left-0 top-0 bottom-0 w-1.5 -translate-x-1/2 cursor-col-resize hover:bg-indigo-500/40 active:bg-indigo-500/60 transition-colors z-20"
      />

      <div className="h-13 px-3.5 border-b border-zinc-800/90 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {titleMap[tab].icon}
          <span className="text-xs font-semibold text-zinc-100 truncate">
            {titleMap[tab].label}
          </span>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setWideMode((v) => !v)}
            title={wideMode ? '恢复默认宽度' : '宽屏编辑/Diff 模式'}
            className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            {wideMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            title="关闭抽屉"
            className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* FILES & CODE EDITOR TAB */}
      {tab === 'files' && (
        <FilesPanel
          cwd={cwd}
          fileRequest={fileRequest}
          refreshNonce={refreshNonce}
          resolvedTheme={resolvedTheme}
          editorFontSize={uiPrefs.editorFontSize}
          onAttachFile={onAttachFile}
          onInsertSnippetToChat={onInsertSnippetToChat}
          onToast={onToast}
        />
      )}

      {/* GLOBAL CONTENT SEARCH TAB */}
      {tab === 'search' && (
        <SearchPanel
          cwd={cwd}
          onOpenFileAtLine={(relPath, line) => onOpenFileAtLine(relPath, line)}
          onToast={onToast}
        />
      )}

      {/* GIT SOURCE CONTROL TAB */}
      {tab === 'git' && (
        <GitPanel
          cwd={cwd}
          sessionId={sessionId}
          refreshNonce={refreshNonce}
          onWorkspaceMutated={onWorkspaceMutated}
          onOpenFile={(relPath) => onOpenFileAtLine(relPath, null)}
          onOpenWorktreeSession={onOpenWorktreeSession}
          onToast={onToast}
        />
      )}

      {/* SETTINGS / PERMISSIONS / MCP TAB */}
      {tab === 'settings' && (
        <SettingsManager
          status={status}
          settingsSnap={settingsSnap}
          settingsLoading={settingsLoading}
          uiPrefs={uiPrefs}
          onUpdateUiPrefs={onUpdateUiPrefs}
          onReloadSettings={loadSettings}
          onSettingsUpdated={handleSettingsUpdated}
          onRestartWithFlags={onRestartWithFlags}
          onToggleAutoApprove={onToggleAutoApprove}
          onSelectProfile={onSelectProfile}
          onReloadProfiles={onReloadProfiles}
          onToast={onToast}
        />
      )}

      {/* ACP PROTOCOL LOG TAB */}
      {tab === 'protocol' && (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="p-2.5 border-b border-zinc-800 flex items-center gap-2">
            <input
              type="text"
              value={logFilter}
              onChange={(e) => setLogFilter(e.target.value)}
              placeholder="过滤 method / sessionUpdate…"
              className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500/60"
            />
            <button
              type="button"
              onClick={onClearLogs}
              title="清空日志"
              className="rounded-lg p-1.5 text-zinc-400 hover:text-rose-300 hover:bg-zinc-800 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1.5 font-mono text-[11px]">
            {filteredLogs.map((log) => {
              const open = Boolean(expandedLogs[log.id]);
              const badgeCls =
                log.direction === 'out'
                  ? 'bg-indigo-500/20 text-indigo-300'
                  : log.direction === 'in'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : log.direction === 'stderr'
                      ? 'bg-rose-500/20 text-rose-300'
                      : 'bg-zinc-700 text-zinc-300';
              return (
                <div key={log.id} className="rounded-lg border border-zinc-800/80 bg-zinc-900/50">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedLogs((prev) => ({ ...prev, [log.id]: !prev[log.id] }))
                    }
                    className="w-full flex items-center gap-2 px-2 py-1.5 text-left hover:bg-zinc-800/40 cursor-pointer"
                  >
                    {open ? (
                      <ChevronDown className="w-3 h-3 text-zinc-500 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3 h-3 text-zinc-500 shrink-0" />
                    )}
                    <span className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${badgeCls}`}>
                      {log.direction}
                    </span>
                    <span className="text-zinc-200 truncate flex-1">{log.summary}</span>
                    <span className="text-[10px] text-zinc-500 shrink-0">
                      {log.timestamp.slice(11, 19)}
                    </span>
                  </button>
                  {open && (
                    <pre className="border-t border-zinc-800 p-2 text-[10px] text-zinc-400 overflow-x-auto max-h-60 whitespace-pre-wrap break-all">
                      {typeof log.payload === 'string'
                        ? log.payload
                        : JSON.stringify(log.payload, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </aside>
  );
}
