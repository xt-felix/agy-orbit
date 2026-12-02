import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  GitWorktreeDiffResult,
  GitWorktreeItem,
  GitWorktreeListResult,
} from '@agy-client/shared';
import { getStateDir } from './preferences-service.js';
import { normalizeFsPath, recordRecentWorkspace } from './workspace-service.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[], timeout = 15_000): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
    });
    return (stdout || stderr || '').trim();
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    throw new Error((e.stderr || e.stdout || e.message || 'Git worktree command failed').trim());
  }
}

async function resolveRepoRoot(rootCwd: string): Promise<string | null> {
  const cwd = normalizeFsPath(rootCwd);
  try {
    const out = await runGit(cwd, ['rev-parse', '--show-toplevel'], 4000);
    return out || null;
  } catch {
    return null;
  }
}

interface RawWorktreeEntry {
  path: string;
  head: string;
  branch: string | null;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

function parseWorktreePorcelain(output: string): RawWorktreeEntry[] {
  const blocks = output.split(/\r?\n\r?\n/);
  const list: RawWorktreeEntry[] = [];

  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    let wtPath = '';
    let head = '';
    let branch: string | null = null;
    let detached = false;
    let locked = false;
    let prunable = false;

    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        wtPath = line.slice('worktree '.length).trim();
      } else if (line.startsWith('HEAD ')) {
        head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        branch = ref.replace(/^refs\/heads\//, '');
      } else if (line === 'detached') {
        detached = true;
      } else if (line === 'locked' || line.startsWith('locked ')) {
        locked = true;
      } else if (line === 'prunable' || line.startsWith('prunable ')) {
        prunable = true;
      }
    }

    if (wtPath) {
      list.push({ path: wtPath, head, branch, detached, locked, prunable });
    }
  }

  return list;
}

async function countDirtyFiles(dir: string): Promise<number> {
  if (!fsSync.existsSync(dir)) return 0;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z'],
      { cwd: dir, timeout: 4000, maxBuffer: 2 * 1024 * 1024 },
    );
    const tokens = stdout.split('\0');
    let count = 0;
    for (let i = 0; i < tokens.length; i++) {
      const rec = tokens[i];
      if (!rec || rec.length < 4) continue;
      count++;
      if (rec[0] === 'R' || rec[0] === 'C' || rec[1] === 'R' || rec[1] === 'C') {
        i++;
      }
    }
    return count;
  } catch {
    return 0;
  }
}

async function countAheadCommits(mainDir: string, baseBranch: string, targetBranch: string | null): Promise<number> {
  if (!baseBranch || !targetBranch || baseBranch === targetBranch) return 0;
  try {
    const out = await runGit(mainDir, ['rev-list', '--count', `${baseBranch}..${targetBranch}`], 3000);
    const n = Number(out);
    return Number.isNaN(n) ? 0 : n;
  } catch {
    return 0;
  }
}

export async function listWorktrees(rootCwd: string): Promise<GitWorktreeListResult> {
  const repoRoot = await resolveRepoRoot(rootCwd);
  if (!repoRoot) {
    return { isGitRepo: false, repoRoot: '', mainBranch: '', worktrees: [] };
  }

  const porcelain = await runGit(repoRoot, ['worktree', 'list', '--porcelain'], 5000);
  const rawEntries = parseWorktreePorcelain(porcelain);
  const mainEntry = rawEntries[0];
  const mainDir = mainEntry?.path || repoRoot;
  const mainBranch = mainEntry?.branch || 'HEAD';

  const worktrees: GitWorktreeItem[] = await Promise.all(
    rawEntries.map(async (entry, idx) => {
      const isMain = idx === 0;
      const [dirtyCount, aheadCount] = await Promise.all([
        countDirtyFiles(entry.path),
        isMain ? Promise.resolve(0) : countAheadCommits(mainDir, mainBranch, entry.branch),
      ]);
      return {
        ...entry,
        isMain,
        dirtyCount,
        aheadCount,
      };
    }),
  );

  return {
    isGitRepo: true,
    repoRoot: mainDir,
    mainBranch,
    worktrees,
  };
}

export async function createWorktree(
  rootCwd: string,
  opts: { branchName: string; baseRef?: string },
): Promise<{ worktree: GitWorktreeItem; list: GitWorktreeListResult }> {
  const branchName = (opts.branchName || '').trim();
  if (!branchName || branchName.startsWith('-')) {
    throw new Error('请输入有效的分支名称');
  }

  const repoRoot = await resolveRepoRoot(rootCwd);
  if (!repoRoot) {
    throw new Error('当前目录不是 Git 仓库，无法创建 Worktree');
  }

  // Validate branch name strictly via git
  await runGit(repoRoot, ['check-ref-format', '--branch', branchName], 3000);

  // Verify repository has at least one commit
  try {
    await runGit(repoRoot, ['rev-parse', '--verify', 'HEAD'], 3000);
  } catch {
    throw new Error('当前仓库尚未有首次 Commit，请先执行一次提交后再创建隔离 Worktree');
  }

  const currentList = await listWorktrees(repoRoot);
  if (currentList.worktrees.some((w) => w.branch === branchName)) {
    throw new Error(`分支 "${branchName}" 已在其他 Worktree 中检出，请换一个分支名`);
  }

  const baseRef = (opts.baseRef || '').trim();
  if (baseRef) {
    if (baseRef.startsWith('-')) throw new Error('无效的基准分支/提交');
    await runGit(repoRoot, ['rev-parse', '--verify', `${baseRef}^{commit}`], 3000);
  }

  // Determine isolated worktree target directory under `<stateDir>/worktrees/<repo>-<hash>/<branch>-<rand>`
  const mainRoot = currentList.repoRoot || repoRoot;
  const repoSlug = (path.basename(mainRoot) || 'repo').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 32);
  const repoHash = crypto.createHash('sha1').update(mainRoot).digest('hex').slice(0, 8);
  const branchSlug = branchName.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 40);
  const suffix = crypto.randomBytes(3).toString('hex');
  const wtBaseDir = path.join(getStateDir(), 'worktrees', `${repoSlug}-${repoHash}`);
  await fs.mkdir(wtBaseDir, { recursive: true });
  const targetDir = path.join(wtBaseDir, `${branchSlug}-${suffix}`);

  // Check if local branch already exists
  let branchExists = false;
  try {
    await runGit(mainRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], 3000);
    branchExists = true;
  } catch {
    branchExists = false;
  }

  if (branchExists) {
    await runGit(mainRoot, ['worktree', 'add', targetDir, branchName], 20_000);
  } else {
    const args = ['worktree', 'add', '-b', branchName, targetDir];
    if (baseRef) args.push(baseRef);
    await runGit(mainRoot, args, 20_000);
  }

  const realTarget = await fs.realpath(targetDir).catch(() => targetDir);
  await recordRecentWorkspace(realTarget);

  const nextList = await listWorktrees(mainRoot);
  const created =
    nextList.worktrees.find((w) => w.path === realTarget || w.path === targetDir || w.branch === branchName) || {
      path: realTarget,
      head: '',
      branch: branchName,
      detached: false,
      isMain: false,
      locked: false,
      prunable: false,
      dirtyCount: 0,
      aheadCount: 0,
    };

  return { worktree: created, list: nextList };
}

async function resolveRegisteredWorktree(
  rootCwd: string,
  worktreePath: string,
): Promise<{ list: GitWorktreeListResult; target: GitWorktreeItem }> {
  const list = await listWorktrees(rootCwd);
  if (!list.isGitRepo) throw new Error('Not a Git repository');
  const normTarget = normalizeFsPath(worktreePath);
  const realTarget = await fs.realpath(normTarget).catch(() => normTarget);

  const target = list.worktrees.find((w) => {
    const wp = normalizeFsPath(w.path);
    return wp === normTarget || wp === realTarget;
  });
  if (!target) {
    throw new Error(`Worktree not registered in this repository: ${worktreePath}`);
  }
  return { list, target };
}

export async function getWorktreeDiff(
  rootCwd: string,
  worktreePath: string,
): Promise<GitWorktreeDiffResult> {
  const { list, target } = await resolveRegisteredWorktree(rootCwd, worktreePath);
  const wtDir = target.path;
  const mainBranch = list.mainBranch;
  const worktreeBranch = target.branch || target.head.slice(0, 7);

  let commitsAhead: string[] = [];
  let committedDiff = '';
  if (!target.isMain && mainBranch && mainBranch !== 'HEAD') {
    try {
      const logOut = await runGit(wtDir, ['log', '--oneline', `${mainBranch}..HEAD`], 4000);
      commitsAhead = logOut ? logOut.split(/\r?\n/).filter(Boolean) : [];
      committedDiff = await runGit(
        wtDir,
        ['-c', 'core.quotepath=false', 'diff', '--no-color', `${mainBranch}...HEAD`],
        8000,
      );
    } catch {
      // ignore if unrelated history
    }
  }

  let unstaged = '';
  let staged = '';
  try {
    unstaged = await runGit(wtDir, ['-c', 'core.quotepath=false', 'diff', '--no-color'], 6000);
    staged = await runGit(wtDir, ['-c', 'core.quotepath=false', 'diff', '--cached', '--no-color'], 6000);
  } catch {
    // ignore
  }

  const diffParts = [committedDiff, staged, unstaged].filter(Boolean);
  const combined = diffParts.join('\n').slice(0, 300_000);

  return {
    mainBranch,
    worktreeBranch,
    commitsAhead,
    dirtyCount: target.dirtyCount,
    diff: combined,
  };
}

export async function mergeWorktreeIntoMain(
  rootCwd: string,
  worktreePath: string,
  opts?: { removeAfter?: boolean; autoCommitMessage?: string },
): Promise<{
  output: string;
  mergedBranch: string;
  targetBranch: string;
  removed: boolean;
  list: GitWorktreeListResult;
}> {
  const { list, target } = await resolveRegisteredWorktree(rootCwd, worktreePath);
  if (target.isMain) {
    throw new Error('不能将主工作区合并到自身');
  }
  if (!target.branch) {
    throw new Error('该 Worktree 处于 detached HEAD 状态，请先为其创建分支');
  }

  // Handle dirty changes inside the worktree
  const wtDirty = await countDirtyFiles(target.path);
  if (wtDirty > 0) {
    const autoMsg = (opts?.autoCommitMessage || '').trim();
    if (!autoMsg) {
      throw new Error(`Worktree "${target.branch}" 还有 ${wtDirty} 处未提交更改，请先提交或勾选合并前自动提交`);
    }
    await runGit(target.path, ['add', '-A'], 8000);
    await runGit(target.path, ['commit', '-m', autoMsg], 10_000);
  }

  // Ensure main worktree is clean before merging so we never corrupt user's uncommitted work
  const mainRoot = list.repoRoot;
  const mainDirty = await countDirtyFiles(mainRoot);
  if (mainDirty > 0) {
    throw new Error(`主工作区 (${list.mainBranch}) 当前有 ${mainDirty} 处未提交更改，请先提交或暂存后再合并`);
  }

  let output = '';
  try {
    output = await runGit(
      mainRoot,
      [
        'merge',
        '--no-ff',
        target.branch,
        '-m',
        `Merge worktree '${target.branch}' into ${list.mainBranch}`,
      ],
      15_000,
    );
  } catch (err) {
    // Roll back merge cleanly so main worktree is never left half-merged
    await runGit(mainRoot, ['merge', '--abort'], 5000).catch(() => {});
    throw new Error(
      `合并冲突（已自动中止并保持主分支干净）：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let removed = false;
  if (opts?.removeAfter) {
    await runGit(mainRoot, ['worktree', 'remove', target.path], 10_000);
    await runGit(mainRoot, ['worktree', 'prune'], 5000).catch(() => {});
    await runGit(mainRoot, ['branch', '-d', target.branch], 5000).catch(() => {});
    removed = true;
  }

  const nextList = await listWorktrees(mainRoot);
  return {
    output: output || `Merged ${target.branch} into ${list.mainBranch}`,
    mergedBranch: target.branch,
    targetBranch: list.mainBranch,
    removed,
    list: nextList,
  };
}

export async function removeWorktree(
  rootCwd: string,
  worktreePath: string,
  opts?: { force?: boolean; deleteBranch?: boolean },
): Promise<{
  removedPath: string;
  deletedBranch: string | null;
  list: GitWorktreeListResult;
}> {
  const { list, target } = await resolveRegisteredWorktree(rootCwd, worktreePath);
  if (target.isMain) {
    throw new Error('不能删除主工作区');
  }

  const mainRoot = list.repoRoot;
  const removeArgs = ['worktree', 'remove'];
  if (opts?.force) removeArgs.push('--force');
  removeArgs.push(target.path);
  await runGit(mainRoot, removeArgs, 15_000);
  await runGit(mainRoot, ['worktree', 'prune'], 5000).catch(() => {});

  let deletedBranch: string | null = null;
  if (opts?.deleteBranch && target.branch) {
    try {
      await runGit(mainRoot, ['branch', '-D', target.branch], 5000);
      deletedBranch = target.branch;
    } catch {
      // Non-fatal if branch already removed or checked out elsewhere
    }
  }

  const nextList = await listWorktrees(mainRoot);
  return {
    removedPath: target.path,
    deletedBranch,
    list: nextList,
  };
}
