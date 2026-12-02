import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSuite, initGitRepo, launchChrome, PROJECT_ROOT, startIsolatedServer } from './helpers.mjs';

export async function runChromeE2eSuite(port = 3795, debugPort = 9241) {
  const suite = createSuite('05. Headless Chrome E2E (F5 Persist, openDir Reuse, Editor Guards & Dual-Theme UI)');
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-qa-e2e-'));
  const repo = path.join(rootParent, 'e2e workspace');
  const stateDir = path.join(rootParent, 'state');
  const shotDir = path.join(PROJECT_ROOT, 'scripts/qa/.artifacts');
  fs.mkdirSync(shotDir, { recursive: true });

  initGitRepo(repo, {
    'package.json': JSON.stringify(
      {
        name: 'e2e-sandbox',
        scripts: { dev: 'echo dev', build: 'echo build', test: 'echo test' },
      },
      null,
      2,
    ),
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'src/app.ts': [
      'export const APP_TITLE = "Antigravity E2E Marker";',
      'export function sum(a: number, b: number): number {',
      '  return a + b;',
      '}',
      '',
    ].join('\n'),
    'README.md': '# E2E Sandbox\nInitial text.\n',
  });

  // Create staged + unstaged edits so Git Split Diff has rich content
  fs.writeFileSync(path.join(repo, 'README.md'), '# E2E Sandbox\nStaged change.\n', 'utf8');
  const srv = await startIsolatedServer({ port, cwd: repo, stateDir });
  await fetch(`${srv.base}/api/workspace/git/stage`, {
    method: 'POST',
    headers: srv.headers,
    body: JSON.stringify({ cwd: repo, file: 'README.md' }),
  });
  fs.writeFileSync(
    path.join(repo, 'src/app.ts'),
    [
      'export const APP_TITLE = "Antigravity E2E Marker Updated";',
      'export function sum(a: number, b: number): number {',
      '  return a + b;',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );

  let chrome = null;
  let createdSid = '';
  try {
    chrome = await launchChrome(srv.base, debugPort);
    await new Promise((r) => setTimeout(r, 1500));

    // Create a session via UI button "New Session"
    await chrome.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('New Session'));
      if (btn) btn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 1500));

    // M1-02 & M1-06: Switch Model in TopBar dropdown -> F5 Reload -> Verify SAME session & SAME model persist!
    const switched = await chrome.evalJs(`(() => {
      const saved = JSON.parse(localStorage.getItem('agy_last_selected_session_v1') || 'null');
      const labels = Array.from(document.querySelectorAll('label'));
      const modelLabel = labels.find(l => l.innerText.toLowerCase().includes('model'));
      const sel = modelLabel ? modelLabel.querySelector('select') : null;
      if (!sel || sel.options.length < 2) return { sid: saved?.sessionId || '', changedTo: null };
      const alt = Array.from(sel.options).find(o => o.value !== sel.value);
      if (!alt) return { sid: saved?.sessionId || '', changedTo: null };
      sel.value = alt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return { sid: saved?.sessionId || '', changedTo: alt.value };
    })()`);
    createdSid = switched?.sid || '';
    await new Promise((r) => setTimeout(r, 900));

    // Reload browser page (F5)!
    await chrome.send('Page.reload', { ignoreCache: false });
    await new Promise((r) => setTimeout(r, 1800));

    const afterReload = await chrome.evalJs(`(() => {
      const saved = JSON.parse(localStorage.getItem('agy_last_selected_session_v1') || 'null');
      const labels = Array.from(document.querySelectorAll('label'));
      const modelLabel = labels.find(l => l.innerText.toLowerCase().includes('model'));
      const sel = modelLabel ? modelLabel.querySelector('select') : null;
      return {
        sid: saved?.sessionId || '',
        hasComposer: Boolean(document.querySelector('textarea')),
        modelVal: sel ? sel.value : null,
      };
    })()`);
    suite.assert(
      'M1-02',
      'Browser reload (F5) preserves active session AND user-selected model',
      afterReload.hasComposer &&
        afterReload.sid === switched.sid &&
        (!switched.changedTo || afterReload.modelVal === switched.changedTo),
      `sid=${afterReload.sid.slice(0, 8)}, model=${afterReload.modelVal}/${switched.changedTo}`,
    );

    // M2-06: Navigating to `/?openDir=<sameRepo>` reuses existing active session instead of duplicating
    await chrome.send('Page.navigate', { url: `${srv.base}/?openDir=${encodeURIComponent(repo)}` });
    await new Promise((r) => setTimeout(r, 1600));
    const afterOpenDir = await chrome.evalJs(`(() => {
      const saved = JSON.parse(localStorage.getItem('agy_last_selected_session_v1') || 'null');
      return { sid: saved?.sessionId || '', url: window.location.search };
    })()`);
    suite.assert(
      'M2-06',
      'Re-opening same directory via ?openDir= reuses existing active session cleanly',
      afterOpenDir.sid === switched.sid && afterOpenDir.url === '',
      `sid=${afterOpenDir.sid.slice(0, 8)}`,
    );

    // M7-06: Global Search -> click match -> opens CodeMirror 6 at line 1
    await chrome.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(b => (b.title || '').includes('Search'));
      if (btn) btn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    await chrome.evalJs(`(() => {
      const inp = document.querySelector('input[placeholder*="全局搜索"]');
      if (inp) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(inp, 'Antigravity E2E Marker');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await new Promise((r) => setTimeout(r, 600));
    await chrome.evalJs(`(() => {
      const btn = Array.from(document.querySelectorAll('aside button')).find(b => b.innerText.includes('Antigravity E2E Marker'));
      if (btn) btn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 600));
    const cmOpened = await chrome.evalJs(`Boolean(document.querySelector('.cm-editor')) && document.body.innerText.includes('src/app.ts')`);
    suite.assert('M7-06', 'Global Search match opens CodeMirror 6 editor cleanly', cmOpened);

    // M7-03: Unsaved close guard (edit in CM -> click tab close × -> confirmation banner appears!)
    await chrome.evalJs(`(() => {
      const cmContent = document.querySelector('.cm-content');
      if (cmContent) {
        cmContent.focus();
        document.execCommand('insertText', false, '// unsaved edit\\n');
      }
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    await chrome.evalJs(`(() => {
      const tabDiv = Array.from(document.querySelectorAll('aside div')).find(d => d.getAttribute('title') === 'src/app.ts');
      const closeBtn = tabDiv ? tabDiv.querySelector('button') : null;
      if (closeBtn) closeBtn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    const guardVisible = await chrome.evalJs(`document.body.innerText.includes('当前文件有未保存的更改')`);
    suite.assert('M7-03', 'Unsaved editor tab shows close confirmation banner instead of silent loss', guardVisible);
    // Cancel close and revert
    await chrome.evalJs(`(() => {
      const discardBtn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === '放弃关闭');
      if (discardBtn) discardBtn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 200));

    // M5-07 & M8-05: Git Split Diff + Terminal Scripts + Dark 1440px visual check
    await chrome.evalJs(`(() => {
      const gitBtn = Array.from(document.querySelectorAll('button')).find(b => b.title === 'Git');
      if (gitBtn) gitBtn.click();
      const termBtn = Array.from(document.querySelectorAll('button')).find(b => (b.title || '').includes('内置终端'));
      if (termBtn) termBtn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 800));
    await chrome.evalJs(`(() => {
      const splitBtn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === 'Split');
      if (splitBtn) splitBtn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 300));
    await chrome.screenshot(path.join(shotDir, 'qa_01_dark_1440.png'));

    // M1-08 & M10-04: Switch to Light Theme, reload (verify Light persists!), check 1024px & 1440px TopBar overflow
    await chrome.evalJs(`(() => {
      const themeBtn = Array.from(document.querySelectorAll('button')).find(b => (b.title || '').includes('切换外观主题'));
      if (themeBtn) themeBtn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 400));
    await chrome.screenshot(path.join(shotDir, 'qa_02_light_1440.png'));

    const tb1440 = await chrome.evalJs(`(() => {
      const h = document.querySelector('header');
      return h ? { sw: h.scrollWidth, cw: h.clientWidth, theme: document.documentElement.dataset.theme } : null;
    })()`);

    await chrome.setViewport(1024, 768);
    await new Promise((r) => setTimeout(r, 400));
    const tb1024 = await chrome.evalJs(`(() => {
      const h = document.querySelector('header');
      return h ? { sw: h.scrollWidth, cw: h.clientWidth } : null;
    })()`);
    await chrome.screenshot(path.join(shotDir, 'qa_03_light_1024.png'));

    suite.assert(
      'M10-04',
      'TopBar zero overflow at 1440px & 1024px and Light Theme renders cleanly',
      tb1440 && tb1440.theme === 'light' && tb1440.sw <= tb1440.cw && tb1024 && tb1024.sw <= tb1024.cw,
      `1440=${JSON.stringify(tb1440)}, 1024=${JSON.stringify(tb1024)}`,
    );

    // Reload page and confirm Light Theme persisted
    await chrome.send('Page.reload', { ignoreCache: false });
    await new Promise((r) => setTimeout(r, 1500));
    const themeAfterF5 = await chrome.evalJs(`document.documentElement.dataset.theme`);
    suite.assert('M1-08', 'Light theme persists across page reload (F5)', themeAfterF5 === 'light', `theme=${themeAfterF5}`);

    suite.assert('M10-ERR', 'Zero Chrome console errors', chrome.consoleErrors.length === 0, JSON.stringify(chrome.consoleErrors));
    suite.assert('M10-EXC', 'Zero Chrome uncaught exceptions', chrome.exceptions.length === 0, JSON.stringify(chrome.exceptions));
    suite.assert('M10-NET', 'Zero Chrome failed HTTP requests (>=400)', chrome.failedReqs.length === 0, JSON.stringify(chrome.failedReqs));

    // Close created test session cleanly
    if (createdSid) {
      await fetch(`${srv.base}/api/sessions/${createdSid}`, { method: 'DELETE', headers: srv.headers });
    }
  } finally {
    if (chrome) await chrome.close();
    await srv.stop();
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
  return suite.getSummary();
}
