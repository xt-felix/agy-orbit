#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fs.realpathSync(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(path.dirname(scriptPath), '..');
const serverEntry = path.join(projectRoot, 'packages', 'server', 'dist', 'index.js');
const stateDir = path.join(os.homedir(), '.agy-web-client');

function printHelp() {
  console.log(`Usage: agy-web [directory] [options]

Open Antigravity Web Client for any directory (defaults to current working directory).
If a server is already running on the target port, opens a new session in that directory directly.

Options:
  -p, --port <port>       Server port (default: 3789 or $AGY_CLIENT_PORT)
  -d, --daemon            Start server detached in the background and exit
  -r, --restart           Stop any existing agy-web server on the port, then start fresh
      --stop              Stop any running agy-web server on the target port
      --no-open           Do not automatically open the browser
      --sandbox           Start agy acp with --sandbox
      --skip-permissions  Start agy acp with --dangerously-skip-permissions
      --profile <id>      Select a specific cc-switch profile ID
  -h, --help              Show this help

Examples:
  agy-web .
  agy-web ~/Desktop/my-project
  agy-web -d .
  agy-web --restart .
  agy-web --stop`);
}

function expandHome(p) {
  const t = p.trim();
  if (t === '~') return os.homedir();
  if (t.startsWith('~/')) return path.join(os.homedir(), t.slice(2));
  return t;
}

function parseArgs(argv) {
  let targetDir = null;
  let port = Number(process.env.AGY_CLIENT_PORT || 3789);
  let daemon = false;
  let restart = false;
  let stop = false;
  let noOpen = false;
  let sandbox = false;
  let skipPermissions = false;
  let profile = process.env.AGY_CC_SWITCH_PROFILE || '';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printHelp();
      process.exit(0);
    } else if (arg === '-d' || arg === '--daemon') {
      daemon = true;
    } else if (arg === '-r' || arg === '--restart') {
      restart = true;
    } else if (arg === '--stop') {
      stop = true;
    } else if (arg === '--no-open') {
      noOpen = true;
    } else if (arg === '--sandbox') {
      sandbox = true;
    } else if (arg === '--skip-permissions') {
      skipPermissions = true;
    } else if (arg === '-p' || arg === '--port') {
      const val = argv[++i];
      port = Number(val);
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        console.error(`Invalid port: ${val}`);
        process.exit(1);
      }
    } else if (arg === '--profile') {
      profile = argv[++i] || '';
    } else if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    } else if (!targetDir) {
      targetDir = arg;
    }
  }

  return { targetDir, port, daemon, restart, stop, noOpen, sandbox, skipPermissions, profile };
}

async function isServerRunning(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/bootstrap`, {
      signal: AbortSignal.timeout(1000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function openBrowser(url) {
  const cmd =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'cmd'
        : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.unref();
}

async function waitForServer(port, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await isServerRunning(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function pidFileFor(port) {
  return path.join(stateDir, `server-${port}.pid`);
}

function logFileFor(port) {
  return path.join(stateDir, `server-${port}.log`);
}

function findAgyWebPidsOnPort(port) {
  try {
    const raw = execFileSync('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const pids = raw
      .split(/\s+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    const matched = [];
    for (const pid of pids) {
      try {
        const cmd = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const cwdInfo = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        if (cmd.includes('agy-web-client') || cwdInfo.includes(projectRoot)) {
          matched.push(pid);
        }
      } catch {
        // ignore race
      }
    }
    return matched;
  } catch {
    return [];
  }
}

async function waitForPortFree(port, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!(await isServerRunning(port)) && findAgyWebPidsOnPort(port).length === 0) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function stopServer(port) {
  const pidFile = pidFileFor(port);
  const pidsToStop = new Set();

  if (fs.existsSync(pidFile)) {
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    try {
      fs.unlinkSync(pidFile);
    } catch {
      // ignore
    }
    if (Number.isInteger(pid) && pid > 0) pidsToStop.add(pid);
  }

  for (const pid of findAgyWebPidsOnPort(port)) {
    pidsToStop.add(pid);
  }

  if (pidsToStop.size === 0) {
    console.log(`[agy-web] No running agy-web server found on port ${port}.`);
    return;
  }

  for (const pid of pidsToStop) {
    try {
      process.kill(pid, 'SIGTERM');
      console.log(`[agy-web] Stopped server (PID ${pid}) on port ${port}.`);
    } catch (err) {
      if (err.code !== 'ESRCH') {
        console.log(`[agy-web] Could not stop PID ${pid}: ${err.message}`);
      }
    }
  }

  await waitForPortFree(port);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.stop) {
    await stopServer(opts.port);
    return;
  }

  if (opts.restart) {
    await stopServer(opts.port);
  }

  const resolvedDir = path.resolve(expandHome(opts.targetDir || process.cwd()));
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    console.error(`Directory does not exist: ${resolvedDir}`);
    process.exit(1);
  }

  const targetUrl = `http://127.0.0.1:${opts.port}/?openDir=${encodeURIComponent(resolvedDir)}`;

  if (await isServerRunning(opts.port)) {
    console.log(`[agy-web] Reusing running server on http://127.0.0.1:${opts.port}`);
    console.log(`[agy-web] Workspace: ${resolvedDir}`);
    if (!opts.noOpen) {
      openBrowser(targetUrl);
    } else {
      console.log(`[agy-web] Open: ${targetUrl}`);
    }
    return;
  }

  if (!fs.existsSync(serverEntry)) {
    console.error(`Server build not found at ${serverEntry}. Run: pnpm --dir ${projectRoot} build`);
    process.exit(1);
  }

  const childEnv = {
    ...process.env,
    AGY_CLIENT_PORT: String(opts.port),
    AGY_CLIENT_CWD: resolvedDir,
  };
  if (opts.sandbox) childEnv.AGY_CLIENT_SANDBOX = '1';
  if (opts.skipPermissions) childEnv.AGY_CLIENT_SKIP_PERMISSIONS = '1';
  if (opts.profile) childEnv.AGY_CC_SWITCH_PROFILE = opts.profile;

  fs.mkdirSync(stateDir, { recursive: true });

  if (opts.daemon) {
    const logPath = logFileFor(opts.port);
    const outFd = fs.openSync(logPath, 'a');
    const child = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', serverEntry], {
      cwd: projectRoot,
      env: childEnv,
      detached: true,
      stdio: ['ignore', outFd, outFd],
    });
    fs.writeFileSync(pidFileFor(opts.port), `${child.pid}\n`, 'utf8');
    child.unref();

    const ok = await waitForServer(opts.port);
    if (!ok) {
      console.error(`[agy-web] Server failed to start in time. Check logs: ${logPath}`);
      process.exit(1);
    }
    console.log(`[agy-web] Started background daemon (PID ${child.pid}) at http://127.0.0.1:${opts.port}`);
    console.log(`[agy-web] Logs: ${logPath}`);
    if (!opts.noOpen) {
      openBrowser(targetUrl);
    } else {
      console.log(`[agy-web] Open: ${targetUrl}`);
    }
    return;
  }

  // Foreground mode
  const child = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', serverEntry], {
    cwd: projectRoot,
    env: childEnv,
    stdio: 'inherit',
  });

  const forwardSignal = (sig) => {
    try {
      child.kill(sig);
    } catch {
      // ignore
    }
  };
  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  void waitForServer(opts.port).then((ok) => {
    if (ok) {
      if (!opts.noOpen) {
        console.log(`[agy-web] Opening ${targetUrl}`);
        openBrowser(targetUrl);
      } else {
        console.log(`[agy-web] Ready at ${targetUrl}`);
      }
    }
  });

  child.on('exit', (code) => {
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
