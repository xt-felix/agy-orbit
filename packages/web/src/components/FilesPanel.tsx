import { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  MessageSquarePlus,
  Paperclip,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { FileEntry } from '@agy-client/shared';
import * as api from '../lib/api';
import { CodeEditor, type CodeSelectionInfo } from './CodeEditor';

interface OpenFileTab {
  path: string;
  relativePath: string;
  content: string;
  savedContent: string;
  diskContent?: string | null;
  truncated: boolean;
  readOnly: boolean;
  targetLine?: number | null;
}

function normalizeFileRelPath(cwd: string, rawPath: string): string {
  let clean = rawPath.trim();
  if (clean.startsWith('file://')) {
    clean = clean.replace(/^file:\/\//, '');
  }
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // keep as-is
  }
  const normalizedCwd = cwd.replace(/\/+$/, '');
  if (clean.startsWith(normalizedCwd + '/')) {
    return clean.slice(normalizedCwd.length + 1);
  }
  return clean;
}

function parentDirOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(0, idx) : '';
}

function baseNameOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx >= 0 ? relPath.slice(idx + 1) : relPath;
}

export function FilesPanel({
  cwd,
  fileRequest,
  refreshNonce = 0,
  resolvedTheme = 'dark',
  editorFontSize = 12,
  onAttachFile,
  onInsertSnippetToChat,
  onToast,
}: {
  cwd: string;
  fileRequest?: { path: string; line?: number | null; nonce: number } | null;
  refreshNonce?: number;
  resolvedTheme?: 'dark' | 'light';
  editorFontSize?: number;
  onAttachFile: (entry: { path: string; relativePath: string }) => void;
  onInsertSnippetToChat?: (snippet: string, file?: { path: string; relativePath: string }) => void;
  onToast: (level: 'error' | 'info' | 'success', text: string) => void;
}) {
  const [treeMap, setTreeMap] = useState<Record<string, FileEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeVisible, setTreeVisible] = useState(true);

  const [openTabs, setOpenTabs] = useState<OpenFileTab[]>([]);
  const [activeRelPath, setActiveRelPath] = useState<string | null>(null);
  const [confirmCloseRel, setConfirmCloseRel] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [selection, setSelection] = useState<CodeSelectionInfo | null>(null);
  const [cursorLine, setCursorLine] = useState(1);

  // Inline create / rename / delete state
  const [createMode, setCreateMode] = useState<{ kind: 'file' | 'dir'; value: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ oldRel: string; value: string } | null>(null);
  const [confirmDeleteRel, setConfirmDeleteRel] = useState<string | null>(null);

  const loadFolder = useCallback(
    async (rel = '') => {
      if (rel === '') setTreeLoading(true);
      try {
        const res = await api.listWorkspaceTree(cwd, rel);
        setTreeMap((prev) => ({ ...prev, [rel]: res.entries }));
      } catch (err) {
        onToast('error', err instanceof Error ? err.message : String(err));
      } finally {
        if (rel === '') setTreeLoading(false);
      }
    },
    [cwd, onToast],
  );

  const openFileTab = useCallback(
    async (rawPath: string, line?: number | null) => {
      const relPath = normalizeFileRelPath(cwd, rawPath);
      const existing = openTabs.find((t) => t.relativePath === relPath);
      if (existing) {
        setActiveRelPath(relPath);
        if (line) {
          setOpenTabs((prev) =>
            prev.map((t) => (t.relativePath === relPath ? { ...t, targetLine: line } : t)),
          );
        }
        return;
      }

      try {
        const file = await api.readWorkspaceFile(cwd, relPath);
        const isBinary = file.content.startsWith('[Binary file:');
        const nextTab: OpenFileTab = {
          path: file.path,
          relativePath: file.relativePath,
          content: file.content,
          savedContent: file.content,
          truncated: file.truncated,
          readOnly: file.truncated || isBinary,
          targetLine: line ?? null,
        };
        setOpenTabs((prev) => {
          const filtered = prev.filter((t) => t.relativePath !== file.relativePath);
          return [...filtered, nextTab];
        });
        setActiveRelPath(file.relativePath);
      } catch (err) {
        onToast('error', err instanceof Error ? err.message : String(err));
      }
    },
    [cwd, openTabs, onToast],
  );

  // Reset workspace state when cwd changes
  useEffect(() => {
    setTreeMap({});
    setExpandedDirs({});
    setOpenTabs([]);
    setActiveRelPath(null);
    setSelection(null);
    setCreateMode(null);
    setRenameTarget(null);
    setConfirmDeleteRel(null);
    void loadFolder('');
  }, [cwd, loadFolder]);

  // Respond to external file-open requests (from Search, Git, Command Palette, ToolCall locations)
  useEffect(() => {
    if (fileRequest?.path) {
      void openFileTab(fileRequest.path, fileRequest.line);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileRequest?.nonce]);

  // Warn browser tab close when any open editor tab has unsaved edits
  const hasAnyDirty = openTabs.some((t) => t.content !== t.savedContent);
  useEffect(() => {
    if (!hasAnyDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasAnyDirty]);

  // Auto-refresh tree & open tabs whenever an Agent turn finishes or a Checkpoint rollback occurs:
  // - Clean tabs seamlessly reload new disk content
  // - Dirty tabs record `diskContent` so the user gets an explicit Reload vs Keep banner
  useEffect(() => {
    if (refreshNonce <= 0) return;
    let cancelled = false;
    void loadFolder('');
    for (const dir of Object.keys(expandedDirs)) {
      if (expandedDirs[dir]) void loadFolder(dir);
    }
    if (openTabs.length === 0) return;

    void Promise.all(
      openTabs.map(async (tab) => {
        try {
          const fresh = await api.readWorkspaceFile(cwd, tab.relativePath);
          return { rel: tab.relativePath, content: fresh.content, missing: false };
        } catch {
          return { rel: tab.relativePath, content: null, missing: true };
        }
      }),
    ).then((updates) => {
      if (cancelled) return;
      const byRel = new Map(updates.map((u) => [u.rel, u]));
      setOpenTabs((prev) =>
        prev.map((t) => {
          const u = byRel.get(t.relativePath);
          if (!u || u.missing || u.content === null) return t;
          if (u.content === t.savedContent) return { ...t, diskContent: null };
          const isDirty = t.content !== t.savedContent;
          if (!isDirty) {
            return { ...t, content: u.content, savedContent: u.content, diskContent: null };
          }
          return { ...t, diskContent: u.content };
        }),
      );
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce]);

  const activeTab = openTabs.find((t) => t.relativePath === activeRelPath) || null;
  const activeDirty = Boolean(activeTab && activeTab.content !== activeTab.savedContent);

  async function toggleDir(relPath: string) {
    const nextOpen = !expandedDirs[relPath];
    setExpandedDirs((prev) => ({ ...prev, [relPath]: nextOpen }));
    if (nextOpen && !treeMap[relPath]) {
      await loadFolder(relPath);
    }
  }

  async function handleSaveActive() {
    if (!activeTab || activeTab.readOnly || activeTab.content === activeTab.savedContent) return;
    setSaving(true);
    try {
      await api.writeWorkspaceFile(cwd, activeTab.relativePath, activeTab.content);
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.relativePath === activeTab.relativePath
            ? { ...t, savedContent: t.content, diskContent: null }
            : t,
        ),
      );
      onToast('success', `已保存 ${activeTab.relativePath}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  function closeTab(relPath: string, force = false) {
    const target = openTabs.find((t) => t.relativePath === relPath);
    if (!force && target && target.content !== target.savedContent) {
      setConfirmCloseRel(relPath);
      setActiveRelPath(relPath);
      return;
    }
    setConfirmCloseRel(null);
    const next = openTabs.filter((t) => t.relativePath !== relPath);
    setOpenTabs(next);
    if (activeRelPath === relPath) {
      setActiveRelPath(next[next.length - 1]?.relativePath || null);
      setSelection(null);
    }
  }

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!createMode || !createMode.value.trim()) return;
    const rel = createMode.value.trim().replace(/^\/+/, '');
    try {
      const res = await api.createWorkspaceEntry(cwd, rel, createMode.kind);
      setCreateMode(null);
      await loadFolder('');
      const parent = parentDirOf(res.relativePath);
      if (parent) {
        await loadFolder(parent);
        setExpandedDirs((prev) => ({ ...prev, [parent]: true }));
      }
      if (!res.isDirectory) {
        await openFileTab(res.relativePath);
      }
      onToast('success', `已创建${res.isDirectory ? '目录' : '文件'}: ${res.relativePath}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRenameSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!renameTarget || !renameTarget.value.trim()) return;
    const newRel = renameTarget.value.trim().replace(/^\/+/, '');
    if (newRel === renameTarget.oldRel) {
      setRenameTarget(null);
      return;
    }
    try {
      const res = await api.renameWorkspaceEntry(cwd, renameTarget.oldRel, newRel);
      setRenameTarget(null);
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.relativePath === renameTarget.oldRel
            ? { ...t, path: res.path, relativePath: res.relativePath }
            : t,
        ),
      );
      if (activeRelPath === renameTarget.oldRel) {
        setActiveRelPath(res.relativePath);
      }
      await loadFolder('');
      const p1 = parentDirOf(renameTarget.oldRel);
      const p2 = parentDirOf(res.relativePath);
      if (p1) await loadFolder(p1);
      if (p2 && p2 !== p1) await loadFolder(p2);
      onToast('success', `已重命名为 ${res.relativePath}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete(relPath: string) {
    try {
      await api.deleteWorkspaceEntry(cwd, relPath);
      setConfirmDeleteRel(null);
      closeTab(relPath, true);
      await loadFolder('');
      const parent = parentDirOf(relPath);
      if (parent) await loadFolder(parent);
      onToast('info', `已删除 ${relPath}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    }
  }

  async function handleOpenExternal(targetPath: string, app: 'vscode' | 'finder', line?: number) {
    try {
      await api.openInExternalApp(targetPath, app, line);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    }
  }

  function renderTreeRows(parentRel: string, depth: number): React.ReactNode {
    const entries = treeMap[parentRel] || [];
    return entries.map((entry) => {
      const isExpanded = Boolean(expandedDirs[entry.relativePath]);
      const isActiveFile = !entry.isDirectory && activeRelPath === entry.relativePath;
      const isConfirmingDel = confirmDeleteRel === entry.relativePath;

      return (
        <div key={entry.path}>
          <div
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            className={`group flex items-center justify-between gap-1 rounded-md pr-1.5 py-1 text-xs transition-colors ${
              isActiveFile
                ? 'bg-indigo-600/20 text-indigo-100'
                : 'hover:bg-zinc-900 text-zinc-300'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                if (entry.isDirectory) {
                  void toggleDir(entry.relativePath);
                } else {
                  void openFileTab(entry.relativePath);
                }
              }}
              className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
            >
              {entry.isDirectory ? (
                <>
                  {isExpanded ? (
                    <ChevronDown className="w-3 h-3 text-zinc-500 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3 h-3 text-zinc-500 shrink-0" />
                  )}
                  {isExpanded ? (
                    <FolderOpen className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                  ) : (
                    <Folder className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-3 shrink-0" />
                  <FileCode2 className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                </>
              )}
              <span className="font-mono text-[11.5px] truncate">{entry.name}</span>
            </button>

            {isConfirmingDel ? (
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleDelete(entry.relativePath)}
                  className="rounded bg-rose-600 hover:bg-rose-500 px-1.5 py-0.5 text-[10px] text-white cursor-pointer"
                >
                  删除
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteRel(null)}
                  className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300 cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                {!entry.isDirectory && (
                  <button
                    type="button"
                    title="附加到输入框上下文"
                    onClick={() =>
                      onAttachFile({ path: entry.path, relativePath: entry.relativePath })
                    }
                    className="rounded p-0.5 text-zinc-400 hover:text-indigo-300 hover:bg-zinc-800 cursor-pointer"
                  >
                    <Paperclip className="w-3 h-3" />
                  </button>
                )}
                <button
                  type="button"
                  title="重命名"
                  onClick={() =>
                    setRenameTarget({ oldRel: entry.relativePath, value: entry.relativePath })
                  }
                  className="rounded p-0.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  <Pencil className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  title="删除"
                  onClick={() => setConfirmDeleteRel(entry.relativePath)}
                  className="rounded p-0.5 text-zinc-400 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
          {entry.isDirectory && isExpanded && renderTreeRows(entry.relativePath, depth + 1)}
        </div>
      );
    });
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Explorer Toolbar */}
      <div className="px-2.5 py-1.5 border-b border-zinc-800/80 flex items-center justify-between gap-2 text-xs shrink-0">
        <button
          type="button"
          onClick={() => setTreeVisible((v) => !v)}
          className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-300 hover:text-indigo-300 cursor-pointer truncate"
          title="折叠/展开目录树"
        >
          {treeVisible ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          <span className="truncate">{baseNameOf(cwd) || cwd}</span>
        </button>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            title="新建文件"
            onClick={() => {
              setTreeVisible(true);
              setRenameTarget(null);
              setCreateMode({ kind: 'file', value: '' });
            }}
            className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="新建文件夹"
            onClick={() => {
              setTreeVisible(true);
              setRenameTarget(null);
              setCreateMode({ kind: 'dir', value: '' });
            }}
            className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="在 VS Code 中打开当前工作区"
            onClick={() => void handleOpenExternal(cwd, 'vscode')}
            className="rounded p-1 text-zinc-400 hover:text-indigo-300 hover:bg-zinc-800 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="刷新文件树"
            onClick={() => void loadFolder('')}
            className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${treeLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Inline Create / Rename Form */}
      {createMode && (
        <form
          onSubmit={(e) => void handleCreateSubmit(e)}
          className="px-2.5 py-2 border-b border-zinc-800 bg-indigo-950/20 flex items-center gap-1.5 text-xs shrink-0"
        >
          <input
            type="text"
            autoFocus
            value={createMode.value}
            onChange={(e) => setCreateMode({ ...createMode, value: e.target.value })}
            placeholder={
              createMode.kind === 'file' ? '相对路径，如 src/utils.ts' : '相对目录，如 src/hooks'
            }
            className="flex-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-100 focus:outline-none focus:border-indigo-500"
          />
          <button
            type="submit"
            className="rounded bg-indigo-600 hover:bg-indigo-500 px-2 py-1 text-[11px] text-white cursor-pointer"
          >
            创建
          </button>
          <button
            type="button"
            onClick={() => setCreateMode(null)}
            className="rounded border border-zinc-700 px-2 py-1 text-[11px] text-zinc-400 cursor-pointer"
          >
            取消
          </button>
        </form>
      )}

      {renameTarget && (
        <form
          onSubmit={(e) => void handleRenameSubmit(e)}
          className="px-2.5 py-2 border-b border-zinc-800 bg-amber-950/20 flex items-center gap-1.5 text-xs shrink-0"
        >
          <input
            type="text"
            autoFocus
            value={renameTarget.value}
            onChange={(e) => setRenameTarget({ ...renameTarget, value: e.target.value })}
            className="flex-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-100 focus:outline-none focus:border-amber-500"
          />
          <button
            type="submit"
            className="rounded bg-amber-600 hover:bg-amber-500 px-2 py-1 text-[11px] text-white cursor-pointer"
          >
            改名
          </button>
          <button
            type="button"
            onClick={() => setRenameTarget(null)}
            className="rounded border border-zinc-700 px-2 py-1 text-[11px] text-zinc-400 cursor-pointer"
          >
            取消
          </button>
        </form>
      )}

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* File Tree Pane */}
        {treeVisible && (
          <div
            className={`${
              activeTab ? 'h-[36%] min-h-[120px] border-b border-zinc-800' : 'flex-1'
            } overflow-y-auto p-1.5`}
          >
            {treeLoading && !treeMap[''] ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs text-zinc-500">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>加载目录…</span>
              </div>
            ) : (
              renderTreeRows('', 0)
            )}
          </div>
        )}

        {/* Multi-Tab CodeMirror Editor */}
        {activeTab && (
          <div className="flex-1 min-h-0 flex flex-col bg-zinc-950">
            {/* Open File Tabs */}
            <div className="flex items-center gap-1 px-1.5 pt-1 border-b border-zinc-800 bg-zinc-900/60 overflow-x-auto shrink-0">
              {openTabs.map((t) => {
                const isActive = t.relativePath === activeTab.relativePath;
                const dirty = t.content !== t.savedContent;
                return (
                  <div
                    key={t.relativePath}
                    onClick={() => {
                      setActiveRelPath(t.relativePath);
                      setSelection(null);
                    }}
                    title={t.relativePath}
                    className={`inline-flex items-center gap-1.5 rounded-t-md px-2 py-1 text-[11px] font-mono cursor-pointer shrink-0 border-t border-x ${
                      isActive
                        ? 'bg-zinc-950 text-indigo-200 border-zinc-800 -mb-px'
                        : 'bg-transparent text-zinc-400 hover:text-zinc-200 border-transparent'
                    }`}
                  >
                    {dirty && <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />}
                    <span className="max-w-36 truncate">{baseNameOf(t.relativePath)}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(t.relativePath);
                      }}
                      className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Unsaved Close Confirmation Banner */}
            {confirmCloseRel === activeTab.relativePath && activeDirty && (
              <div className="px-2.5 py-1.5 bg-amber-950/50 border-b border-amber-500/35 flex items-center justify-between gap-2 text-[11px] text-amber-200 shrink-0">
                <span>当前文件有未保存的更改，确定放弃并关闭吗？</span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleSaveActive().then(() => closeTab(activeTab.relativePath, true))}
                    className="rounded bg-emerald-600 hover:bg-emerald-500 px-2 py-0.5 text-white cursor-pointer"
                  >
                    保存并关闭
                  </button>
                  <button
                    type="button"
                    onClick={() => closeTab(activeTab.relativePath, true)}
                    className="rounded bg-rose-600 hover:bg-rose-500 px-2 py-0.5 text-white cursor-pointer"
                  >
                    放弃关闭
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmCloseRel(null)}
                    className="rounded bg-zinc-800 px-2 py-0.5 text-zinc-200 cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}

            {/* External Disk Modification Conflict Banner */}
            {activeTab.diskContent != null && activeTab.diskContent !== activeTab.content && (
              <div className="px-2.5 py-1.5 bg-indigo-950/50 border-b border-indigo-500/35 flex items-center justify-between gap-2 text-[11px] text-indigo-200 shrink-0">
                <span>磁盘文件已被 Agent 或回滚修改</span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setOpenTabs((prev) =>
                        prev.map((t) =>
                          t.relativePath === activeTab.relativePath && t.diskContent != null
                            ? {
                                ...t,
                                content: t.diskContent,
                                savedContent: t.diskContent,
                                diskContent: null,
                              }
                            : t,
                        ),
                      )
                    }
                    className="rounded bg-indigo-600 hover:bg-indigo-500 px-2 py-0.5 text-white cursor-pointer"
                  >
                    加载磁盘新版
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setOpenTabs((prev) =>
                        prev.map((t) =>
                          t.relativePath === activeTab.relativePath
                            ? { ...t, diskContent: null }
                            : t,
                        ),
                      )
                    }
                    className="rounded bg-zinc-800 px-2 py-0.5 text-zinc-200 cursor-pointer"
                  >
                    保留当前编辑
                  </button>
                </div>
              </div>
            )}

            {/* Editor Action Bar */}
            <div className="px-2.5 py-1.5 bg-zinc-900/40 border-b border-zinc-800/80 flex items-center justify-between gap-2 text-[11px] shrink-0">
              <span className="font-mono text-zinc-400 truncate" title={activeTab.relativePath}>
                {activeTab.relativePath}
                {activeTab.truncated && (
                  <span className="ml-1.5 text-amber-400">(只读 · &gt;512KB)</span>
                )}
              </span>

              <div className="flex items-center gap-1 shrink-0">
                {selection && onInsertSnippetToChat && (
                  <button
                    type="button"
                    onClick={() => {
                      const rangeLabel =
                        selection.fromLine === selection.toLine
                          ? `L${selection.fromLine}`
                          : `L${selection.fromLine}-L${selection.toLine}`;
                      const snippet = `关于 \`${activeTab.relativePath}:${rangeLabel}\`：\n\`\`\`\n${selection.text}\n\`\`\`\n`;
                      onInsertSnippetToChat(snippet, {
                        path: activeTab.path,
                        relativePath: activeTab.relativePath,
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded bg-indigo-600 hover:bg-indigo-500 px-2 py-0.5 text-white font-medium cursor-pointer"
                  >
                    <MessageSquarePlus className="w-3 h-3" />
                    <span>
                      发给 Agent (L{selection.fromLine}
                      {selection.toLine > selection.fromLine ? `-${selection.toLine}` : ''})
                    </span>
                  </button>
                )}

                {activeDirty && (
                  <button
                    type="button"
                    onClick={() =>
                      setOpenTabs((prev) =>
                        prev.map((t) =>
                          t.relativePath === activeTab.relativePath
                            ? { ...t, content: t.savedContent }
                            : t,
                        ),
                      )
                    }
                    title="放弃未保存更改"
                    className="rounded p-1 text-zinc-400 hover:text-amber-300 hover:bg-zinc-800 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}

                {!activeTab.readOnly && (
                  <button
                    type="button"
                    disabled={saving || !activeDirty}
                    onClick={() => void handleSaveActive()}
                    title="保存文件 (Cmd+S)"
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors cursor-pointer ${
                      activeDirty
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                        : 'bg-zinc-900 border border-zinc-800 text-zinc-500 disabled:opacity-50'
                    }`}
                  >
                    <Save className="w-3 h-3" />
                    <span>保存</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() =>
                    onAttachFile({
                      path: activeTab.path,
                      relativePath: activeTab.relativePath,
                    })
                  }
                  title="附加到对话上下文"
                  className="rounded p-1 text-zinc-400 hover:text-indigo-300 hover:bg-zinc-800 cursor-pointer"
                >
                  <Paperclip className="w-3 h-3" />
                </button>

                <button
                  type="button"
                  onClick={() => void handleOpenExternal(activeTab.path, 'vscode', cursorLine)}
                  title={`在 VS Code 中打开 (${baseNameOf(activeTab.relativePath)}:${cursorLine})`}
                  className="rounded p-1 text-zinc-400 hover:text-indigo-300 hover:bg-zinc-800 cursor-pointer"
                >
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>

            {/* CodeMirror 6 Body */}
            <div className="flex-1 min-h-0">
              <CodeEditor
                fileKey={`${cwd}::${activeTab.relativePath}`}
                filename={activeTab.relativePath}
                value={activeTab.content}
                readOnly={activeTab.readOnly}
                targetLine={activeTab.targetLine}
                resolvedTheme={resolvedTheme}
                fontSize={editorFontSize}
                onChange={(next) =>
                  setOpenTabs((prev) =>
                    prev.map((t) =>
                      t.relativePath === activeTab.relativePath ? { ...t, content: next } : t,
                    ),
                  )
                }
                onSave={() => void handleSaveActive()}
                onSelectionChange={(sel, line) => {
                  setSelection(sel);
                  setCursorLine(line);
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
