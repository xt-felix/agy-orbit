import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSuite, initGitRepo, startIsolatedServer, WebSocket } from './helpers.mjs';

export async function runPtyAndAcpSuite(port = 3794) {
  const suite = createSuite('04. PTY Terminal, Package Scripts, Settings/MCP & Live ACP Flow');
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-qa-pty-'));
  const workspace = path.join(rootParent, 'pty 测试 dir');
  const stateDir = path.join(rootParent, 'state');

  initGitRepo(workspace, {
    'package.json': JSON.stringify({
      name: 'pty-qa',
      scripts: { dev: 'echo dev', build: 'echo build', test: 'echo test' },
    }),
    'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
    'src/index.ts': 'export const ok = true;\n',
  });

  const srv = await startIsolatedServer({ port, cwd: workspace, stateDir });
  try {
    // M8-02 & M8-04: PTY decodes %20 CWD, streams multibyte UTF-8 CJK+Emoji, handles resize & post-exit EPIPE
    const encodedDir = encodeURI(workspace);
    const ptyOut = await new Promise((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/ws/terminal?token=${encodeURIComponent(srv.token)}&cwd=${encodeURIComponent(encodedDir)}&cols=100&rows=24`,
      );
      let out = '';
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`PTY timeout; out=${out}`));
      }, 10_000);
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'resize', cols: 120, rows: 30 }));
        setTimeout(() => {
          ws.send(JSON.stringify({ type: 'input', data: 'pwd && echo "终端中文流🔥OK" && exit\n' }));
        }, 400);
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'output') out += msg.data;
        if (msg.type === 'exit') {
          // Deliberate EPIPE race test
          try {
            ws.send(JSON.stringify({ type: 'input', data: 'post-exit-write\n' }));
          } catch {}
          clearTimeout(timer);
          resolve(out);
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    const stillAlive = await fetch(`${srv.base}/api/status`, { headers: srv.headers }).then((r) => r.ok);
    suite.assert(
      'M8-02',
      'PTY decodes %20/CJK cwd, streams UTF-8 + emoji cleanly, survives post-exit EPIPE',
      ptyOut.includes('pty 测试 dir') && ptyOut.includes('终端中文流🔥OK') && stillAlive,
    );

    // M8-05 (API): package.json scripts detection
    const scripts = await fetch(`${srv.base}/api/workspace/scripts?cwd=${encodeURIComponent(workspace)}`, { headers: srv.headers }).then((r) => r.json());
    suite.assert(
      'M8-05',
      'Workspace scripts API detects pnpm and returns scripts',
      scripts.hasPackageJson && scripts.packageManager === 'pnpm' && scripts.scripts.length === 3,
    );

    // M9-01~03: Fast GET /api/settings (<300ms), non-object PUT 400, MCP validation 400
    const t0 = Date.now();
    const settingsRes = await fetch(`${srv.base}/api/settings`, { headers: srv.headers });
    const elapsed = Date.now() - t0;
    const badSettingsPut = await fetch(`${srv.base}/api/settings`, {
      method: 'PUT',
      headers: srv.headers,
      body: JSON.stringify({ settings: [1, 2, 3] }),
    });
    const badMcpAdd = await fetch(`${srv.base}/api/mcp`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ name: 'bad name!', type: 'stdio', commandOrUrl: 'echo' }),
    });
    suite.assert(
      'M9-01',
      'GET /api/settings responds fast (<300ms), rejects invalid settings PUT & MCP name',
      settingsRes.ok && elapsed < 300 && badSettingsPut.status === 400 && badMcpAdd.status === 400,
      `elapsed=${elapsed}ms`,
    );

    // M3-04 & M3-06: Live WS + Session Create + available_commands + Prompt + Cancel mid-turn + Close
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(srv.token)}`);
    const wsEvents = [];
    await new Promise((res, rej) => {
      ws.once('open', res);
      ws.once('error', rej);
    });
    ws.on('message', (raw) => {
      try {
        wsEvents.push(JSON.parse(raw.toString()));
      } catch {}
    });

    const created = await fetch(`${srv.base}/api/sessions`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: workspace }),
    }).then((r) => r.json());
    const sid = created.session.sessionId;

    // Empty prompt rejected with 400
    const emptyPrompt = await fetch(`${srv.base}/api/sessions/${sid}/prompt`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ text: '   ' }),
    });

    // Wait briefly for available_commands delta
    await new Promise((r) => setTimeout(r, 800));
    const gotCommands = wsEvents.some(
      (e) => e.type === 'session_delta' && e.sessionId === sid && e.delta?.kind === 'available_commands',
    );
    suite.assert(
      'M3-06',
      'Live ACP session receives available_commands via WS and blocks empty prompt',
      gotCommands && emptyPrompt.status === 400,
    );

    // Send prompt (auto-creates checkpoint!) and cancel mid-turn
    const promptRes = await fetch(`${srv.base}/api/sessions/${sid}/prompt`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ text: 'Write a very detailed 50-paragraph essay about compilers.' }),
    });
    await new Promise((r) => setTimeout(r, 350));
    const cancelRes = await fetch(`${srv.base}/api/sessions/${sid}/cancel`, {
      method: 'POST',
      headers: srv.headers,
    });
    // Wait up to 6s for isRunning=false delta
    let stopped = false;
    for (let i = 0; i < 30; i++) {
      if (
        wsEvents.some(
          (e) =>
            e.type === 'session_delta' &&
            e.sessionId === sid &&
            e.delta?.kind === 'meta' &&
            e.delta.isRunning === false,
        )
      ) {
        stopped = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    const cps = await fetch(`${srv.base}/api/checkpoints?sessionId=${encodeURIComponent(sid)}`, { headers: srv.headers }).then((r) => r.json());
    const closeRes = await fetch(`${srv.base}/api/sessions/${sid}`, { method: 'DELETE', headers: srv.headers });
    ws.close();

    suite.assert(
      'M3-04',
      'Prompt auto-creates checkpoint, cancel stops turn cleanly, and close succeeds',
      promptRes.ok && cancelRes.ok && stopped && cps.checkpoints.length >= 1 && closeRes.ok,
      `stopped=${stopped}, autoCheckpoints=${cps.checkpoints.length}`,
    );
  } finally {
    await srv.stop();
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
  return suite.getSummary();
}
