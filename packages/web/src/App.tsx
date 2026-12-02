import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Columns2,
  FolderOpen,
  FolderPlus,
  GitFork,
  Loader2,
  Orbit,
  Plus,
  X,
} from 'lucide-react';
import type { AttachmentItem, SessionSummary } from '@agy-client/shared';
import * as api from './lib/api';
import { isMacDesktopApp, postDesktopMessage } from './lib/desktop';
import { downloadMarkdownFile, exportSessionToMarkdown } from './lib/export';
import { useAgyClient } from './hooks/useAgyClient';
import { useUiPreferences } from './hooks/useUiPreferences';
import { AuthModal } from './components/AuthModal';
import { ChatTimeline } from './components/ChatTimeline';
import { CommandPalette, type PaletteCommand } from './components/CommandPalette';
import { ElicitationBar } from './components/ElicitationBar';
import { NewSessionModal } from './components/NewSessionModal';
import { PermissionBar } from './components/PermissionBar';
import { PromptComposer } from './components/PromptComposer';
import { RightDrawer } from './components/RightDrawer';
import { Sidebar } from './components/Sidebar';
import { TerminalPanel } from './components/TerminalPanel';
import { TopBar, type DrawerTab } from './components/TopBar';

function basenameOf(p: string): string {
  let clean = p;
  try {
    clean = decodeURIComponent(p);
  } catch {
    // keep raw
  }
  clean = clean.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) || '/' : clean || '.';
}

export function App() {
  const [notificationsEnabled, setNotificationsEnabled] = useState(() => {
    try {
      return localStorage.getItem('agy_notifications') === '1';
    } catch {
      return false;
    }
  });
  const client = useAgyClient(notificationsEnabled);
  const { prefs: uiPrefs, resolvedTheme, updatePrefs: updateUiPrefs } = useUiPreferences();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitSessionId, setSplitSessionId] = useState<string | null>(null);
  const [splitOpening, setSplitOpening] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [workspaceRefreshNonce, setWorkspaceRefreshNonce] = useState(0);
  const prevRunningMapRef = useRef<Record<string, boolean>>({});
  const [drawerTab, setDrawerTab] = useState<DrawerTab | null>(null);
  const [fileRequest, setFileRequest] = useState<{
    path: string;
    line?: number | null;
    nonce: number;
  } | null>(null);
  const [paletteMode, setPaletteMode] = useState<'files' | 'commands' | null>(null);
  const [showNewModal, setShowNewModal] = useState(false);
  const [newModalUseWorktree, setNewModalUseWorktree] = useState(false);
  const [newModalOpenInSplit, setNewModalOpenInSplit] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [attachmentsBySession, setAttachmentsBySession] = useState<Record<string, AttachmentItem[]>>({});
  const [draftsBySession, setDraftsBySession] = useState<Record<string, string>>({});
  const [busyAction, setBusyAction] = useState(false);
  const handledOpenDirRef = useRef(false);

  const authRequired = Boolean(client.status?.authRequired && !client.status?.authenticated);
  const activeSessionId = client.activeSession?.sessionId || '';
  const splitSession =
    splitOpen && splitSessionId && splitSessionId !== activeSessionId
      ? client.activeSessions[splitSessionId] || null
      : null;
  const activeAttachments = activeSessionId ? attachmentsBySession[activeSessionId] || [] : [];
  const activeDraft = activeSessionId ? draftsBySession[activeSessionId] || '' : '';

  useEffect(() => {
    setFileRequest(null);
    setChatSearchOpen(false);
  }, [activeSessionId]);

  // Sync window title to native macOS desktop shell when running inside Orbit.app
  useEffect(() => {
    const title = client.activeSession?.title || 'Orbit';
    const cwd = client.activeSession?.cwd || '';
    const display = cwd ? `${title} — ${basenameOf(cwd)}` : 'Orbit';
    document.title = display;
    postDesktopMessage({ type: 'title', title: display, cwd });
  }, [client.activeSession?.title, client.activeSession?.cwd]);

  // Listen to native macOS menu/drag-and-drop custom events
  useEffect(() => {
    function onDesktopOpenDir(ev: Event) {
      const dir = (ev as CustomEvent<{ path?: string }>).detail?.path;
      if (!dir) return;
      const normalizedTarget = dir.replace(/\/+$/, '');
      const existingLoaded = Object.values(client.activeSessions).find(
        (s) => s.cwd.replace(/\/+$/, '') === normalizedTarget,
      );
      if (existingLoaded) {
        client.selectSession(existingLoaded.sessionId);
      } else {
        void client.createSession(dir).catch((err) => {
          client.pushToast('error', err instanceof Error ? err.message : String(err));
        });
      }
    }
    function onDesktopNewSession() {
      void client
        .createSession(client.activeSession?.cwd || client.status?.defaultCwd)
        .catch((err) => {
          client.pushToast('error', err instanceof Error ? err.message : String(err));
        });
    }
    window.addEventListener('agy-desktop-open-dir', onDesktopOpenDir);
    window.addEventListener('agy-desktop-new-session', onDesktopNewSession);
    return () => {
      window.removeEventListener('agy-desktop-open-dir', onDesktopOpenDir);
      window.removeEventListener('agy-desktop-new-session', onDesktopNewSession);
    };
  }, [client]);

  // Auto-refresh Git panel & open Files editor whenever ANY active Agent turn finishes mutating files
  useEffect(() => {
    let anyFinished = false;
    const nextMap: Record<string, boolean> = {};
    for (const s of Object.values(client.activeSessions)) {
      const running = Boolean(s.isRunning);
      if (prevRunningMapRef.current[s.sessionId] && !running) {
        anyFinished = true;
      }
      nextMap[s.sessionId] = running;
    }
    prevRunningMapRef.current = nextMap;
    if (anyFinished) {
      setWorkspaceRefreshNonce((n) => n + 1);
    }
  }, [client.activeSessions]);

  // Global IDE keyboard shortcuts:
  // Ctrl+` (Terminal), Cmd/Ctrl+P (Quick Open), Cmd/Ctrl+Shift+P (Commands),
  // Cmd/Ctrl+Shift+F (Global Search), Cmd/Ctrl+F (In-Conversation Search)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey && e.key === '`') {
        e.preventDefault();
        setTerminalOpen((v) => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setPaletteMode(e.shiftKey ? 'commands' : 'files');
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setDrawerTab('search');
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        const target = e.target as HTMLElement | null;
        if (target?.closest('.cm-editor')) return;
        e.preventDefault();
        setChatSearchOpen((v) => !v);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Auto-open directory passed via `?openDir=/abs/path` (used by `agy-web <dir>`)
  // Reuses an already-loaded active session for that directory to avoid spamming blank sessions.
  useEffect(() => {
    if (handledOpenDirRef.current) return;
    if (client.bootstrapping || !client.status?.connected || authRequired) return;

    const params = new URLSearchParams(window.location.search);
    const openDir = params.get('openDir');
    if (!openDir) return;

    handledOpenDirRef.current = true;
    params.delete('openDir');
    const cleanQuery = params.toString();
    const nextUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', nextUrl);

    const normalizedTarget = openDir.replace(/\/+$/, '');
    const existingLoaded = Object.values(client.activeSessions).find(
      (s) => s.cwd.replace(/\/+$/, '') === normalizedTarget,
    );
    if (existingLoaded) {
      client.selectSession(existingLoaded.sessionId);
      return;
    }

    void client.createSession(openDir).catch((err) => {
      client.pushToast('error', err instanceof Error ? err.message : String(err));
    });
  }, [client, authRequired]);

  const handleOpenViaFinder = useCallback(async () => {
    setBusyAction(true);
    try {
      const picked = await api.pickNativeFolder(client.activeSession?.cwd || client.status?.defaultCwd);
      if (!picked.cancelled && picked.path) {
        await client.createSession(picked.path);
      }
    } catch (err) {
      client.pushToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  }, [client]);

  const handleToggleDrawer = useCallback((tab: DrawerTab) => {
    setDrawerTab((prev) => (prev === tab ? null : tab));
  }, []);

  const handleOpenFileInDrawer = useCallback((filePath: string, line?: number | null) => {
    setFileRequest({ path: filePath, line: line ?? null, nonce: Date.now() + Math.random() });
    setDrawerTab('files');
  }, []);

  const handleQuickNewSession = useCallback(async () => {
    setBusyAction(true);
    try {
      await client.createSession(client.activeSession?.cwd || client.status?.defaultCwd);
    } catch (err) {
      client.pushToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  }, [client]);

  const handleSelectSession = useCallback(
    async (summary: SessionSummary) => {
      try {
        if (splitOpen && summary.sessionId === splitSessionId && activeSessionId) {
          // Clicking the session currently in the right pane swaps it cleanly with the left pane
          client.selectSession(summary.sessionId);
          setSplitSessionId(activeSessionId);
          return;
        }
        if (summary.isLoaded) {
          client.selectSession(summary.sessionId);
        } else {
          await client.openSession(summary.sessionId, 'load', summary.cwd);
        }
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [client, splitOpen, splitSessionId, activeSessionId],
  );

  const handleOpenSessionInSplit = useCallback(
    async (summary: SessionSummary) => {
      if (!client.activeSession) {
        await handleSelectSession(summary);
        return;
      }
      if (summary.sessionId === activeSessionId) {
        setSplitOpen(true);
        client.pushToast('info', '该会话已在左侧主面板中显示，请选择另一个会话对比');
        return;
      }
      setSplitOpen(true);
      if (client.activeSessions[summary.sessionId]) {
        setSplitSessionId(summary.sessionId);
        return;
      }
      setSplitOpening(true);
      try {
        const loaded = await client.openSession(summary.sessionId, 'load', summary.cwd, {
          select: false,
        });
        setSplitSessionId(loaded.sessionId);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      } finally {
        setSplitOpening(false);
      }
    },
    [client, activeSessionId, handleSelectSession],
  );

  const handleToggleSplit = useCallback(() => {
    setSplitOpen((prev) => {
      const next = !prev;
      if (next) {
        const currentValid =
          splitSessionId &&
          splitSessionId !== activeSessionId &&
          Boolean(client.activeSessions[splitSessionId]);
        if (!currentValid) {
          const otherLoaded = Object.values(client.activeSessions).find(
            (s) => s.sessionId !== activeSessionId,
          );
          setSplitSessionId(otherLoaded ? otherLoaded.sessionId : null);
        }
      }
      return next;
    });
  }, [splitSessionId, activeSessionId, client.activeSessions]);

  const handleSwapSplitToPrimary = useCallback(() => {
    if (!splitSession || !activeSessionId) return;
    const oldPrimary = activeSessionId;
    client.selectSession(splitSession.sessionId);
    setSplitSessionId(oldPrimary);
  }, [splitSession, activeSessionId, client]);

  const handleCreateSplitSession = useCallback(
    async (dirPath: string) => {
      if (!client.activeSession) {
        await client.createSession(dirPath);
        return;
      }
      setSplitOpen(true);
      setSplitOpening(true);
      try {
        const created = await client.createSession(dirPath, undefined, { select: false });
        setSplitSessionId(created.sessionId);
        client.pushToast('success', `已在右侧分屏新建会话: ${basenameOf(dirPath)}`);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      } finally {
        setSplitOpening(false);
      }
    },
    [client],
  );

  const handleOpenWorktreeSession = useCallback(
    async (worktreePath: string, openInSplit = false) => {
      const normalized = worktreePath.replace(/\/+$/, '');
      const existing = Object.values(client.activeSessions).find(
        (s) =>
          s.cwd.replace(/\/+$/, '') === normalized &&
          (!openInSplit || s.sessionId !== activeSessionId),
      );

      if (openInSplit && client.activeSession) {
        setSplitOpen(true);
        if (existing) {
          setSplitSessionId(existing.sessionId);
          return;
        }
        setSplitOpening(true);
        try {
          const created = await client.createSession(worktreePath, undefined, { select: false });
          setSplitSessionId(created.sessionId);
          client.pushToast('success', `已在右侧分屏打开工作区会话: ${basenameOf(worktreePath)}`);
        } catch (err) {
          client.pushToast('error', err instanceof Error ? err.message : String(err));
        } finally {
          setSplitOpening(false);
        }
        return;
      }

      if (existing) {
        client.selectSession(existing.sessionId);
        return;
      }
      setBusyAction(true);
      try {
        await client.createSession(worktreePath);
        client.pushToast('success', `已启动 Worktree 会话: ${basenameOf(worktreePath)}`);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(false);
      }
    },
    [client, activeSessionId],
  );

  const handleSendPromptFor = useCallback(
    async (targetSessionId: string, text: string, atts: AttachmentItem[]) => {
      if (!targetSessionId) return;
      try {
        await api.sendPrompt(targetSessionId, text, atts);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [client],
  );

  const handleQuickPromptFor = useCallback(
    (targetSessionId: string, prompt: string) => {
      if (!targetSessionId) return;
      void handleSendPromptFor(targetSessionId, prompt, []);
    },
    [handleSendPromptFor],
  );

  const handleCancelFor = useCallback(
    async (targetSessionId: string) => {
      if (!targetSessionId) return;
      try {
        await api.cancelTurn(targetSessionId);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const handleChangeConfig = useCallback(
    async (configId: string, value: string | boolean) => {
      if (!client.activeSession) return;
      try {
        await api.setConfigOption(client.activeSession.sessionId, configId, value);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const handleChangeConfigFor = useCallback(
    async (targetSessionId: string, configId: string, value: string | boolean) => {
      if (!targetSessionId) return;
      try {
        await api.setConfigOption(targetSessionId, configId, value);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const handleChangeMode = useCallback(
    async (modeId: string) => {
      if (!client.activeSession) return;
      try {
        await api.setMode(client.activeSession.sessionId, modeId);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const handleResolvePermission = useCallback(
    async (requestId: string, optionId: string | null) => {
      try {
        await api.resolvePermission(requestId, optionId);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const handleResolveElicitation = useCallback(
    async (
      requestId: string,
      action: 'accept' | 'decline' | 'cancel',
      content?: Record<string, unknown>,
    ) => {
      try {
        await api.resolveElicitation(requestId, action, content);
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const handleToggleNotifications = useCallback(async () => {
    if (notificationsEnabled) {
      setNotificationsEnabled(false);
      try {
        localStorage.setItem('agy_notifications', '0');
      } catch {
        // ignore
      }
      client.pushToast('info', '已关闭后台桌面通知');
      return;
    }
    if (isMacDesktopApp()) {
      setNotificationsEnabled(true);
      try {
        localStorage.setItem('agy_notifications', '1');
      } catch {
        // ignore
      }
      client.pushToast('success', '已开启 macOS 原生后台桌面通知');
      return;
    }
    if (typeof Notification === 'undefined') {
      client.pushToast('error', '当前浏览器不支持桌面通知');
      return;
    }
    let perm = Notification.permission;
    if (perm === 'default') {
      perm = await Notification.requestPermission();
    }
    if (perm !== 'granted') {
      client.pushToast('error', '请在浏览器设置中允许本页面发送通知');
      return;
    }
    setNotificationsEnabled(true);
    try {
      localStorage.setItem('agy_notifications', '1');
    } catch {
      // ignore
    }
    client.pushToast('success', '已开启后台任务桌面通知');
  }, [notificationsEnabled, client]);

  const handleExportMarkdown = useCallback(() => {
    if (!client.activeSession) return;
    const md = exportSessionToMarkdown(client.activeSession);
    const safeTitle = (client.activeSession.title || client.activeSession.sessionId.slice(0, 8))
      .replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
      .slice(0, 48);
    downloadMarkdownFile(`orbit_${safeTitle}.md`, md);
    client.pushToast('success', '已导出 Markdown 会话记录');
  }, [client]);

  const handleToggleAutoApprove = useCallback(
    async (enabled: boolean) => {
      try {
        await api.setAutoApprove(enabled);
        client.pushToast(
          'success',
          enabled ? '已开启自动批准模式（即时生效，所有工具权限自动放行）' : '已切回手动审批模式',
        );
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const handleAttachFile = useCallback(
    (entry: { path: string; relativePath: string }) => {
      if (!activeSessionId) return;
      setAttachmentsBySession((prev) => {
        const list = prev[activeSessionId] || [];
        if (list.some((a) => a.kind === 'file' && a.path === entry.path)) return prev;
        return {
          ...prev,
          [activeSessionId]: [
            ...list,
            {
              kind: 'file',
              path: entry.path,
              uri: `file://${encodeURI(entry.path)}`,
              name: entry.relativePath,
            },
          ],
        };
      });
    },
    [activeSessionId],
  );

  const currentCwd = client.activeSession?.cwd || client.status?.defaultCwd || '.';

  const handleInsertSnippetToChat = useCallback(
    (snippet: string, file?: { path: string; relativePath: string }) => {
      if (!activeSessionId) {
        client.pushToast('info', '请先打开或新建一个会话后再发送到对话');
        return;
      }
      if (file) {
        handleAttachFile(file);
      }
      setDraftsBySession((prev) => {
        const cur = prev[activeSessionId] || '';
        const sep = cur && !cur.endsWith('\n') ? '\n\n' : '';
        return { ...prev, [activeSessionId]: `${cur}${sep}${snippet}` };
      });
      client.pushToast('success', '已插入到对话框输入框');
    },
    [activeSessionId, client, handleAttachFile],
  );

  const handleOpenInExternal = useCallback(
    async (app: 'vscode' | 'finder') => {
      try {
        await api.openInExternalApp(currentCwd, app);
        client.pushToast('success', app === 'vscode' ? '已在 VS Code 中打开工作区' : '已在 Finder 中显示目录');
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [currentCwd, client],
  );

  const handleCycleTheme = useCallback(() => {
    const next = uiPrefs.theme === 'dark' ? 'light' : uiPrefs.theme === 'light' ? 'system' : 'dark';
    updateUiPrefs({ theme: next });
    client.pushToast(
      'info',
      `已切换主题：${next === 'light' ? '浅色模式' : next === 'system' ? '跟随系统' : '深色模式'}`,
    );
  }, [uiPrefs.theme, updateUiPrefs, client]);

  const handleRestoreCheckpoint = useCallback(
    async (checkpointId: string) => {
      try {
        const res = await api.restoreCheckpoint(checkpointId);
        setWorkspaceRefreshNonce((n) => n + 1);
        client.pushToast(
          'success',
          `已回滚工作区到「${res.restored.label}」${res.backup ? '（已自动创建回滚前备份）' : ''}`,
        );
      } catch (err) {
        client.pushToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const paletteCommands: PaletteCommand[] = useMemo(
    () => [
      {
        id: 'toggle-split',
        category: 'View',
        label: splitOpen ? '关闭双会话分屏对比视图' : '开启双会话分屏对比视图（并行运行两个 Agent）',
        run: () => handleToggleSplit(),
      },
      {
        id: 'new-worktree',
        category: 'Git',
        label: '在独立 Git Worktree 分支中新建并行会话…',
        run: () => {
          setNewModalUseWorktree(true);
          setShowNewModal(true);
        },
      },
      {
        id: 'chat-search',
        category: 'Search',
        label: '在当前会话内搜索消息与工具输出',
        shortcut: '⌘F',
        run: () => setChatSearchOpen(true),
      },
      {
        id: 'theme-cycle',
        category: 'Theme',
        label: `切换外观主题（当前: ${uiPrefs.theme === 'light' ? '浅色' : uiPrefs.theme === 'system' ? '跟随系统' : '深色'}）`,
        run: () => handleCycleTheme(),
      },
      {
        id: 'checkpoint-create',
        category: 'Git',
        label: '立即创建当前工作区代码检查点快照',
        run: () =>
          void api
            .createManualCheckpoint(currentCwd, activeSessionId || 'manual', '命令面板手动检查点')
            .then(() => client.pushToast('success', '已创建代码检查点快照'))
            .catch((err) => client.pushToast('error', err instanceof Error ? err.message : String(err))),
      },
      {
        id: 'files',
        category: 'View',
        label: '打开文件资源管理器与代码编辑器',
        run: () => setDrawerTab('files'),
      },
      {
        id: 'search',
        category: 'Search',
        label: '全局搜索工作区代码内容',
        shortcut: '⌘⇧F',
        run: () => setDrawerTab('search'),
      },
      {
        id: 'git',
        category: 'Git',
        label: '打开 Git 源代码管理与提交历史',
        run: () => setDrawerTab('git'),
      },
      {
        id: 'terminal',
        category: 'Terminal',
        label: terminalOpen ? '隐藏底部终端面板' : '打开底部交互终端',
        shortcut: 'Ctrl+`',
        run: () => setTerminalOpen((v) => !v),
      },
      {
        id: 'settings',
        category: 'Settings',
        label: '打开设置、权限规则与 MCP 管理器',
        run: () => setDrawerTab('settings'),
      },
      {
        id: 'protocol',
        category: 'Debug',
        label: '打开 ACP 协议检查器 (JSON-RPC 日志)',
        run: () => setDrawerTab('protocol'),
      },
      {
        id: 'vscode',
        category: 'External',
        label: '在 VS Code 中打开当前工作区',
        run: () => void handleOpenInExternal('vscode'),
      },
      {
        id: 'finder',
        category: 'External',
        label: '在 Finder 中显示当前工作区',
        run: () => void handleOpenInExternal('finder'),
      },
      {
        id: 'new-session',
        category: 'Session',
        label: '在当前工作区新建会话',
        run: () => void handleQuickNewSession(),
      },
      {
        id: 'open-folder',
        category: 'Session',
        label: '选择任意工作区目录…',
        run: () => {
          setNewModalUseWorktree(false);
          setShowNewModal(true);
        },
      },
      {
        id: 'auto-approve',
        category: 'Security',
        label: client.status?.dangerouslySkipPermissions
          ? '关闭自动批准模式（切回手动审批）'
          : '开启自动批准模式（自动放行工具权限）',
        run: () => void handleToggleAutoApprove(!client.status?.dangerouslySkipPermissions),
      },
      {
        id: 'export-md',
        category: 'Session',
        label: '导出当前会话为 Markdown (.md)',
        run: () => handleExportMarkdown(),
      },
      {
        id: 'restart-acp',
        category: 'ACP',
        label: '重启 agy acp 后端进程',
        run: () =>
          void api
            .restartAcp({})
            .then(() => client.pushToast('success', 'agy acp 已重启'))
            .catch((err) => client.pushToast('error', err instanceof Error ? err.message : String(err))),
      },
    ],
    [
      splitOpen,
      handleToggleSplit,
      terminalOpen,
      client,
      handleOpenInExternal,
      handleQuickNewSession,
      handleToggleAutoApprove,
      handleExportMarkdown,
      handleCycleTheme,
      uiPrefs.theme,
      currentCwd,
      activeSessionId,
    ],
  );

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-zinc-950 text-zinc-100">
      {sidebarOpen && (
        <Sidebar
          status={client.status}
          wsConnected={client.wsConnected}
          sessions={client.sessions}
          selectedSessionId={client.selectedSessionId}
          splitSessionId={splitOpen ? splitSessionId : null}
          onNewSessionModal={() => {
            setNewModalUseWorktree(false);
            setShowNewModal(true);
          }}
          onQuickNewSession={handleQuickNewSession}
          onSelectSession={handleSelectSession}
          onOpenSessionInSplit={handleOpenSessionInSplit}
          onCloseSession={async (id) => {
            try {
              await client.closeSession(id);
              if (splitSessionId === id) {
                setSplitSessionId(null);
              }
              setAttachmentsBySession((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
              });
              setDraftsBySession((prev) => {
                const next = { ...prev };
                delete next[id];
                return next;
              });
            } catch (err) {
              client.pushToast('error', err instanceof Error ? err.message : String(err));
            }
          }}
          onRefreshSessions={async () => {
            try {
              await api.refreshSessions(currentCwd);
            } catch (err) {
              client.pushToast('error', err instanceof Error ? err.message : String(err));
            }
          }}
          onOpenAuthModal={() => setShowAuthModal(true)}
          onRestartAcp={async () => {
            try {
              await api.restartAcp({});
              client.pushToast('success', 'agy acp 已重启');
            } catch (err) {
              client.pushToast('error', err instanceof Error ? err.message : String(err));
            }
          }}
          onSelectProfile={async (profileId) => {
            try {
              await api.selectProfile(profileId);
              client.pushToast('success', '已切换 cc-switch 配置并重启 ACP');
            } catch (err) {
              client.pushToast('error', err instanceof Error ? err.message : String(err));
            }
          }}
          theme={uiPrefs.theme}
          onCycleTheme={handleCycleTheme}
        />
      )}

      <main className="flex-1 min-w-0 flex flex-col h-full bg-zinc-950">
        <TopBar
          session={client.activeSession}
          autoApprove={Boolean(client.status?.dangerouslySkipPermissions)}
          notificationsEnabled={notificationsEnabled}
          splitOpen={splitOpen}
          terminalOpen={terminalOpen}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleAutoApprove={handleToggleAutoApprove}
          onToggleNotifications={handleToggleNotifications}
          onToggleSplit={handleToggleSplit}
          onToggleTerminal={() => setTerminalOpen((v) => !v)}
          onOpenCommandPalette={() => setPaletteMode('files')}
          onOpenInVsCode={() => void handleOpenInExternal('vscode')}
          onExportMarkdown={handleExportMarkdown}
          drawerTab={drawerTab}
          onSelectDrawerTab={handleToggleDrawer}
          onChangeConfig={handleChangeConfig}
          onChangeMode={handleChangeMode}
        />

        {client.bootstrapping ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-zinc-400">
            <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
            <span className="text-xs">Connecting to Orbit ACP engine…</span>
          </div>
        ) : client.activeSession ? (
          <div
            data-testid={splitOpen ? 'split-workbench' : 'single-workbench'}
            className="flex-1 min-h-0 flex divide-x divide-zinc-800/90"
          >
            {/* Primary (Left) Session Pane */}
            <div
              data-testid="primary-session-pane"
              className="flex-1 min-w-0 flex flex-col min-h-0"
            >
              {splitOpen && (
                <div className="h-8 px-3 border-b border-zinc-800/80 bg-zinc-900/50 flex items-center justify-between gap-2 text-[11px] shrink-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="w-2 h-2 rounded-full bg-indigo-400 shrink-0" />
                    <span className="font-medium text-zinc-200 truncate">
                      {client.activeSession.title || 'Primary Session'}
                    </span>
                    <span className="font-mono text-[10px] text-zinc-500 truncate">
                      {basenameOf(client.activeSession.cwd)}
                    </span>
                  </div>
                  <span className="rounded bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 text-[10px] text-indigo-300 shrink-0">
                    主会话
                  </span>
                </div>
              )}
              <ChatTimeline
                session={client.activeSession}
                searchOpen={chatSearchOpen}
                onCloseSearch={() => setChatSearchOpen(false)}
                onQuickPrompt={(p) => handleQuickPromptFor(activeSessionId, p)}
                onOpenFile={handleOpenFileInDrawer}
                onRestoreCheckpoint={handleRestoreCheckpoint}
              />
              <PermissionBar
                requests={client.activeSession.pendingPermissions}
                onResolve={handleResolvePermission}
              />
              <ElicitationBar
                requests={client.activeSession.pendingElicitations || []}
                onResolve={handleResolveElicitation}
              />
              <PromptComposer
                session={client.activeSession}
                text={activeDraft}
                onChangeText={(next) =>
                  setDraftsBySession((prev) => ({ ...prev, [activeSessionId]: next }))
                }
                attachments={activeAttachments}
                onChangeAttachments={(next) =>
                  setAttachmentsBySession((prev) => ({ ...prev, [activeSessionId]: next }))
                }
                onSend={(text, atts) => handleSendPromptFor(activeSessionId, text, atts)}
                onCancel={() => handleCancelFor(activeSessionId)}
                onError={(msg) => client.pushToast('error', msg)}
              />
            </div>

            {/* Secondary (Right) Split Session Pane */}
            {splitOpen && (
              <div
                data-testid="split-session-pane"
                className="flex-1 min-w-0 flex flex-col min-h-0 bg-zinc-950/60"
              >
                <div className="h-8 px-2.5 border-b border-zinc-800/80 bg-zinc-900/50 flex items-center justify-between gap-1.5 text-[11px] shrink-0">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <span className="w-2 h-2 rounded-full bg-sky-400 shrink-0" />
                    <select
                      aria-label="选择右侧分屏会话"
                      value={splitSession?.sessionId || ''}
                      onChange={(e) => {
                        const targetId = e.target.value;
                        if (!targetId) {
                          setSplitSessionId(null);
                          return;
                        }
                        const found = client.sessions.find((s) => s.sessionId === targetId);
                        if (found) {
                          void handleOpenSessionInSplit(found);
                        } else if (client.activeSessions[targetId]) {
                          setSplitSessionId(targetId);
                        }
                      }}
                      className="min-w-0 flex-1 max-w-56 rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[11px] text-zinc-200 focus:outline-none focus:border-sky-500 cursor-pointer truncate"
                    >
                      <option value="">选择分屏会话…</option>
                      {client.sessions
                        .filter((s) => s.sessionId !== activeSessionId)
                        .map((s) => (
                          <option key={s.sessionId} value={s.sessionId} className="bg-zinc-900">
                            {s.isLoaded ? '● ' : ''}
                            {s.title || `Session ${s.sessionId.slice(0, 8)}`} ({basenameOf(s.cwd)})
                          </option>
                        ))}
                    </select>
                    {splitSession &&
                      (() => {
                        const modelOpt = splitSession.configOptions.find(
                          (o) =>
                            (o.category === 'model' || o.id === 'model') &&
                            o.type === 'select' &&
                            o.options &&
                            o.options.length > 0,
                        );
                        if (!modelOpt) return null;
                        return (
                          <select
                            title="切换右侧会话模型"
                            value={String(modelOpt.currentValue)}
                            onChange={(e) =>
                              void handleChangeConfigFor(
                                splitSession.sessionId,
                                modelOpt.id,
                                e.target.value,
                              )
                            }
                            className="hidden xl:block max-w-36 rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 text-[10px] text-zinc-400 focus:outline-none focus:border-sky-500 cursor-pointer truncate"
                          >
                            {modelOpt.options!.map((o) => (
                              <option key={o.value} value={o.value} className="bg-zinc-900">
                                {o.name}
                              </option>
                            ))}
                          </select>
                        );
                      })()}
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {splitSession && (
                      <button
                        type="button"
                        onClick={handleSwapSplitToPrimary}
                        title="与左侧主会话互换位置"
                        className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                      >
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={splitOpening}
                      onClick={() => void handleCreateSplitSession(currentCwd)}
                      title="在当前工作区新建右侧并行会话"
                      className="rounded p-1 text-zinc-400 hover:text-sky-300 hover:bg-zinc-800 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSplitOpen(false)}
                      title="关闭右侧分屏"
                      className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {splitOpening ? (
                  <div className="flex-1 flex flex-col items-center justify-center gap-2 text-xs text-zinc-400">
                    <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
                    <span>正在打开右侧分屏会话…</span>
                  </div>
                ) : splitSession ? (
                  <>
                    <ChatTimeline
                      session={splitSession}
                      onQuickPrompt={(p) => handleQuickPromptFor(splitSession.sessionId, p)}
                      onOpenFile={handleOpenFileInDrawer}
                      onRestoreCheckpoint={handleRestoreCheckpoint}
                    />
                    <PermissionBar
                      requests={splitSession.pendingPermissions}
                      onResolve={handleResolvePermission}
                    />
                    <ElicitationBar
                      requests={splitSession.pendingElicitations || []}
                      onResolve={handleResolveElicitation}
                    />
                    <PromptComposer
                      session={splitSession}
                      text={draftsBySession[splitSession.sessionId] || ''}
                      onChangeText={(next) =>
                        setDraftsBySession((prev) => ({
                          ...prev,
                          [splitSession.sessionId]: next,
                        }))
                      }
                      attachments={attachmentsBySession[splitSession.sessionId] || []}
                      onChangeAttachments={(next) =>
                        setAttachmentsBySession((prev) => ({
                          ...prev,
                          [splitSession.sessionId]: next,
                        }))
                      }
                      onSend={(text, atts) =>
                        handleSendPromptFor(splitSession.sessionId, text, atts)
                      }
                      onCancel={() => handleCancelFor(splitSession.sessionId)}
                      onError={(msg) => client.pushToast('error', msg)}
                    />
                  </>
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-4">
                    <div className="w-11 h-11 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
                      <Columns2 className="w-5 h-5 text-sky-400" />
                    </div>
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-semibold text-zinc-100">双会话并行分屏</div>
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        同时运行并对比两个独立 Agent 会话。建议搭配{' '}
                        <span className="text-indigo-300 font-medium">Git Worktree</span>{' '}
                        隔离分支，避免两个 Agent 互相覆盖同一目录文件。
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCreateSplitSession(currentCwd)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 px-3.5 py-2 text-xs font-medium text-white transition-colors cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>在当前目录新建并行会话</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setNewModalUseWorktree(true);
                          setNewModalOpenInSplit(true);
                          setShowNewModal(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-600/15 hover:bg-indigo-600/25 px-3.5 py-2 text-xs font-medium text-indigo-200 transition-colors cursor-pointer"
                      >
                        <GitFork className="w-3.5 h-3.5" />
                        <span>新建隔离 Worktree 会话…</span>
                      </button>
                    </div>
                    {client.sessions.filter((s) => s.sessionId !== activeSessionId).length > 0 && (
                      <div className="w-full max-w-sm pt-2 border-t border-zinc-800/80 space-y-1.5 text-left">
                        <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                          或选择已有会话打开
                        </div>
                        <div className="space-y-1 max-h-40 overflow-y-auto">
                          {client.sessions
                            .filter((s) => s.sessionId !== activeSessionId)
                            .slice(0, 6)
                            .map((s) => (
                              <button
                                key={s.sessionId}
                                type="button"
                                onClick={() => void handleOpenSessionInSplit(s)}
                                className="w-full flex items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/50 hover:bg-zinc-800/70 px-2.5 py-1.5 text-left text-xs text-zinc-200 cursor-pointer"
                              >
                                <span className="truncate">
                                  {s.title || `Session ${s.sessionId.slice(0, 8)}`}
                                </span>
                                <span className="font-mono text-[10px] text-zinc-500 shrink-0">
                                  {basenameOf(s.cwd)}
                                </span>
                              </button>
                            ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
            <div className="w-14 h-14 rounded-2xl bg-indigo-600/15 border border-indigo-500/30 flex items-center justify-center mb-4">
              <Orbit className="w-7 h-7 text-indigo-400" />
            </div>
            <h1 className="text-xl font-semibold text-zinc-100">Orbit</h1>
            <p className="text-xs text-zinc-400 mt-2 max-w-md leading-relaxed">
              基于官方 <code className="text-indigo-300">agy acp</code>（Agent Client Protocol）的本地多
              Agent 开发工作台。完整支持流式思考、Git Worktree 并行隔离、双会话分屏、代码编辑器、终端与交互式权限审批。
            </p>
            {client.status?.lastError && (
              <div className="mt-4 max-w-lg rounded-xl border border-rose-500/35 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-200 flex items-start gap-2 text-left">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{client.status.lastError}</span>
              </div>
            )}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={busyAction || !client.status?.connected || authRequired}
                onClick={() => void handleQuickNewSession()}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-4 py-2.5 text-xs font-medium text-white shadow-lg shadow-indigo-950/40 transition-colors cursor-pointer"
              >
                {busyAction ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Plus className="w-4 h-4" />
                )}
                <span>新建默认工作区会话</span>
              </button>
              <button
                type="button"
                disabled={busyAction || !client.status?.connected || authRequired}
                onClick={() => void handleOpenViaFinder()}
                className="inline-flex items-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-600/15 hover:bg-indigo-600/25 disabled:opacity-40 px-4 py-2.5 text-xs font-medium text-indigo-200 transition-colors cursor-pointer"
              >
                <FolderOpen className="w-4 h-4 text-indigo-400" />
                <span>Finder 打开任意目录…</span>
              </button>
              <button
                type="button"
                disabled={!client.status?.connected || authRequired}
                onClick={() => setShowNewModal(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-40 px-4 py-2.5 text-xs font-medium text-zinc-200 transition-colors cursor-pointer"
              >
                <FolderPlus className="w-4 h-4 text-indigo-400" />
                <span>浏览 / 常用目录…</span>
              </button>
            </div>
          </div>
        )}

        <TerminalPanel
          cwd={currentCwd}
          open={terminalOpen}
          resolvedTheme={resolvedTheme}
          fontSize={uiPrefs.terminalFontSize}
          onClose={() => setTerminalOpen(false)}
          onSendToChat={(snippet) => handleInsertSnippetToChat(snippet)}
          onOpenFileAtLine={(path, line) => handleOpenFileInDrawer(path, line)}
        />
      </main>

      {drawerTab && (
        <RightDrawer
          tab={drawerTab}
          cwd={currentCwd}
          sessionId={activeSessionId || undefined}
          status={client.status}
          protocolLogs={client.protocolLogs}
          fileRequest={fileRequest}
          refreshNonce={workspaceRefreshNonce}
          onWorkspaceMutated={() => setWorkspaceRefreshNonce((n) => n + 1)}
          resolvedTheme={resolvedTheme}
          uiPrefs={uiPrefs}
          onUpdateUiPrefs={updateUiPrefs}
          onClose={() => setDrawerTab(null)}
          onOpenFileAtLine={handleOpenFileInDrawer}
          onOpenWorktreeSession={handleOpenWorktreeSession}
          onAttachFile={handleAttachFile}
          onInsertSnippetToChat={handleInsertSnippetToChat}
          onClearLogs={client.clearLogs}
          onRestartWithFlags={async (opts) => {
            try {
              await api.restartAcp(opts);
              client.pushToast('success', 'ACP 服务已使用新参数重启');
            } catch (err) {
              client.pushToast('error', err instanceof Error ? err.message : String(err));
            }
          }}
          onToggleAutoApprove={handleToggleAutoApprove}
          onSelectProfile={async (profileId) => {
            try {
              await api.selectProfile(profileId);
              client.pushToast('success', '已切换 cc-switch 配置并重启 ACP');
            } catch (err) {
              client.pushToast('error', err instanceof Error ? err.message : String(err));
            }
          }}
          onReloadProfiles={async () => {
            try {
              await api.getProfiles();
              client.pushToast('info', '已同步 cc-switch 配置列表');
            } catch (err) {
              client.pushToast('error', err instanceof Error ? err.message : String(err));
            }
          }}
          onToast={client.pushToast}
        />
      )}

      {(showAuthModal || authRequired) && client.status && (
        <AuthModal
          methods={client.status.authMethods}
          required={authRequired}
          onAuthenticate={async (methodId, apiKey) => {
            await api.authenticate(methodId, apiKey);
            client.pushToast('success', '认证成功');
          }}
          onClose={() => setShowAuthModal(false)}
        />
      )}

      {showNewModal && (
        <NewSessionModal
          defaultCwd={currentCwd}
          initialUseWorktree={newModalUseWorktree}
          initialOpenInSplit={newModalOpenInSplit}
          canOpenInSplit={Boolean(client.activeSession)}
          onCreate={async (cwd, additionalDirs, opts) => {
            if (opts?.inSplit && client.activeSession) {
              setSplitOpen(true);
              setSplitOpening(true);
              try {
                const created = await client.createSession(cwd, additionalDirs, { select: false });
                setSplitSessionId(created.sessionId);
              } finally {
                setSplitOpening(false);
              }
            } else {
              await client.createSession(cwd, additionalDirs);
            }
          }}
          onClose={() => {
            setShowNewModal(false);
            setNewModalUseWorktree(false);
            setNewModalOpenInSplit(false);
          }}
        />
      )}

      {paletteMode && (
        <CommandPalette
          cwd={currentCwd}
          initialMode={paletteMode}
          commands={paletteCommands}
          onOpenFile={(relPath) => handleOpenFileInDrawer(relPath, null)}
          onClose={() => setPaletteMode(null)}
        />
      )}

      {/* Floating Toasts */}
      {client.toasts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm">
          {client.toasts.map((t) => (
            <div
              key={t.id}
              className={`flex items-start justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md ${
                t.level === 'error'
                  ? 'border-rose-500/40 bg-rose-950/90 text-rose-100'
                  : t.level === 'success'
                    ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-100'
                    : 'border-zinc-700 bg-zinc-900/95 text-zinc-100'
              }`}
            >
              <span className="break-words">{t.text}</span>
              <button
                type="button"
                onClick={() => client.dismissToast(t.id)}
                className="text-current opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
export default App;
