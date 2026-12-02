import { useEffect, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Clock,
  Columns2,
  Folder,
  FolderOpen,
  FolderPlus,
  GitFork,
  Loader2,
  Plus,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { QuickDirectoryItem } from '@agy-client/shared';
import { browseDirectories, createWorktree, getQuickDirectories, pickNativeFolder } from '../lib/api';

function makeDefaultWorktreeBranch(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `agent/task-${hh}${mm}`;
}

export function NewSessionModal({
  defaultCwd,
  initialUseWorktree = false,
  initialOpenInSplit = false,
  canOpenInSplit = false,
  onCreate,
  onClose,
}: {
  defaultCwd: string;
  initialUseWorktree?: boolean;
  initialOpenInSplit?: boolean;
  canOpenInSplit?: boolean;
  onCreate: (
    cwd: string,
    additionalDirs: string[],
    opts?: { inSplit?: boolean },
  ) => Promise<void>;
  onClose: () => void;
}) {
  const [cwd, setCwd] = useState(defaultCwd);
  const [extraDirs, setExtraDirs] = useState<string[]>([]);
  const [extraInput, setExtraInput] = useState('');
  const [useWorktree, setUseWorktree] = useState(initialUseWorktree);
  const [worktreeBranch, setWorktreeBranch] = useState(makeDefaultWorktreeBranch);
  const [worktreeBaseRef, setWorktreeBaseRef] = useState('');
  const [openInSplit, setOpenInSplit] = useState(initialOpenInSplit);
  const [browsePath, setBrowsePath] = useState(defaultCwd);
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [dirs, setDirs] = useState<{ name: string; path: string }[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const [loadingDirs, setLoadingDirs] = useState(false);
  const [pickingFinder, setPickingFinder] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quickDirs, setQuickDirs] = useState<{
    quick: QuickDirectoryItem[];
    recent: QuickDirectoryItem[];
    trusted: QuickDirectoryItem[];
  }>({ quick: [], recent: [], trusted: [] });

  async function loadBrowse(target?: string, hidden = showHidden) {
    setLoadingDirs(true);
    setError(null);
    try {
      const res = await browseDirectories(target, hidden);
      setBrowsePath(res.current);
      setParentPath(res.parent);
      setDirs(res.directories);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDirs(false);
    }
  }

  useEffect(() => {
    void loadBrowse(defaultCwd, false);
    void getQuickDirectories()
      .then((res) => setQuickDirs(res))
      .catch(() => {
        // non-fatal
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultCwd]);

  function selectPath(target: string) {
    setCwd(target);
    void loadBrowse(target, showHidden);
  }

  function addExtraDir(dir: string) {
    const clean = dir.trim();
    if (!clean || extraDirs.includes(clean)) return;
    setExtraDirs([...extraDirs, clean]);
    setExtraInput('');
  }

  async function handlePickNative(mode: 'primary' | 'extra') {
    setPickingFinder(true);
    setError(null);
    try {
      const res = await pickNativeFolder(cwd || browsePath);
      if (!res.cancelled && res.path) {
        if (mode === 'primary') {
          selectPath(res.path);
        } else {
          addExtraDir(res.path);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingFinder(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      let targetCwd = cwd.trim() || defaultCwd;
      if (useWorktree) {
        const cleanBranch = worktreeBranch.trim();
        if (!cleanBranch) {
          throw new Error('请输入要创建的 Git Worktree 分支名');
        }
        const wt = await createWorktree(
          targetCwd,
          cleanBranch,
          worktreeBaseRef.trim() || undefined,
        );
        targetCwd = wt.worktree.path;
      }
      await onCreate(targetCwd, extraDirs, { inSplit: canOpenInSplit && openInSplit });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800 shrink-0">
          <div className="flex items-center gap-2">
            <FolderPlus className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-zinc-100">打开任意工作区目录</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="p-4 space-y-3.5 text-xs overflow-y-auto flex-1"
        >
          {/* Primary Path Input + Finder Picker */}
          <div className="space-y-1.5">
            <label className="text-zinc-300 font-medium block">
              主工作区路径（支持绝对路径或 <code className="text-indigo-300">~/...</code>）
            </label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                placeholder="/Users/you/Projects/my-app 或 ~/Desktop/project"
                className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-zinc-100 focus:outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                onClick={() => void loadBrowse(cwd, showHidden)}
                title="在下方浏览器跳转到该路径"
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 px-2.5 py-2 text-zinc-300 cursor-pointer shrink-0"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                <span>跳转</span>
              </button>
              <button
                type="button"
                disabled={pickingFinder}
                onClick={() => void handlePickNative('primary')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-600/20 hover:bg-indigo-600/35 disabled:opacity-50 px-3 py-2 font-medium text-indigo-200 transition-colors cursor-pointer shrink-0"
              >
                {pickingFinder ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FolderOpen className="w-3.5 h-3.5" />
                )}
                <span>Finder 选择…</span>
              </button>
            </div>
          </div>

          {/* Quick Access Chips */}
          {(quickDirs.quick.length > 0 ||
            quickDirs.recent.length > 0 ||
            quickDirs.trusted.length > 0) && (
            <div className="space-y-2 rounded-xl border border-zinc-800/80 bg-zinc-900/35 p-2.5">
              {quickDirs.quick.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] uppercase tracking-wider text-zinc-500 mr-1">
                    快捷
                  </span>
                  {quickDirs.quick.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => selectPath(item.path)}
                      title={item.path}
                      className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                        cwd === item.path
                          ? 'border-indigo-500/60 bg-indigo-600/20 text-indigo-200'
                          : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}

              {quickDirs.recent.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-zinc-500 mr-1">
                    <Clock className="w-3 h-3" /> 最近
                  </span>
                  {quickDirs.recent.slice(0, 6).map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => selectPath(item.path)}
                      title={item.path}
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-mono max-w-44 truncate transition-colors cursor-pointer ${
                        cwd === item.path
                          ? 'border-indigo-500/60 bg-indigo-600/20 text-indigo-200'
                          : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}

              {quickDirs.trusted.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-zinc-500 mr-1">
                    <ShieldCheck className="w-3 h-3 text-emerald-400/80" /> 常用
                  </span>
                  {quickDirs.trusted.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => selectPath(item.path)}
                      title={item.path}
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-mono max-w-44 truncate transition-colors cursor-pointer ${
                        cwd === item.path
                          ? 'border-indigo-500/60 bg-indigo-600/20 text-indigo-200'
                          : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Local Directory Browser */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-zinc-800 bg-zinc-900">
              <span className="font-mono text-[11px] text-zinc-400 truncate">{browsePath}</span>
              <div className="flex items-center gap-1.5 shrink-0">
                <label className="inline-flex items-center gap-1 text-[11px] text-zinc-400 cursor-pointer mr-1">
                  <input
                    type="checkbox"
                    checked={showHidden}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setShowHidden(next);
                      void loadBrowse(browsePath, next);
                    }}
                    className="accent-indigo-500"
                  />
                  <span>隐藏目录</span>
                </label>
                {parentPath && (
                  <button
                    type="button"
                    onClick={() => void loadBrowse(parentPath, showHidden)}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    <ArrowUp className="w-3 h-3" /> Up
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCwd(browsePath)}
                  className="rounded px-2 py-0.5 bg-indigo-600/25 border border-indigo-500/35 text-indigo-200 hover:bg-indigo-600/40 cursor-pointer"
                >
                  选用当前
                </button>
              </div>
            </div>
            <div className="max-h-44 overflow-y-auto p-1.5 space-y-0.5">
              {loadingDirs ? (
                <div className="py-6 flex justify-center text-zinc-500">
                  <Loader2 className="w-4 h-4 animate-spin" />
                </div>
              ) : dirs.length === 0 ? (
                <div className="py-4 text-center text-zinc-500">当前目录下无子文件夹</div>
              ) : (
                dirs.map((d) => (
                  <div
                    key={d.path}
                    className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-zinc-800/70"
                  >
                    <button
                      type="button"
                      onClick={() => selectPath(d.path)}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <Folder className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
                      <span className="font-mono text-zinc-200 truncate">{d.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => addExtraDir(d.path)}
                      title="添加到额外目录 (--add-dir)"
                      className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-indigo-300 hover:bg-zinc-700/70 cursor-pointer"
                    >
                      +add-dir
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Git Worktree Isolation Card */}
          <div
            className={`rounded-xl border p-3 space-y-2.5 transition-colors ${
              useWorktree
                ? 'border-indigo-500/45 bg-indigo-950/20'
                : 'border-zinc-800/80 bg-zinc-900/35'
            }`}
          >
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={useWorktree}
                onChange={(e) => setUseWorktree(e.target.checked)}
                className="mt-0.5 accent-indigo-500"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 font-medium text-zinc-200">
                  <GitFork className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>在独立 Git Worktree 隔离分支中启动（多 Agent 并行防冲突）</span>
                </div>
                <div className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                  在隔离目录中自动检出独立分支，可与主工作区或多个 Agent 并行修改同一仓库，完成后可在 Git 面板一键 Diff 与合并回主分支。
                </div>
              </div>
            </label>

            {useWorktree && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 pl-5">
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400 block">新分支名 *</label>
                  <input
                    type="text"
                    value={worktreeBranch}
                    onChange={(e) => setWorktreeBranch(e.target.value)}
                    placeholder="agent/feature-x"
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-zinc-400 block">基于分支 / Commit（可选）</label>
                  <input
                    type="text"
                    value={worktreeBaseRef}
                    onChange={(e) => setWorktreeBaseRef(e.target.value)}
                    placeholder="默认当前 HEAD"
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
            )}

            {canOpenInSplit && (
              <label className="flex items-center gap-2 pl-5 pt-0.5 text-[11px] text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={openInSplit}
                  onChange={(e) => setOpenInSplit(e.target.checked)}
                  className="accent-indigo-500"
                />
                <Columns2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                <span>在右侧分屏中打开此会话（与当前会话并排对比）</span>
              </label>
            )}
          </div>

          {/* Additional Directories */}
          <div className="space-y-1.5">
            <label className="text-zinc-300 font-medium block">
              附加工作区目录（可选，等同 <code className="text-zinc-400">--add-dir</code>）
            </label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={extraInput}
                onChange={(e) => setExtraInput(e.target.value)}
                placeholder="/absolute/path/to/another-repo"
                className="flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                onClick={() => addExtraDir(extraInput)}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 px-2.5 py-1.5 text-zinc-200 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
              <button
                type="button"
                disabled={pickingFinder}
                onClick={() => void handlePickNative('extra')}
                title="用 Finder 选一个附加目录"
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 px-2.5 py-1.5 text-zinc-300 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" /> Finder
              </button>
            </div>
            {extraDirs.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {extraDirs.map((dir) => (
                  <span
                    key={dir}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-500/15 border border-indigo-500/30 px-2 py-0.5 font-mono text-[11px] text-indigo-200"
                  >
                    <span className="max-w-72 truncate">{dir}</span>
                    <button
                      type="button"
                      onClick={() => setExtraDirs(extraDirs.filter((d) => d !== dir))}
                      className="text-indigo-300 hover:text-white cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-rose-200">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-zinc-800 px-3 py-1.5 text-zinc-300 hover:bg-zinc-900 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-1.5 font-medium text-white cursor-pointer"
            >
              {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{useWorktree ? '创建 Worktree 并启动' : 'Start Session'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
