import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSuite, initGitRepo, launchChrome, PROJECT_ROOT, startIsolatedServer } from './helpers.mjs';

export async function runWorktreeApiSuite(port = 3796) {
  const suite = createSuite('06a. Git Worktree Multi-Agent Isolation & Safe Merge APIs');
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-qa-wt-'));
  const unbornRepo = path.join(rootParent, 'unborn repo');
  const repo = path.join(rootParent, 'wt repo');
  const stateDir = path.join(rootParent, 'state');

  initGitRepo(unbornRepo, {});
  initGitRepo(repo, {
    'README.md': '# Worktree Fixture\nBase line.\n',
    'src/math.ts': 'export const VERSION = 1;\nexport const add = (a: number, b: number) => a + b;\n',
  });

  const srv = await startIsolatedServer({ port, cwd: repo, stateDir });
  try {
    // WT-01: List initial worktrees (main only)
    const list0 = await fetch(
      `${srv.base}/api/workspace/worktrees?cwd=${encodeURIComponent(repo)}`,
      { headers: srv.headers },
    ).then((r) => r.json());
    suite.assert(
      'WT-01',
      'List worktrees returns main worktree metadata',
      list0.isGitRepo === true && list0.worktrees.length === 1 && list0.worktrees[0].isMain === true,
      `branch=${list0.mainBranch}, count=${list0.worktrees.length}`,
    );

    // WT-02: Creating worktree on unborn repo returns clean 400
    const unbornRes = await fetch(`${srv.base}/api/workspace/worktrees`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: unbornRepo, branchName: 'feat/unborn' }),
    });
    suite.assert(
      'WT-02',
      'Creating worktree on unborn repo returns 400 with clean message',
      unbornRes.status === 400,
      `status=${unbornRes.status}`,
    );

    // WT-03: Flag injection / invalid branch names blocked
    const badFlag = await fetch(`${srv.base}/api/workspace/worktrees`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: repo, branchName: '--orphan' }),
    });
    const badDots = await fetch(`${srv.base}/api/workspace/worktrees`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: repo, branchName: 'feat/..bad' }),
    });
    suite.assert(
      'WT-03',
      'Invalid and flag-like branch names are rejected (400)',
      badFlag.status === 400 && badDots.status === 400,
      `flag=${badFlag.status}, dots=${badDots.status}`,
    );

    // WT-04: Create isolated worktree feat/agent-a under isolated stateDir
    const createA = await fetch(`${srv.base}/api/workspace/worktrees`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: repo, branchName: 'feat/agent-a' }),
    }).then((r) => r.json());
    const wtAPath = createA.worktree?.path || '';
    const realStateDir = fs.realpathSync(stateDir);
    const realWtAPath = wtAPath && fs.existsSync(wtAPath) ? fs.realpathSync(wtAPath) : wtAPath;
    const insideStateDir = realWtAPath.startsWith(realStateDir);
    suite.assert(
      'WT-04',
      'Create worktree provisions isolated branch directory inside AGY_CLIENT_STATE_DIR',
      createA.ok === true &&
        Boolean(wtAPath) &&
        fs.existsSync(wtAPath) &&
        insideStateDir &&
        createA.list.worktrees.length === 2 &&
        createA.worktree.branch === 'feat/agent-a',
      `path=${wtAPath}`,
    );

    // WT-05: Duplicate branch name rejected
    const dupRes = await fetch(`${srv.base}/api/workspace/worktrees`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: repo, branchName: 'feat/agent-a' }),
    });
    suite.assert(
      'WT-05',
      'Creating duplicate worktree branch returns 400',
      dupRes.status === 400,
      `status=${dupRes.status}`,
    );

    // WT-06: Commit one file + leave one dirty file inside feat/agent-a, inspect list & diff
    fs.writeFileSync(path.join(wtAPath, 'src/featureA.ts'), 'export const featureA = "isolated";\n', 'utf8');
    execFileSync('git', ['add', 'src/featureA.ts'], { cwd: wtAPath, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: add featureA in worktree'], { cwd: wtAPath, stdio: 'ignore' });
    fs.writeFileSync(path.join(wtAPath, 'README.md'), '# Worktree Fixture\nBase line.\nWorktree dirty note.\n', 'utf8');

    const listA = await fetch(
      `${srv.base}/api/workspace/worktrees?cwd=${encodeURIComponent(repo)}`,
      { headers: srv.headers },
    ).then((r) => r.json());
    const itemA = listA.worktrees.find((w) => w.branch === 'feat/agent-a');
    const diffA = await fetch(
      `${srv.base}/api/workspace/worktrees/diff?cwd=${encodeURIComponent(repo)}&worktreePath=${encodeURIComponent(wtAPath)}`,
      { headers: srv.headers },
    ).then((r) => r.json());
    suite.assert(
      'WT-06',
      'Worktree status & diff accurately report ahead commits + uncommitted dirty changes',
      itemA?.aheadCount === 1 &&
        itemA?.dirtyCount === 1 &&
        diffA.commitsAhead.length === 1 &&
        diffA.dirtyCount === 1 &&
        diffA.diff.includes('featureA') &&
        diffA.diff.includes('Worktree dirty note.'),
      `ahead=${itemA?.aheadCount}, dirty=${itemA?.dirtyCount}, diffLen=${diffA.diff.length}`,
    );

    // WT-07: Merge conflict safety — automatic git merge --abort keeps main clean!
    const createConflict = await fetch(`${srv.base}/api/workspace/worktrees`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: repo, branchName: 'feat/conflict' }),
    }).then((r) => r.json());
    const wtConflictPath = createConflict.worktree.path;

    fs.writeFileSync(
      path.join(wtConflictPath, 'src/math.ts'),
      'export const VERSION = 999;\nexport const add = (a: number, b: number) => a + b;\n',
      'utf8',
    );
    execFileSync('git', ['add', 'src/math.ts'], { cwd: wtConflictPath, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: bump version to 999'], {
      cwd: wtConflictPath,
      stdio: 'ignore',
    });

    fs.writeFileSync(
      path.join(repo, 'src/math.ts'),
      'export const VERSION = 2;\nexport const add = (a: number, b: number) => a + b;\n',
      'utf8',
    );
    execFileSync('git', ['add', 'src/math.ts'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: bump version to 2 on main'], {
      cwd: repo,
      stdio: 'ignore',
    });

    const conflictMerge = await fetch(`${srv.base}/api/workspace/worktrees/merge`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: repo, worktreePath: wtConflictPath }),
    });
    const conflictBody = await conflictMerge.json();
    const mainPorcelain = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim();
    suite.assert(
      'WT-07',
      'Merge conflict returns 400 and auto-aborts merge so main stays completely clean',
      conflictMerge.status === 400 &&
        /冲突|conflict/i.test(conflictBody.error || '') &&
        mainPorcelain === '',
      `status=${conflictMerge.status}, mainStatus="${mainPorcelain}"`,
    );

    // WT-08: Refuse deleting main worktree; cleanly delete feat/conflict + branch
    const delMain = await fetch(`${srv.base}/api/workspace/worktrees`, {
      method: 'DELETE',
      headers: srv.headers,
      body: JSON.stringify({ cwd: repo, worktreePath: list0.worktrees[0].path }),
    });
    const delConflict = await fetch(`${srv.base}/api/workspace/worktrees`, {
      method: 'DELETE',
      headers: srv.headers,
      body: JSON.stringify({ cwd: repo, worktreePath: wtConflictPath, deleteBranch: true }),
    }).then((r) => r.json());
    suite.assert(
      'WT-08',
      'Main worktree deletion blocked (400); secondary worktree + branch deleted cleanly',
      delMain.status === 400 &&
        delConflict.ok === true &&
        delConflict.deletedBranch === 'feat/conflict' &&
        !fs.existsSync(wtConflictPath),
      `delMain=${delMain.status}, deletedBranch=${delConflict.deletedBranch}`,
    );

    // WT-09: Clean merge of feat/agent-a with autoCommitMessage + removeAfter: true
    const mergeA = await fetch(`${srv.base}/api/workspace/worktrees/merge`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({
        cwd: repo,
        worktreePath: wtAPath,
        autoCommitMessage: 'chore(worktree): auto commit readme update',
        removeAfter: true,
      }),
    }).then((r) => r.json());
    const mergedFeatureExists = fs.existsSync(path.join(repo, 'src/featureA.ts'));
    const mergedReadme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
    suite.assert(
      'WT-09',
      'Clean merge auto-commits dirty worktree, merges into main, and cleans up worktree + branch',
      mergeA.ok === true &&
        mergeA.mergedBranch === 'feat/agent-a' &&
        mergeA.removed === true &&
        mergedFeatureExists &&
        mergedReadme.includes('Worktree dirty note.') &&
        !fs.existsSync(wtAPath) &&
        mergeA.list.worktrees.length === 1,
      `removed=${mergeA.removed}, remaining=${mergeA.list.worktrees.length}`,
    );
  } finally {
    await srv.stop();
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
  return suite.getSummary();
}

export async function runWorktreeAndSplitChromeSuite(port = 3797, debugPort = 9242) {
  const suite = createSuite('06b. Chrome E2E: Git Worktree UI + Dual-Session Split Workbench');
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-qa-split-'));
  const repo = path.join(rootParent, 'split-workbench');
  const stateDir = path.join(rootParent, 'state');
  const shotDir = path.join(PROJECT_ROOT, 'scripts/qa/.artifacts');
  fs.mkdirSync(shotDir, { recursive: true });

  initGitRepo(repo, {
    'README.md': '# Split Workbench QA\nPrimary repo.\n',
    'src/index.ts': 'export const mainApp = "v2.0";\n',
  });

  const srv = await startIsolatedServer({ port, cwd: repo, stateDir });
  let chrome = null;
  const createdSessionIds = [];
  try {
    chrome = await launchChrome(srv.base, debugPort);
    await new Promise((r) => setTimeout(r, 1500));

    // Create primary session
    await chrome.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('New Session'));
      if (btn) btn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 1500));

    // Open Git drawer -> click Worktrees sub-tab
    await chrome.evalJs(`(() => {
      const gitBtn = Array.from(document.querySelectorAll('button')).find(b => b.title === 'Git');
      if (gitBtn) gitBtn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 600));
    await chrome.evalJs(`(() => {
      const wtTab = document.querySelector('[data-testid="git-subtab-worktrees"]');
      if (wtTab) wtTab.click();
    })()`);
    await new Promise((r) => setTimeout(r, 600));

    // Type branch name "agent/parallel-ui" and click "分屏" button to create Worktree & open in Right Split Pane!
    await chrome.evalJs(`(() => {
      const inp = document.querySelector('input[placeholder*="agent/refactor-api"]');
      if (inp) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'agent/parallel-ui');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await new Promise((r) => setTimeout(r, 250));
    await chrome.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('aside button')).find(
        b => (b.title || '').includes('创建独立 Worktree 并直接在右侧分屏中打开')
      );
      if (btn) btn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 2200));

    // WT-UI-01: Verify both primary & split panes are live with independent workspaces & composers
    const splitState = await chrome.evalJs(`(() => {
      const primary = document.querySelector('[data-testid="primary-session-pane"]');
      const secondary = document.querySelector('[data-testid="split-session-pane"]');
      const leftTa = primary ? primary.querySelector('textarea') : null;
      const rightTa = secondary ? secondary.querySelector('textarea') : null;
      const leftText = primary ? primary.innerText : '';
      const rightText = secondary ? secondary.innerText : '';
      return {
        hasPrimary: Boolean(primary),
        hasSecondary: Boolean(secondary),
        hasBothComposers: Boolean(leftTa && rightTa),
        leftHasMain: leftText.includes('split-workbench'),
        rightHasWorktree: rightText.includes('agent-parallel-ui') || rightText.includes('worktrees'),
        wtTabText: document.querySelector('[data-testid="git-subtab-worktrees"]')?.innerText || '',
      };
    })()`);
    suite.assert(
      'WT-UI-01',
      'Creating Worktree via GitPanel opens isolated branch session directly in Right Split Pane',
      splitState.hasPrimary &&
        splitState.hasSecondary &&
        splitState.hasBothComposers &&
        splitState.leftHasMain &&
        splitState.rightHasWorktree &&
        splitState.wtTabText.includes('(2)'),
      JSON.stringify(splitState),
    );

    // Screenshot 1: Worktree panel + Dual-Session Split View at 1440px
    await chrome.screenshot(path.join(shotDir, 'qa_04_worktree_split_1440.png'));

    // WT-UI-02: Verify completely isolated drafts in left vs right composers
    const draftIsolation = await chrome.evalJs(`(() => {
      const leftTa = document.querySelector('[data-testid="primary-session-pane"] textarea');
      const rightTa = document.querySelector('[data-testid="split-session-pane"] textarea');
      if (!leftTa || !rightTa) return null;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(leftTa, 'LEFT_AGENT_PROMPT');
      leftTa.dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(rightTa, 'RIGHT_WORKTREE_PROMPT');
      rightTa.dispatchEvent(new Event('input', { bubbles: true }));
      return { leftVal: leftTa.value, rightVal: rightTa.value };
    })()`);
    suite.assert(
      'WT-UI-02',
      'Left and right split composers maintain independent draft state',
      draftIsolation?.leftVal === 'LEFT_AGENT_PROMPT' &&
        draftIsolation?.rightVal === 'RIGHT_WORKTREE_PROMPT',
      JSON.stringify(draftIsolation),
    );

    // WT-UI-03: Check TopBar overflow at 1440px (drawer closed) and 1024px (drawer open)
    await chrome.evalJs(`(() => {
      const closeBtn = Array.from(document.querySelectorAll('aside button')).find(b => b.title === '关闭抽屉');
      if (closeBtn) closeBtn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    await chrome.screenshot(path.join(shotDir, 'qa_05_split_sessions_clean.png'));

    const tb1440 = await chrome.evalJs(`(() => {
      const h = document.querySelector('header');
      return h ? { sw: h.scrollWidth, cw: h.clientWidth } : null;
    })()`);

    await chrome.setViewport(1024, 768);
    await new Promise((r) => setTimeout(r, 350));
    const tb1024 = await chrome.evalJs(`(() => {
      const h = document.querySelector('header');
      return h ? { sw: h.scrollWidth, cw: h.clientWidth } : null;
    })()`);

    suite.assert(
      'WT-UI-03',
      'TopBar zero overflow in Split View at both 1440px and 1024px',
      tb1440 && tb1440.sw <= tb1440.cw && tb1024 && tb1024.sw <= tb1024.cw,
      `1440=${JSON.stringify(tb1440)}, 1024=${JSON.stringify(tb1024)}`,
    );

    // WT-UI-04: Toggle Split View off cleanly via TopBar button
    await chrome.evalJs(`(() => {
      const btn = document.querySelector('[data-testid="toggle-split-view"]');
      if (btn) btn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    const collapsed = await chrome.evalJs(`Boolean(document.querySelector('[data-testid="single-workbench"]')) && !document.querySelector('[data-testid="split-session-pane"]')`);
    suite.assert('WT-UI-04', 'TopBar Split toggle cleanly collapses back to single-session view', collapsed);

    suite.assert('WT-UI-ERR', 'Zero Chrome console errors', chrome.consoleErrors.length === 0, JSON.stringify(chrome.consoleErrors));
    suite.assert('WT-UI-EXC', 'Zero Chrome uncaught exceptions', chrome.exceptions.length === 0, JSON.stringify(chrome.exceptions));
    suite.assert('WT-UI-NET', 'Zero Chrome failed HTTP requests (>=400)', chrome.failedReqs.length === 0, JSON.stringify(chrome.failedReqs));

    // Close active sessions cleanly
    const sessionsRes = await fetch(`${srv.base}/api/sessions`, { headers: srv.headers }).then((r) => r.json());
    for (const s of sessionsRes.sessions || []) {
      if (s.isLoaded) createdSessionIds.push(s.sessionId);
    }
    for (const sid of createdSessionIds) {
      await fetch(`${srv.base}/api/sessions/${sid}`, { method: 'DELETE', headers: srv.headers });
    }
  } finally {
    if (chrome) await chrome.close();
    await srv.stop();
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
  return suite.getSummary();
}
