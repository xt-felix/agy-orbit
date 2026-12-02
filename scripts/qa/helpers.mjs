import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '../..');
export const SERVER_ENTRY = path.join(PROJECT_ROOT, 'packages/server/dist/index.js');

const require = createRequire(path.join(PROJECT_ROOT, 'packages/server/package.json'));
export const WebSocket = require('ws');

export function createSuite(suiteName) {
  const rows = [];
  console.log(`\n━━━ ${suiteName} ━━━`);
  return {
    assert(id, desc, cond, detail = '') {
      const pass = Boolean(cond);
      rows.push({ id, desc, pass, detail });
      console.log(`  ${pass ? 'PASS' : 'FAIL'} [${id}] ${desc}${detail ? ` — ${detail}` : ''}`);
      return pass;
    },
    getSummary() {
      const failed = rows.filter((r) => !r.pass);
      return { suiteName, total: rows.length, passed: rows.length - failed.length, failed };
    },
  };
}

export async function waitForHttp(url, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timeout waiting for ${url}`);
}

export function initGitRepo(dir, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'QA Bot'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'qa@example.com'], { cwd: dir, stdio: 'ignore' });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  if (Object.keys(files).length > 0) {
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: initial qa fixture'], { cwd: dir, stdio: 'ignore' });
  }
}

export async function startIsolatedServer({ port, cwd, stateDir, extraEnv = {} }) {
  fs.mkdirSync(stateDir, { recursive: true });
  const proc = spawn('node', ['--no-warnings=ExperimentalWarning', SERVER_ENTRY], {
    env: {
      ...process.env,
      AGY_CLIENT_PORT: String(port),
      AGY_CLIENT_CWD: cwd,
      AGY_CLIENT_STATE_DIR: stateDir,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  proc.stderr.on('data', (d) => {
    stderr += d.toString();
  });

  const base = `http://127.0.0.1:${port}`;
  await waitForHttp(`${base}/api/bootstrap`, 15_000);
  const boot = await fetch(`${base}/api/bootstrap`).then((r) => r.json());
  const token = boot.token;
  const headers = { 'x-agy-token': token, 'Content-Type': 'application/json' };

  // Wait for ACP connected & authenticated
  let status = boot.status;
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${base}/api/status`, { headers }).then((r) => r.json());
    status = res.status;
    if (status.connected && status.authenticated) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  return {
    base,
    port,
    token,
    headers,
    status,
    proc,
    getStderr: () => stderr,
    async stop() {
      if (proc.exitCode !== null) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { proc.kill('SIGKILL'); } catch {}
          resolve();
        }, 4000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        try { proc.kill('SIGTERM'); } catch { resolve(); }
      });
    },
  };
}

export async function launchChrome(url, debugPort = 9240) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-qa-chrome-'));
  const chromeProc = spawn(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      '--window-size=1440,900',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${userDataDir}`,
      url,
    ],
    { stdio: 'ignore' },
  );

  await waitForHttp(`http://127.0.0.1:${debugPort}/json/list`, 12_000);
  const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((t) => t.type === 'page');
  if (!pageTarget?.webSocketDebuggerUrl) {
    chromeProc.kill('SIGTERM');
    throw new Error('Could not attach to Headless Chrome page target');
  }

  const cdp = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    cdp.once('open', res);
    cdp.once('error', rej);
  });

  let seq = 1;
  const pending = new Map();
  const consoleErrors = [];
  const exceptions = [];
  const failedReqs = [];

  cdp.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(msg.params.exceptionDetails?.text || 'exception');
    } else if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400) {
      failedReqs.push(`${msg.params.response.status} ${msg.params.response.url}`);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      cdp.send(JSON.stringify({ id, method, params }));
    });

  await send('Runtime.enable');
  await send('Network.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });

  return {
    send,
    consoleErrors,
    exceptions,
    failedReqs,
    async evalJs(expression) {
      const res = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      return res.result?.value;
    },
    async screenshot(filePath) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const res = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
    },
    async setViewport(width, height) {
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 2,
        mobile: false,
      });
    },
    async close() {
      try { cdp.close(); } catch {}
      try { chromeProc.kill('SIGTERM'); } catch {}
      await new Promise((r) => setTimeout(r, 250));
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    },
  };
}
