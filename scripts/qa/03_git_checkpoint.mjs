import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSuite, initGitRepo, startIsolatedServer } from './helpers.mjs';

export async function runGitAndCheckpointSuite(port = 3793) {
  const suite = createSuite('03. Git Source Control (Read/Write/History) & Checkpoints');
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-qa-git-'));
  const unbornRepo = path.join(rootParent, 'unborn repo');
  const mainRepo = path.join(rootParent, 'main 中文 repo');
  const subDir = path.join(mainRepo, 'packages', 'sub');
  const nonGitDir = path.join(rootParent, 'plain-dir');
  const stateDir = path.join(rootParent, 'state');

  initGitRepo(unbornRepo, {});
  fs.writeFileSync(path.join(unbornRepo, '中文 文件.txt'), 'unborn line 1\n', 'utf8');

  initGitRepo(mainRepo, {
    'README.md': '# Main Repo\nLine 2\n',
    'src/core.ts': 'export const count = 1;\n',
    'packages/sub/中文 源码.ts': 'export const zh = "初始";\n',
  });
  fs.mkdirSync(nonGitDir, { recursive: true });

  const srv = await startIsolatedServer({ port, cwd: mainRepo, stateDir });
  try {
    // M5-05: Unborn repo (git init 0 commits) detected, stage + unborn unstage works
    const uSummary = await fetch(`${srv.base}/api/workspace/git-diff?cwd=${encodeURIComponent(unbornRepo)}`, { headers: srv.headers }).then((r) => r.json());
    const uStage = await fetch(`${srv.base}/api/workspace/git/stage`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: unbornRepo, file: '中文 文件.txt' }),
    }).then((r) => r.json());
    const uUnstage = await fetch(`${srv.base}/api/workspace/git/unstage`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: unbornRepo, file: '中文 文件.txt' }),
    }).then((r) => r.json());
    suite.assert(
      'M5-05',
      'Unborn git init repo supports status, CJK filename unescaped, stage & unborn unstage',
      uSummary.isGitRepo &&
        uSummary.commits.length === 0 &&
        uSummary.changes.some((c) => c.path === '中文 文件.txt') &&
        uStage.ok &&
        uStage.summary.changes.some((c) => c.path === '中文 文件.txt' && c.hasStaged) &&
        uUnstage.ok &&
        uUnstage.summary.changes.some((c) => c.path === '中文 文件.txt' && !c.hasStaged),
    );

    // M5-01: Same file with BOTH staged AND unstaged modifications
    fs.writeFileSync(path.join(mainRepo, 'src/core.ts'), 'export const count = 2;\n', 'utf8');
    await fetch(`${srv.base}/api/workspace/git/stage`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: mainRepo, file: 'src/core.ts' }),
    });
    fs.writeFileSync(path.join(mainRepo, 'src/core.ts'), 'export const count = 3;\n', 'utf8');
    const bothRes = await fetch(`${srv.base}/api/workspace/git-diff?cwd=${encodeURIComponent(mainRepo)}`, { headers: srv.headers }).then((r) => r.json());
    const stagedScope = await fetch(`${srv.base}/api/workspace/git-diff?cwd=${encodeURIComponent(mainRepo)}&file=src/core.ts&scope=staged`, { headers: srv.headers }).then((r) => r.json());
    const unstagedScope = await fetch(`${srv.base}/api/workspace/git-diff?cwd=${encodeURIComponent(mainRepo)}&file=src/core.ts&scope=unstaged`, { headers: srv.headers }).then((r) => r.json());
    const coreEntry = bothRes.changes.find((c) => c.path === 'src/core.ts');
    suite.assert(
      'M5-01',
      'Same file with staged + unstaged edits exposes both scopes accurately',
      Boolean(coreEntry?.hasStaged && coreEntry?.hasUnstaged) &&
        stagedScope.diff.includes('+export const count = 2;') &&
        unstagedScope.diff.includes('+export const count = 3;'),
    );

    // M5-02: Discard unstaged edit restores staged content; untracked discard deletes file
    fs.writeFileSync(path.join(mainRepo, 'temp_untracked.txt'), 'throwaway\n', 'utf8');
    await fetch(`${srv.base}/api/workspace/git/discard`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: mainRepo, file: 'src/core.ts', untracked: false }),
    });
    await fetch(`${srv.base}/api/workspace/git/discard`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: mainRepo, file: 'temp_untracked.txt', untracked: true }),
    });
    suite.assert(
      'M5-02',
      'Discard restores tracked file and deletes untracked file',
      fs.readFileSync(path.join(mainRepo, 'src/core.ts'), 'utf8').includes('count = 2') &&
        !fs.existsSync(path.join(mainRepo, 'temp_untracked.txt')),
    );

    // M5-03 & M5-07: Commit staged changes + Commit History + Commit Detail + injection guard
    const commitRes = await fetch(`${srv.base}/api/workspace/git/commit`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: mainRepo, message: 'feat(core): bump count to 2', stageAll: false }),
    }).then((r) => r.json());
    const topHash = commitRes.summary?.commits?.[0]?.hash;
    const detail = await fetch(`${srv.base}/api/workspace/git-commit?cwd=${encodeURIComponent(mainRepo)}&hash=${encodeURIComponent(topHash)}`, { headers: srv.headers }).then((r) => r.json());
    const badHash = await fetch(`${srv.base}/api/workspace/git-commit?cwd=${encodeURIComponent(mainRepo)}&hash=--version`, { headers: srv.headers });
    suite.assert(
      'M5-03',
      'Git commit creates history entry, commit detail returns diff, rejects bad hash',
      commitRes.ok &&
        commitRes.summary.commits.length === 2 &&
        detail.subject === 'feat(core): bump count to 2' &&
        detail.diff.includes('+export const count = 2;') &&
        badHash.status === 400,
    );

    // M5-04: Branch creation & switching + flag injection rejection
    const badBranch = await fetch(`${srv.base}/api/workspace/git/checkout`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: mainRepo, branch: '--orphan', create: true }),
    });
    const newBr = await fetch(`${srv.base}/api/workspace/git/checkout`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: mainRepo, branch: 'feat/qa-branch', create: true }),
    }).then((r) => r.json());
    suite.assert(
      'M5-04',
      'Branch create/checkout works and blocks flag injection (--orphan)',
      badBranch.status === 400 && newBr.ok && newBr.summary.branch === 'feat/qa-branch' && newBr.summary.branches.includes('feat/qa-branch'),
    );

    // M5-06: Subdirectory workspace + CJK rename parsing
    execFileSync('git', ['mv', 'packages/sub/中文 源码.ts', 'packages/sub/重命名 源码.ts'], { cwd: mainRepo });
    const subSum = await fetch(`${srv.base}/api/workspace/git-diff?cwd=${encodeURIComponent(subDir)}`, { headers: srv.headers }).then((r) => r.json());
    const ren = subSum.changes.find((c) => c.path === 'packages/sub/重命名 源码.ts');
    suite.assert(
      'M5-06',
      'Subdirectory repo parses CJK rename without quotes/octal escapes',
      subSum.isGitRepo && ren?.origPath === 'packages/sub/中文 源码.ts',
    );
    await fetch(`${srv.base}/api/workspace/git/commit`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: mainRepo, message: 'refactor: rename cjk file', stageAll: true }),
    });

    // M6-01~03: Non-invasive Checkpoints + Rollback (modify + add + delete) + Auto-backup Undo
    const cp = await fetch(`${srv.base}/api/checkpoints`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: mainRepo, sessionId: 'qa_cp_sess', label: 'before edits' }),
    }).then((r) => r.json());
    const cleanStatus = execFileSync('git', ['status', '--porcelain'], { cwd: mainRepo }).toString().trim();
    const cleanStash = execFileSync('git', ['stash', 'list'], { cwd: mainRepo }).toString().trim();
    suite.assert(
      'M6-01',
      'Checkpoint snapshot does not touch git index or stash',
      cp.ok && cleanStatus === '' && cleanStash === '',
    );

    // Mutate A, add B, delete C
    fs.writeFileSync(path.join(mainRepo, 'src/core.ts'), 'export const count = 999;\n', 'utf8');
    fs.writeFileSync(path.join(mainRepo, 'src/added.ts'), 'export const added = true;\n', 'utf8');
    fs.unlinkSync(path.join(mainRepo, 'README.md'));

    const rest = await fetch(`${srv.base}/api/checkpoints/${cp.checkpoint.id}/restore`, {
      method: 'POST',
      headers: srv.headers,
    }).then((r) => r.json());
    suite.assert(
      'M6-02',
      'Checkpoint rollback restores modified + deleted files and removes added files',
      rest.ok &&
        fs.readFileSync(path.join(mainRepo, 'src/core.ts'), 'utf8').includes('count = 2') &&
        fs.existsSync(path.join(mainRepo, 'README.md')) &&
        !fs.existsSync(path.join(mainRepo, 'src/added.ts')) &&
        Boolean(rest.backup?.isAutoBackup),
    );

    // Undo rollback via auto-backup
    const undo = await fetch(`${srv.base}/api/checkpoints/${rest.backup.id}/restore`, {
      method: 'POST',
      headers: srv.headers,
    }).then((r) => r.json());
    suite.assert(
      'M6-03',
      'Restoring pre-rollback auto-backup cleanly undoes rollback',
      undo.ok &&
        fs.readFileSync(path.join(mainRepo, 'src/core.ts'), 'utf8').includes('count = 999') &&
        fs.existsSync(path.join(mainRepo, 'src/added.ts')) &&
        !fs.existsSync(path.join(mainRepo, 'README.md')),
    );

    // M6-05: Non-Git directory rejects manual checkpoint cleanly with 400
    const nonGitCp = await fetch(`${srv.base}/api/checkpoints`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: nonGitDir, sessionId: 'qa_cp_sess', label: 'nope' }),
    });
    suite.assert('M6-05', 'Non-Git directory gracefully returns 400 for manual checkpoint', nonGitCp.status === 400);
  } finally {
    await srv.stop();
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
  return suite.getSummary();
}
