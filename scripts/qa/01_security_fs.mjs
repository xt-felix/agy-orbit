import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createSuite, startIsolatedServer, WebSocket } from './helpers.mjs';

function rawHttpGet({ port, reqPath, headers }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function probeWsStatus(url) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.on('open', () => {
      ws.close();
      resolve(101);
    });
    ws.on('error', () => resolve(-1));
  });
}

export async function runSecurityAndFsSuite(port = 3791) {
  const suite = createSuite('01. Security, Filesystem CRUD, Special Paths & Global Search');
  const rootParent = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-qa-sec-'));
  const workspace = path.join(rootParent, 'agy 测试 空间');
  const sibling = path.join(rootParent, 'agy 测试 空间2');
  const outside = path.join(rootParent, 'outside');
  const stateDir = path.join(rootParent, 'state');

  fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
  fs.mkdirSync(path.join(workspace, '.git'), { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  fs.writeFileSync(path.join(sibling, 'secret.txt'), 'sibling-secret');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(workspace, 'sym_file.txt'));
  fs.symlinkSync(outside, path.join(workspace, 'sym_dir'));
  fs.writeFileSync(path.join(workspace, 'src', '你好 世界.ts'), 'export const TAG = "QA_MAGIC_TOKEN";\nexport const tag = "qa_magic_token";\n');
  fs.writeFileSync(path.join(workspace, 'bin.dat'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  fs.writeFileSync(path.join(workspace, 'large.txt'), 'A'.repeat(600 * 1024));

  const srv = await startIsolatedServer({ port, cwd: workspace, stateDir });
  try {
    // M10-01: Network, Host, Origin, Cross-site bootstrap & WS token auth
    const badHost = await rawHttpGet({ port, reqPath: '/api/bootstrap', headers: { Host: 'evil.com' } });
    const badOrigin = await rawHttpGet({
      port,
      reqPath: '/api/bootstrap',
      headers: { Host: `127.0.0.1:${port}`, Origin: 'https://evil.com' },
    });
    const crossSite = await rawHttpGet({
      port,
      reqPath: '/api/bootstrap',
      headers: { Host: `127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site' },
    });
    const noToken = await fetch(`${srv.base}/api/status`);
    const wsNoTok = await probeWsStatus(`ws://127.0.0.1:${port}/ws?token=wrong`);
    const termNoTok = await probeWsStatus(`ws://127.0.0.1:${port}/ws/terminal?token=wrong`);
    suite.assert(
      'M10-01',
      'Host/Origin/Cross-site/Token guards block unauthorized HTTP & WS',
      badHost.status === 403 &&
        badOrigin.status === 403 &&
        crossSite.status === 403 &&
        noToken.status === 401 &&
        wsNoTok === 401 &&
        termNoTok === 401,
      `statuses=${badHost.status},${badOrigin.status},${crossSite.status},${noToken.status},${wsNoTok},${termNoTok}`,
    );

    // M10-02: Path traversal, sibling prefix, symlink read/write escape & .git protection
    const rTrav = await fetch(`${srv.base}/api/workspace/file?cwd=${encodeURIComponent(workspace)}&path=../../etc/hosts`, { headers: srv.headers });
    const rSib = await fetch(`${srv.base}/api/workspace/file?cwd=${encodeURIComponent(workspace)}&path=${encodeURIComponent('../agy 测试 空间2/secret.txt')}`, { headers: srv.headers });
    const rSym = await fetch(`${srv.base}/api/workspace/file?cwd=${encodeURIComponent(workspace)}&path=sym_file.txt`, { headers: srv.headers });
    const wSym = await fetch(`${srv.base}/api/workspace/file`, {
      method: 'PUT',
      headers: srv.headers,
      body: JSON.stringify({ cwd: workspace, path: 'sym_dir/pwn.txt', content: 'x' }),
    });
    const dGit = await fetch(`${srv.base}/api/workspace/entry?cwd=${encodeURIComponent(workspace)}&path=.git`, {
      method: 'DELETE',
      headers: srv.headers,
    });
    suite.assert(
      'M10-02',
      'Blocks path traversal, sibling escape, symlink read/write escape, and .git delete',
      rTrav.status === 400 && rSib.status === 400 && rSym.status === 400 && wSym.status === 400 && dGit.status === 400,
      `statuses=${rTrav.status},${rSib.status},${rSym.status},${wSym.status},${dGit.status}`,
    );

    // M10-03: Extreme file boundaries (binary, >512KB truncation, >5MB write reject)
    const binRes = await fetch(`${srv.base}/api/workspace/file?cwd=${encodeURIComponent(workspace)}&path=bin.dat`, { headers: srv.headers }).then((r) => r.json());
    const largeRes = await fetch(`${srv.base}/api/workspace/file?cwd=${encodeURIComponent(workspace)}&path=large.txt`, { headers: srv.headers }).then((r) => r.json());
    const bigWrite = await fetch(`${srv.base}/api/workspace/file`, {
      method: 'PUT',
      headers: srv.headers,
      body: JSON.stringify({ cwd: workspace, path: 'too_big.txt', content: 'X'.repeat(5.2 * 1024 * 1024) }),
    });
    suite.assert(
      'M10-03',
      'Handles binary files, >512KB truncated read, and blocks >5MB writes',
      binRes.content.startsWith('[Binary file:') && largeRes.truncated === true && bigWrite.status === 400,
    );

    // M2-01 & M2-03: Space + Chinese path and percent-encoded CWD work everywhere
    const encodedWorkspace = encodeURI(workspace);
    const treeEnc = await fetch(`${srv.base}/api/workspace/tree?cwd=${encodeURIComponent(encodedWorkspace)}`, { headers: srv.headers }).then((r) => r.json());
    const fileEnc = await fetch(`${srv.base}/api/workspace/file?cwd=${encodeURIComponent(encodedWorkspace)}&path=${encodeURIComponent('src/你好 世界.ts')}`, { headers: srv.headers }).then((r) => r.json());
    suite.assert(
      'M2-01',
      'Space + CJK paths & percent-encoded CWD work on tree & file preview',
      Array.isArray(treeEnc.entries) && fileEnc.content.includes('QA_MAGIC_TOKEN'),
    );

    // M2-05: Non-existent directory rejected cleanly on session create
    const badDir = await fetch(`${srv.base}/api/sessions`, {
      method: 'POST',
      headers: srv.headers,
      body: JSON.stringify({ cwd: path.join(rootParent, 'does-not-exist-xyz') }),
    });
    suite.assert('M2-05', 'Non-existent directory returns clean error', !badDir.ok);

    // M7-01: File CRUD (create dir/file, duplicate 400, write, rename, delete)
    const cDir = await fetch(`${srv.base}/api/workspace/entry`, { method: 'POST', headers: srv.headers, body: JSON.stringify({ cwd: workspace, path: 'src/nested', kind: 'dir' }) });
    const cFile = await fetch(`${srv.base}/api/workspace/entry`, { method: 'POST', headers: srv.headers, body: JSON.stringify({ cwd: workspace, path: 'src/nested/a.ts', kind: 'file' }) });
    const cDup = await fetch(`${srv.base}/api/workspace/entry`, { method: 'POST', headers: srv.headers, body: JSON.stringify({ cwd: workspace, path: 'src/nested/a.ts', kind: 'file' }) });
    const wOk = await fetch(`${srv.base}/api/workspace/file`, { method: 'PUT', headers: srv.headers, body: JSON.stringify({ cwd: workspace, path: 'src/nested/a.ts', content: 'export const x = 42;\n' }) });
    const renOk = await fetch(`${srv.base}/api/workspace/rename`, { method: 'POST', headers: srv.headers, body: JSON.stringify({ cwd: workspace, oldPath: 'src/nested/a.ts', newPath: 'src/nested/b.ts' }) });
    const delOk = await fetch(`${srv.base}/api/workspace/entry?cwd=${encodeURIComponent(workspace)}&path=${encodeURIComponent('src/nested/b.ts')}`, { method: 'DELETE', headers: srv.headers });
    suite.assert(
      'M7-01',
      'File CRUD lifecycle (mkdir, create, duplicate reject, write, rename, delete)',
      cDir.ok && cFile.ok && cDup.status === 400 && wOk.ok && renOk.ok && delOk.ok && !fs.existsSync(path.join(workspace, 'src/nested/b.ts')),
    );

    // M7-05: Global content search (case-sensitive, insensitive, regex, glob, invalid regex)
    const gInsens = await fetch(`${srv.base}/api/workspace/grep?cwd=${encodeURIComponent(workspace)}&q=qa_magic_token`, { headers: srv.headers }).then((r) => r.json());
    const gSens = await fetch(`${srv.base}/api/workspace/grep?cwd=${encodeURIComponent(workspace)}&q=QA_MAGIC_TOKEN&caseSensitive=1`, { headers: srv.headers }).then((r) => r.json());
    const gRegex = await fetch(`${srv.base}/api/workspace/grep?cwd=${encodeURIComponent(workspace)}&q=${encodeURIComponent('QA_.*_TOKEN')}&regex=1&caseSensitive=1&glob=*.ts`, { headers: srv.headers }).then((r) => r.json());
    const gBadRe = await fetch(`${srv.base}/api/workspace/grep?cwd=${encodeURIComponent(workspace)}&q=${encodeURIComponent('[unclosed')}&regex=1`, { headers: srv.headers });
    suite.assert(
      'M7-05',
      'Global search supports caseSensitive, regex, glob & rejects invalid regex safely',
      gInsens.matches.length === 2 && gSens.matches.length === 1 && gRegex.matches.length === 1 && gBadRe.status === 400,
      `insens=${gInsens.matches.length}, sens=${gSens.matches.length}, regex=${gRegex.matches.length}, badRe=${gBadRe.status}`,
    );
  } finally {
    await srv.stop();
    fs.rmSync(rootParent, { recursive: true, force: true });
  }
  return suite.getSummary();
}
