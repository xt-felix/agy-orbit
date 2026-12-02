import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bookmark,
  Check,
  Columns2,
  FileCode2,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitFork,
  GitMerge,
  History,
  MessageSquare,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  CheckpointRecord,
  GitCommitDetail,
  GitFileChange,
  GitSummary,
  GitWorktreeDiffResult,
  GitWorktreeItem,
  GitWorktreeListResult,
} from '@agy-client/shared';
import * as api from '../lib/api';
import { UnifiedDiffText } from './DiffViewer';

function normalizeSlash(p: string): string {
  return p.replace(/\/+$/, '');
}

export function GitPanel({
  cwd,
  sessionId,
  refreshNonce = 0,
  onWorkspaceMutated,
  onOpenFile,
  onOpenWorktreeSession,
  onToast,
}: {
  cwd: string;
  sessionId?: string;
  refreshNonce?: number;
  onWorkspaceMutated?: () => void;
  onOpenFile?: (relPath: string) => void;
  onOpenWorktreeSession?: (worktreePath: string, openInSplit?: boolean) => Promise<void> | void;
  onToast: (level: 'error' | 'info' | 'success', text: string) => void;
}) {
  const [gitData, setGitData] = useState<GitSummary | null>(null);
  const [gitSubTab, setGitSubTab] = useState<'changes' | 'history' | 'checkpoints' | 'worktrees'>(
    'changes',
  );
  const [selectedFile, setSelectedFile] = useState<{
    path: string;
    scope: 'staged' | 'unstaged';
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Commit box + AI message helper
  const [commitMsg, setCommitMsg] = useState('');
  const [suggestingMsg, setSuggestingMsg] = useState(false);

  // Checkpoints list
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[]>([]);
  const [confirmCpId, setConfirmCpId] = useState<string | null>(null);

  // Git Worktrees state
  const [wtData, setWtData] = useState<GitWorktreeListResult | null>(null);
  const [wtLoading, setWtLoading] = useState(false);
  const [newWtBranch, setNewWtBranch] = useState('');
  const [wtDiffTarget, setWtDiffTarget] = useState<GitWorktreeItem | null>(null);
  const [wtDiffDetail, setWtDiffDetail] = useState<GitWorktreeDiffResult | null>(null);
  const [wtDiffLoading, setWtDiffLoading] = useState(false);
  const [mergeTarget, setMergeTarget] = useState<GitWorktreeItem | null>(null);
  const [mergeAutoCommit, setMergeAutoCommit] = useState(true);
  const [mergeCommitMsg, setMergeCommitMsg] = useState('');
  const [mergeRemoveAfter, setMergeRemoveAfter] = useState(true);
  const [confirmRemoveWtPath, setConfirmRemoveWtPath] = useState<string | null>(null);
  const [removeDeleteBranch, setRemoveDeleteBranch] = useState(true);

  // Branch creation inline form
  const [showNewBranch, setShowNewBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');

  // Inline discard confirmation
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);

  // Commit history detail
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<GitCommitDetail | null>(null);
  const [commitLoading, setCommitLoading] = useState(false);

  const loadGit = useCallback(
    async (
      target?: { path: string; scope: 'staged' | 'unstaged' } | null,
      autoPickTab = false,
    ) => {
      setLoading(true);
      try {
        const res = await api.getGitDiff(cwd, target?.path, target?.scope || 'all');
        setGitData(res);
        if (autoPickTab && res.isGitRepo) {
          setGitSubTab(res.changes.length === 0 && res.commits.length > 0 ? 'history' : 'changes');
        }
      } catch (err) {
        onToast('error', err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [cwd, onToast],
  );

  const openCommit = useCallback(
    async (hash: string) => {
      setSelectedCommitHash(hash);
      setCommitDetail(null);
      setCommitLoading(true);
      try {
        const detail = await api.getGitCommitDetail(cwd, hash);
        setCommitDetail(detail);
      } catch (err) {
        onToast('error', err instanceof Error ? err.message : String(err));
        setSelectedCommitHash(null);
      } finally {
        setCommitLoading(false);
      }
    },
    [cwd, onToast],
  );

  const loadCheckpoints = useCallback(async () => {
    try {
      const res = await api.listCheckpoints(sessionId || undefined);
      setCheckpoints(res.checkpoints);
    } catch {
      // non-fatal
    }
  }, [sessionId]);

  const loadWorktrees = useCallback(async () => {
    setWtLoading(true);
    try {
      const res = await api.listWorktrees(cwd);
      setWtData(res);
    } catch {
      // non-fatal
    } finally {
      setWtLoading(false);
    }
  }, [cwd]);

  const openWorktreeDiff = useCallback(
    async (wt: GitWorktreeItem) => {
      setWtDiffTarget(wt);
      setWtDiffDetail(null);
      setWtDiffLoading(true);
      try {
        const res = await api.getWorktreeDiff(cwd, wt.path);
        setWtDiffDetail(res);
      } catch (err) {
        onToast('error', err instanceof Error ? err.message : String(err));
        setWtDiffTarget(null);
      } finally {
        setWtDiffLoading(false);
      }
    },
    [cwd, onToast],
  );

  useEffect(() => {
    setGitData(null);
    setSelectedFile(null);
    setSelectedCommitHash(null);
    setCommitDetail(null);
    setConfirmDiscardPath(null);
    setConfirmCpId(null);
    setShowNewBranch(false);
    setWtDiffTarget(null);
    setWtDiffDetail(null);
    setMergeTarget(null);
    setConfirmRemoveWtPath(null);
    void loadGit(null, true);
    void loadCheckpoints();
    void loadWorktrees();
  }, [cwd, loadGit, loadCheckpoints, loadWorktrees]);

  // Silently refresh Git state & checkpoints whenever Agent completes a turn or a rollback occurs
  useEffect(() => {
    if (refreshNonce > 0) {
      void loadGit(selectedFile);
      void loadCheckpoints();
      void loadWorktrees();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce]);

  async function handleCreateWorktreeAndOpen(openInSplit: boolean) {
    const cleanBranch = newWtBranch.trim();
    if (!cleanBranch) return;
    setBusy(true);
    try {
      const res = await api.createWorktree(cwd, cleanBranch);
      setWtData(res.list);
      setNewWtBranch('');
      onToast('success', `已创建隔离 Worktree 分支 ${res.worktree.branch || cleanBranch}`);
      if (onOpenWorktreeSession) {
        await onOpenWorktreeSession(res.worktree.path, openInSplit);
      }
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function startMergeWorktree(wt: GitWorktreeItem) {
    setConfirmRemoveWtPath(null);
    setMergeTarget(wt);
    setMergeAutoCommit(wt.dirtyCount > 0);
    setMergeCommitMsg(`chore(worktree): commit changes from ${wt.branch || 'worktree'}`);
    setMergeRemoveAfter(true);
  }

  async function handleConfirmMergeWorktree() {
    if (!mergeTarget) return;
    setBusy(true);
    try {
      const res = await api.mergeWorktree(cwd, mergeTarget.path, {
        removeAfter: mergeRemoveAfter,
        autoCommitMessage:
          mergeTarget.dirtyCount > 0 && mergeAutoCommit
            ? mergeCommitMsg.trim() || `chore(worktree): save ${mergeTarget.branch || 'worktree'}`
            : undefined,
      });
      setWtData(res.list);
      setMergeTarget(null);
      if (wtDiffTarget?.path === mergeTarget.path) {
        setWtDiffTarget(null);
        setWtDiffDetail(null);
      }
      onWorkspaceMutated?.();
      await loadGit(null);
      onToast(
        'success',
        `已将 ${res.mergedBranch} 合并到 ${res.targetBranch}${res.removed ? ' 并清理了 Worktree' : ''}`,
      );
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmRemoveWorktree(wt: GitWorktreeItem) {
    setBusy(true);
    try {
      const res = await api.removeWorktree(cwd, wt.path, {
        force: wt.dirtyCount > 0,
        deleteBranch: Boolean(wt.branch) && removeDeleteBranch,
      });
      setWtData(res.list);
      setConfirmRemoveWtPath(null);
      if (wtDiffTarget?.path === wt.path) {
        setWtDiffTarget(null);
        setWtDiffDetail(null);
      }
      onWorkspaceMutated?.();
      await loadGit(null);
      onToast(
        'info',
        `已删除 Worktree${res.deletedBranch ? ` 及本地分支 ${res.deletedBranch}` : ''}`,
      );
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSuggestCommitMessage() {
    setSuggestingMsg(true);
    try {
      const res = await api.suggestGitCommitMessage(cwd);
      setCommitMsg(res.message);
      onToast(
        'success',
        res.source === 'ai' ? '已由 AI 生成提交信息' : '已根据改动文件生成建议提交信息',
      );
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setSuggestingMsg(false);
    }
  }

  async function handleCreateCheckpoint() {
    setBusy(true);
    try {
      await api.createManualCheckpoint(cwd, sessionId || 'manual', '手动检查点');
      await loadCheckpoints();
      onToast('success', '已创建代码检查点快照');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRestoreCp(id: string) {
    setBusy(true);
    try {
      const res = await api.restoreCheckpoint(id);
      setConfirmCpId(null);
      onWorkspaceMutated?.();
      await loadGit(null);
      await loadCheckpoints();
      onToast(
        'success',
        `已回滚至检查点「${res.restored.label}」${res.backup ? '（已自动创建回滚前备份）' : ''}`,
      );
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleStage(file?: string) {
    setBusy(true);
    try {
      const res = await api.gitStage(cwd, file);
      setGitData(res.summary);
      setSelectedFile(null);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleUnstage(file?: string) {
    setBusy(true);
    try {
      const res = await api.gitUnstage(cwd, file);
      setGitData(res.summary);
      setSelectedFile(null);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDiscard(change: GitFileChange) {
    setBusy(true);
    try {
      const res = await api.gitDiscard(cwd, change.path, change.status === '??');
      setGitData(res.summary);
      setConfirmDiscardPath(null);
      setSelectedFile(null);
      onWorkspaceMutated?.();
      onToast('info', `已撤回更改: ${change.path}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCommit(stageAll = false) {
    const msg = commitMsg.trim();
    if (!msg) return;
    setBusy(true);
    try {
      const res = await api.gitCommit(cwd, msg, stageAll);
      setGitData(res.summary);
      setCommitMsg('');
      setSelectedFile(null);
      onToast('success', 'Git 提交成功');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckout(branch: string, create = false) {
    if (!branch.trim()) return;
    setBusy(true);
    try {
      const res = await api.gitCheckout(cwd, branch.trim(), create);
      setGitData(res.summary);
      setShowNewBranch(false);
      setNewBranchName('');
      setSelectedFile(null);
      setSelectedCommitHash(null);
      setCommitDetail(null);
      onToast('success', create ? `已创建并切换到分支 ${branch.trim()}` : `已切换到分支 ${branch.trim()}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSync(action: 'pull' | 'push' | 'fetch') {
    setBusy(true);
    try {
      const res = await api.gitSync(cwd, action);
      setGitData(res.summary);
      onToast('success', res.output.split('\n')[0] || `git ${action} 完成`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const stagedChanges = (gitData?.changes || []).filter((c) => c.hasStaged ?? c.staged);
  const unstagedChanges = (gitData?.changes || []).filter(
    (c) => c.hasUnstaged ?? (c.status === '??' || !c.staged),
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Branch Bar & Sync Actions */}
      <div className="px-3 py-2 border-b border-zinc-800/80 flex items-center justify-between gap-1.5 text-xs shrink-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <GitBranch className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          {loading && !gitData ? (
            <span className="font-mono text-zinc-400 truncate">正在读取 Git 状态…</span>
          ) : gitData?.isGitRepo ? (
            <>
              <select
                disabled={busy}
                value={gitData.branch}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next && next !== gitData.branch) {
                    void handleCheckout(next, false);
                  }
                }}
                title={`当前分支: ${gitData.branch}（切换本地分支）`}
                className="min-w-0 max-w-44 rounded-md border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[11px] text-zinc-200 focus:outline-none focus:border-indigo-500 cursor-pointer truncate"
              >
                {!gitData.branches.includes(gitData.branch) && (
                  <option value={gitData.branch}>{gitData.branch}</option>
                )}
                {gitData.branches.map((b) => (
                  <option key={b} value={b} className="bg-zinc-900">
                    {b}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowNewBranch((v) => !v)}
                title="新建分支 (git checkout -b)"
                className="rounded p-1 text-zinc-400 hover:text-indigo-300 hover:bg-zinc-800 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              {(gitData.ahead || 0) > 0 && (
                <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1 py-0.5 text-[10px] font-mono text-emerald-300 shrink-0">
                  ↑{gitData.ahead}
                </span>
              )}
              {(gitData.behind || 0) > 0 && (
                <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1 py-0.5 text-[10px] font-mono text-amber-300 shrink-0">
                  ↓{gitData.behind}
                </span>
              )}
            </>
          ) : (
            <span className="font-mono text-zinc-400 truncate">Not a Git repository</span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {gitData?.isGitRepo && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSync('pull')}
                title="Git Pull (--ff-only)"
                className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSync('push')}
                title="Git Push"
                className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            title="刷新 Git 状态、提交记录与 Worktrees"
            onClick={() => {
              void loadGit(selectedFile);
              void loadWorktrees();
              if (selectedCommitHash) void openCommit(selectedCommitHash);
              if (wtDiffTarget) void openWorktreeDiff(wtDiffTarget);
            }}
            className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || busy || wtLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Inline New Branch Form */}
      {showNewBranch && gitData?.isGitRepo && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleCheckout(newBranchName, true);
          }}
          className="px-3 py-2 border-b border-zinc-800 bg-indigo-950/20 flex items-center gap-1.5 text-xs shrink-0"
        >
          <input
            type="text"
            autoFocus
            value={newBranchName}
            onChange={(e) => setNewBranchName(e.target.value)}
            placeholder="新分支名，如 feat/my-feature"
            className="flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-100 focus:outline-none focus:border-indigo-500"
          />
          <button
            type="submit"
            disabled={busy || !newBranchName.trim()}
            className="rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
          >
            创建
          </button>
          <button
            type="button"
            onClick={() => setShowNewBranch(false)}
            className="rounded-md border border-zinc-700 px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            取消
          </button>
        </form>
      )}

      {/* Sub-tabs */}
      {gitData?.isGitRepo && (
        <div className="px-2.5 py-1.5 border-b border-zinc-800/80 bg-zinc-900/40 flex flex-wrap items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setGitSubTab('changes')}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              gitSubTab === 'changes'
                ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/35'
                : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 border border-transparent'
            }`}
          >
            <FolderGit2 className="w-3 h-3" />
            <span>变更 ({gitData.changes.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setGitSubTab('history')}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              gitSubTab === 'history'
                ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/35'
                : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 border border-transparent'
            }`}
          >
            <History className="w-3 h-3" />
            <span>提交 ({gitData.commits.length})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setGitSubTab('checkpoints');
              void loadCheckpoints();
            }}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              gitSubTab === 'checkpoints'
                ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/35'
                : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 border border-transparent'
            }`}
          >
            <Bookmark className="w-3 h-3" />
            <span>快照 ({checkpoints.length})</span>
          </button>
          <button
            type="button"
            data-testid="git-subtab-worktrees"
            onClick={() => {
              setGitSubTab('worktrees');
              void loadWorktrees();
            }}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              gitSubTab === 'worktrees'
                ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/35'
                : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/70 border border-transparent'
            }`}
          >
            <GitFork className="w-3 h-3" />
            <span>Worktrees ({wtData?.worktrees.length ?? 0})</span>
          </button>
        </div>
      )}

      {/* Body */}
      {loading && !gitData ? (
        <div className="flex-1 flex items-center justify-center gap-2 text-xs text-zinc-500">
          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          <span>正在加载 Git 数据…</span>
        </div>
      ) : !gitData?.isGitRepo ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-zinc-500 space-y-2">
          <FolderGit2 className="w-6 h-6 text-zinc-600" />
          <div className="text-zinc-300 font-medium">当前工作区不是 Git 仓库</div>
          <div className="font-mono text-[11px] text-zinc-500 break-all max-w-full">{cwd}</div>
          <div className="text-[11px] text-zinc-600">
            可在底部终端执行 <code>git init</code>，或切换到已有 Git 项目的会话
          </div>
        </div>
      ) : gitSubTab === 'changes' ? (
        <div className="flex-1 overflow-y-auto">
          {/* Commit Message Box */}
          {gitData.changes.length > 0 && (
            <div className="p-2.5 border-b border-zinc-800 bg-zinc-900/30 space-y-2">
              <textarea
                rows={2}
                value={commitMsg}
                onChange={(e) => setCommitMsg(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && commitMsg.trim()) {
                    e.preventDefault();
                    void handleCommit(stagedChanges.length === 0);
                  }
                }}
                placeholder="输入提交信息… (Cmd+Enter 提交)"
                className="w-full resize-none rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
              />
              <div className="flex items-center gap-1.5">
                {stagedChanges.length > 0 ? (
                  <button
                    type="button"
                    disabled={busy || !commitMsg.trim()}
                    onClick={() => void handleCommit(false)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>提交暂存 ({stagedChanges.length})</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || !commitMsg.trim()}
                    onClick={() => void handleCommit(true)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>全部暂存并提交 ({gitData.changes.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || suggestingMsg}
                  onClick={() => void handleSuggestCommitMessage()}
                  title="根据当前 Diff 让 AI 自动生成 Conventional Commit 提交信息"
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/35 bg-indigo-600/15 hover:bg-indigo-600/25 disabled:opacity-40 px-2.5 py-1.5 text-xs text-indigo-200 transition-colors cursor-pointer shrink-0"
                >
                  <Sparkles className={`w-3.5 h-3.5 ${suggestingMsg ? 'animate-pulse' : ''}`} />
                  <span>{suggestingMsg ? '生成中…' : 'AI 生成'}</span>
                </button>
              </div>
            </div>
          )}

          {gitData.changes.length > 0 ? (
            <>
              {/* Staged Changes Section */}
              {stagedChanges.length > 0 && (
                <div className="p-2 border-b border-zinc-800/80 space-y-1">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400/90">
                      暂存的更改 ({stagedChanges.length})
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleUnstage()}
                      title="全部取消暂存"
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                    >
                      <Minus className="w-3 h-3" /> 全部取消
                    </button>
                  </div>
                  <div className="max-h-36 overflow-y-auto space-y-0.5">
                    {stagedChanges.map((c) => {
                      const active = selectedFile?.path === c.path && selectedFile.scope === 'staged';
                      return (
                        <div
                          key={`staged_${c.path}`}
                          className={`group flex items-center gap-1 rounded px-1.5 py-1 text-xs font-mono transition-colors ${
                            active
                              ? 'bg-indigo-600/20 border border-indigo-500/35 text-indigo-100'
                              : 'border border-transparent hover:bg-zinc-900 text-zinc-300'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const next = active ? null : { path: c.path, scope: 'staged' as const };
                              setSelectedFile(next);
                              void loadGit(next);
                            }}
                            title={c.origPath ? `${c.origPath} → ${c.path}` : c.path}
                            className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <span className="w-5 text-center rounded text-[10px] font-bold text-emerald-300 bg-emerald-500/15 shrink-0">
                              {c.indexStatus || c.status}
                            </span>
                            <span className="truncate">{c.path}</span>
                          </button>
                          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                            {onOpenFile && !c.status.includes('D') && (
                              <button
                                type="button"
                                onClick={() => onOpenFile(c.path)}
                                title="在编辑器中打开"
                                className="rounded p-0.5 text-zinc-400 hover:text-indigo-300 hover:bg-zinc-800 cursor-pointer"
                              >
                                <FileCode2 className="w-3 h-3" />
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleUnstage(c.path)}
                              title="取消暂存 (Unstage)"
                              className="rounded p-0.5 text-zinc-400 hover:text-amber-300 hover:bg-zinc-800 cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Unstaged Changes Section */}
              {unstagedChanges.length > 0 && (
                <div className="p-2 border-b border-zinc-800 space-y-1">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      工作区更改 ({unstagedChanges.length})
                    </span>
                    <div className="flex items-center gap-1">
                      {selectedFile && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedFile(null);
                            void loadGit(null);
                          }}
                          className="rounded border border-indigo-500/35 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-200 hover:bg-indigo-500/25 cursor-pointer"
                        >
                          All
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleStage()}
                        title="暂存全部更改"
                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-emerald-300 hover:bg-zinc-800 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> 全部暂存
                      </button>
                    </div>
                  </div>
                  <div className="max-h-44 overflow-y-auto space-y-0.5">
                    {unstagedChanges.map((c) => {
                      const active = selectedFile?.path === c.path && selectedFile.scope === 'unstaged';
                      const confirming = confirmDiscardPath === c.path;
                      return (
                        <div
                          key={`unstaged_${c.path}`}
                          className={`group flex items-center gap-1 rounded px-1.5 py-1 text-xs font-mono transition-colors ${
                            active
                              ? 'bg-indigo-600/20 border border-indigo-500/35 text-indigo-100'
                              : 'border border-transparent hover:bg-zinc-900 text-zinc-300'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const next = active ? null : { path: c.path, scope: 'unstaged' as const };
                              setSelectedFile(next);
                              void loadGit(next);
                            }}
                            title={c.path}
                            className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <span
                              className={`w-5 text-center rounded text-[10px] font-bold shrink-0 ${
                                c.status === '??'
                                  ? 'text-emerald-300 bg-emerald-500/15'
                                  : c.status.includes('D')
                                    ? 'text-rose-300 bg-rose-500/15'
                                    : 'text-amber-300 bg-amber-500/15'
                              }`}
                            >
                              {c.status === '??' ? 'U' : c.worktreeStatus || c.status}
                            </span>
                            <span className="truncate">{c.path}</span>
                          </button>

                          {confirming ? (
                            <div className="flex items-center gap-1 shrink-0 font-sans">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleDiscard(c)}
                                className="rounded bg-rose-600 hover:bg-rose-500 px-1.5 py-0.5 text-[10px] text-white cursor-pointer"
                              >
                                确认撤回
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDiscardPath(null)}
                                className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300 cursor-pointer"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                              {onOpenFile && !c.status.includes('D') && (
                                <button
                                  type="button"
                                  onClick={() => onOpenFile(c.path)}
                                  title="在编辑器中打开"
                                  className="rounded p-0.5 text-zinc-400 hover:text-indigo-300 hover:bg-zinc-800 cursor-pointer"
                                >
                                  <FileCode2 className="w-3 h-3" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmDiscardPath(c.path)}
                                title="撤回此文件改动 (Discard)"
                                className="rounded p-0.5 text-zinc-400 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleStage(c.path)}
                                title="暂存此文件 (Stage)"
                                className="rounded p-0.5 text-zinc-400 hover:text-emerald-300 hover:bg-zinc-800 cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <UnifiedDiffText diff={gitData.diff || ''} />
            </>
          ) : (
            <div className="p-6 text-center space-y-2.5 text-xs text-zinc-500">
              <div>工作区干净，暂无未提交改动</div>
              {gitData.commits.length > 0 && (
                <button
                  type="button"
                  onClick={() => setGitSubTab('history')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/35 bg-indigo-600/15 hover:bg-indigo-600/25 px-3 py-1.5 text-xs text-indigo-200 transition-colors cursor-pointer"
                >
                  <History className="w-3.5 h-3.5" />
                  <span>查看最近 {gitData.commits.length} 条提交记录</span>
                </button>
              )}
            </div>
          )}
        </div>
      ) : gitSubTab === 'checkpoints' ? (
        /* CODE CHECKPOINTS SUB-TAB */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="px-3 py-2 border-b border-zinc-800/80 bg-zinc-900/30 flex items-center justify-between gap-2 text-xs shrink-0">
            <span className="text-zinc-400">每次提问自动创建快照，不污染 Git 提交</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCreateCheckpoint()}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer shrink-0"
            >
              <Plus className="w-3 h-3" /> 新建快照
            </button>
          </div>
          {checkpoints.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-zinc-500 space-y-1">
              <Bookmark className="w-5 h-5 text-zinc-600 mb-1" />
              <div>暂无代码检查点</div>
              <div className="text-[11px] text-zinc-600">
                发送对话指令时会自动记录，或点击右上角手动创建
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/70">
              {checkpoints.map((cp) => {
                const confirming = confirmCpId === cp.id;
                return (
                  <div key={cp.id} className="px-3 py-2.5 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300 shrink-0">
                          {cp.treeHash.slice(0, 7)}
                        </span>
                        {cp.isAutoBackup && (
                          <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-300 shrink-0">
                            自动备份
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                        {cp.createdAt.slice(11, 19)}
                      </span>
                    </div>
                    <div className="text-zinc-200 line-clamp-2 break-words">{cp.label}</div>
                    <div className="flex items-center justify-end gap-1.5">
                      {confirming ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRestoreCp(cp.id)}
                            className="rounded bg-amber-600 hover:bg-amber-500 px-2 py-0.5 text-[10px] font-medium text-white cursor-pointer"
                          >
                            确认回滚工作区
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCpId(null)}
                            className="rounded bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300 cursor-pointer"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmCpId(cp.id)}
                          className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 hover:border-amber-500/40 hover:text-amber-300 px-2 py-0.5 text-[11px] text-zinc-300 transition-colors cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>回滚到此快照</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : gitSubTab === 'worktrees' ? (
        /* GIT WORKTREES MULTI-AGENT SUB-TAB */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {wtDiffTarget ? (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="px-3 py-2 border-b border-zinc-800/80 bg-zinc-900/40 flex items-center justify-between gap-2 text-xs shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setWtDiffTarget(null);
                    setWtDiffDetail(null);
                  }}
                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-indigo-300 cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>返回列表</span>
                </button>
                <span className="font-mono text-[11px] text-indigo-300 truncate">
                  {wtDiffTarget.branch || '(detached)'} → {wtData?.mainBranch || 'main'}
                </span>
                {!wtDiffTarget.isMain && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const target = wtDiffTarget;
                      setWtDiffTarget(null);
                      setWtDiffDetail(null);
                      startMergeWorktree(target);
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/30 px-2 py-0.5 text-[10px] font-medium text-emerald-200 cursor-pointer shrink-0"
                  >
                    <GitMerge className="w-3 h-3" />
                    <span>合并</span>
                  </button>
                )}
              </div>

              {wtDiffLoading || !wtDiffDetail ? (
                <div className="flex-1 flex items-center justify-center gap-2 text-xs text-zinc-500">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>正在计算与主分支的差异…</span>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto">
                  <div className="p-3 border-b border-zinc-800 bg-zinc-900/30 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="rounded bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 font-mono text-indigo-200">
                        +{wtDiffDetail.commitsAhead.length} commits ahead
                      </span>
                      {wtDiffDetail.dirtyCount > 0 && (
                        <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 font-mono text-amber-300">
                          {wtDiffDetail.dirtyCount} 未提交改动
                        </span>
                      )}
                    </div>
                    {wtDiffDetail.commitsAhead.length > 0 && (
                      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-2 space-y-1 font-mono text-[10px] text-zinc-300">
                        {wtDiffDetail.commitsAhead.map((line, i) => (
                          <div key={i} className="truncate">
                            {line}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  {wtDiffDetail.diff ? (
                    <UnifiedDiffText diff={wtDiffDetail.diff} />
                  ) : (
                    <div className="p-6 text-center text-xs text-zinc-500">
                      与主分支 <code className="font-mono text-zinc-300">{wtDiffDetail.mainBranch}</code> 暂无代码差异
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {/* Quick Create Worktree Form */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleCreateWorktreeAndOpen(false);
                }}
                className="p-2.5 border-b border-zinc-800 bg-zinc-900/30 space-y-2 shrink-0 text-xs"
              >
                <div className="text-[11px] text-zinc-400 leading-snug">
                  创建隔离 Git Worktree 分支并行运行多个 Agent，完成后可审查 Diff 并安全合并回主分支
                  {wtData?.mainBranch && (
                    <code className="ml-1 text-indigo-300 font-mono">{wtData.mainBranch}</code>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newWtBranch}
                    onChange={(e) => setNewWtBranch(e.target.value)}
                    placeholder="新分支名，如 agent/refactor-api"
                    className="flex-1 min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    type="submit"
                    disabled={busy || !newWtBranch.trim()}
                    title="创建独立 Worktree 并在主区域打开新会话"
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-2.5 py-1.5 text-[11px] font-medium text-white cursor-pointer shrink-0"
                  >
                    <Plus className="w-3 h-3" />
                    <span>新建会话</span>
                  </button>
                  {onOpenWorktreeSession && (
                    <button
                      type="button"
                      disabled={busy || !newWtBranch.trim()}
                      onClick={() => void handleCreateWorktreeAndOpen(true)}
                      title="创建独立 Worktree 并直接在右侧分屏中打开"
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-600/15 hover:bg-indigo-600/25 disabled:opacity-40 px-2 py-1.5 text-[11px] font-medium text-indigo-200 cursor-pointer shrink-0"
                    >
                      <Columns2 className="w-3 h-3" />
                      <span>分屏</span>
                    </button>
                  )}
                </div>
              </form>

              {/* Worktree List */}
              {wtLoading && !wtData ? (
                <div className="flex-1 flex items-center justify-center gap-2 text-xs text-zinc-500">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>正在加载 Worktrees…</span>
                </div>
              ) : !wtData || wtData.worktrees.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-zinc-500 space-y-1">
                  <GitFork className="w-5 h-5 text-zinc-600 mb-1" />
                  <div>暂无 Worktree 记录</div>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/70">
                  {wtData.worktrees.map((wt) => {
                    const isCurrent = normalizeSlash(wt.path) === normalizeSlash(cwd);
                    const isMerging = mergeTarget?.path === wt.path;
                    const isRemoving = confirmRemoveWtPath === wt.path;
                    return (
                      <div key={wt.path} className="px-3 py-2.5 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                            <GitBranch className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                            <span className="font-mono font-medium text-zinc-100 truncate max-w-44">
                              {wt.branch || '(detached)'}
                            </span>
                            {wt.isMain && (
                              <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                Main
                              </span>
                            )}
                            {isCurrent && (
                              <span className="rounded bg-indigo-500/20 border border-indigo-500/35 px-1.5 py-0.5 text-[10px] text-indigo-200">
                                当前
                              </span>
                            )}
                            {!wt.isMain && wt.aheadCount > 0 && (
                              <span className="rounded bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                                +{wt.aheadCount}
                              </span>
                            )}
                            {wt.dirtyCount > 0 && (
                              <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                                {wt.dirtyCount} dirty
                              </span>
                            )}
                          </div>
                          {wt.head && (
                            <span className="font-mono text-[10px] text-zinc-500 shrink-0">
                              {wt.head.slice(0, 7)}
                            </span>
                          )}
                        </div>

                        <div
                          className="font-mono text-[10px] text-zinc-500 truncate"
                          title={wt.path}
                        >
                          {wt.path}
                        </div>

                        {/* Actions Row */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {onOpenWorktreeSession && (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void onOpenWorktreeSession(wt.path, false)}
                                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 hover:border-indigo-500/40 hover:text-indigo-200 px-2 py-0.5 text-[11px] text-zinc-300 transition-colors cursor-pointer"
                              >
                                <MessageSquare className="w-3 h-3" />
                                <span>开会话</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void onOpenWorktreeSession(wt.path, true)}
                                title="在右侧分屏中打开此 Worktree 会话"
                                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 hover:border-indigo-500/40 hover:text-indigo-200 px-2 py-0.5 text-[11px] text-zinc-300 transition-colors cursor-pointer"
                              >
                                <Columns2 className="w-3 h-3" />
                                <span>分屏</span>
                              </button>
                            </>
                          )}
                          {!wt.isMain && (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void openWorktreeDiff(wt)}
                                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 hover:border-indigo-500/40 hover:text-indigo-200 px-2 py-0.5 text-[11px] text-zinc-300 transition-colors cursor-pointer"
                              >
                                <FileDiff className="w-3 h-3" />
                                <span>Diff</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  isMerging ? setMergeTarget(null) : startMergeWorktree(wt)
                                }
                                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer ${
                                  isMerging
                                    ? 'border-emerald-500/50 bg-emerald-600/20 text-emerald-200'
                                    : 'border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300'
                                }`}
                              >
                                <GitMerge className="w-3 h-3" />
                                <span>合并回主分支</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setMergeTarget(null);
                                  setConfirmRemoveWtPath(isRemoving ? null : wt.path);
                                  setRemoveDeleteBranch(true);
                                }}
                                title="删除此 Worktree"
                                className="ml-auto rounded-md p-1 text-zinc-500 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>

                        {/* Inline Merge Confirmation Panel */}
                        {isMerging && (
                          <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/20 p-2.5 space-y-2">
                            <div className="text-[11px] font-medium text-emerald-200">
                              合并 <code className="font-mono">{wt.branch}</code> →{' '}
                              <code className="font-mono">{wtData.mainBranch}</code>
                            </div>
                            {wt.dirtyCount > 0 && (
                              <div className="space-y-1.5">
                                <label className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={mergeAutoCommit}
                                    onChange={(e) => setMergeAutoCommit(e.target.checked)}
                                    className="accent-emerald-500"
                                  />
                                  <span>合并前自动提交 {wt.dirtyCount} 处未提交改动</span>
                                </label>
                                {mergeAutoCommit && (
                                  <input
                                    type="text"
                                    value={mergeCommitMsg}
                                    onChange={(e) => setMergeCommitMsg(e.target.value)}
                                    className="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-100 focus:outline-none focus:border-emerald-500"
                                  />
                                )}
                              </div>
                            )}
                            <label className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={mergeRemoveAfter}
                                onChange={(e) => setMergeRemoveAfter(e.target.checked)}
                                className="accent-emerald-500"
                              />
                              <span>合并后自动删除 Worktree 与临时分支</span>
                            </label>
                            <div className="flex items-center justify-end gap-1.5 pt-0.5">
                              <button
                                type="button"
                                onClick={() => setMergeTarget(null)}
                                className="rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-300 cursor-pointer"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleConfirmMergeWorktree()}
                                className="rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
                              >
                                确认合并
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Inline Remove Confirmation Panel */}
                        {isRemoving && (
                          <div className="rounded-lg border border-rose-500/35 bg-rose-950/20 p-2.5 space-y-2">
                            <div className="text-[11px] text-rose-200">
                              确认移除此 Worktree 目录？
                              {wt.dirtyCount > 0 && (
                                <span className="text-amber-300 ml-1">
                                  （包含 {wt.dirtyCount} 处未提交改动，将强制移除）
                                </span>
                              )}
                            </div>
                            {wt.branch && (
                              <label className="flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={removeDeleteBranch}
                                  onChange={(e) => setRemoveDeleteBranch(e.target.checked)}
                                  className="accent-rose-500"
                                />
                                <span>同时删除本地分支 {wt.branch}</span>
                              </label>
                            )}
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveWtPath(null)}
                                className="rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-300 cursor-pointer"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleConfirmRemoveWorktree(wt)}
                                className="rounded bg-rose-600 hover:bg-rose-500 disabled:opacity-40 px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
                              >
                                确认删除
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        /* COMMIT HISTORY SUB-TAB */
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {selectedCommitHash ? (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <div className="px-3 py-2 border-b border-zinc-800/80 bg-zinc-900/40 flex items-center justify-between gap-2 text-xs shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCommitHash(null);
                    setCommitDetail(null);
                  }}
                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-indigo-300 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>返回提交列表</span>
                </button>
                <span className="font-mono text-[11px] text-indigo-300">
                  {commitDetail?.shortHash || selectedCommitHash.slice(0, 7)}
                </span>
              </div>

              {commitLoading || !commitDetail ? (
                <div className="flex-1 flex items-center justify-center gap-2 text-xs text-zinc-500">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>正在加载提交详情…</span>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto">
                  <div className="p-3 border-b border-zinc-800 space-y-2 bg-zinc-900/30 text-xs">
                    <div className="font-semibold text-zinc-100 leading-snug break-words">
                      {commitDetail.subject}
                    </div>
                    {commitDetail.body && (
                      <pre className="text-[11px] text-zinc-400 whitespace-pre-wrap font-sans leading-relaxed">
                        {commitDetail.body}
                      </pre>
                    )}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
                      <span>{commitDetail.author}</span>
                      <span className="text-zinc-600">·</span>
                      <span title={commitDetail.dateIso}>{commitDetail.relativeDate}</span>
                      <span className="text-zinc-600">·</span>
                      <span className="font-mono text-zinc-500">{commitDetail.shortHash}</span>
                    </div>
                    {commitDetail.refs.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {commitDetail.refs.map((ref) => (
                          <span
                            key={ref}
                            className="rounded bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 text-[10px] font-mono text-indigo-300"
                          >
                            {ref}
                          </span>
                        ))}
                      </div>
                    )}
                    {commitDetail.stat && (
                      <pre className="rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-[10px] font-mono text-zinc-400 overflow-x-auto whitespace-pre">
                        {commitDetail.stat}
                      </pre>
                    )}
                  </div>
                  <UnifiedDiffText diff={commitDetail.diff || ''} />
                </div>
              )}
            </div>
          ) : gitData.commits.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-zinc-500 space-y-1">
              <GitCommitHorizontal className="w-5 h-5 text-zinc-600 mb-1" />
              <div>暂无提交记录</div>
              <div className="text-[11px] text-zinc-600">当前分支尚未创建首次 Commit</div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/70">
              {gitData.commits.map((c) => (
                <button
                  key={c.hash}
                  type="button"
                  onClick={() => void openCommit(c.hash)}
                  className="w-full px-3 py-2.5 text-left hover:bg-zinc-900/70 transition-colors cursor-pointer space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300 shrink-0">
                        {c.shortHash}
                      </span>
                      {c.refs.slice(0, 2).map((ref) => (
                        <span
                          key={ref}
                          className="rounded bg-indigo-500/15 border border-indigo-500/30 px-1.5 py-0.5 font-mono text-[10px] text-indigo-200 truncate max-w-40"
                        >
                          {ref}
                        </span>
                      ))}
                    </div>
                    <span
                      title={c.dateIso}
                      className="text-[10px] text-zinc-500 whitespace-nowrap shrink-0"
                    >
                      {c.relativeDate}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-200 leading-snug line-clamp-2 break-words">
                    {c.subject}
                  </div>
                  <div className="text-[10px] text-zinc-500 truncate">{c.author}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
