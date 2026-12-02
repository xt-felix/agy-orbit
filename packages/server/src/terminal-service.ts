import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import type { WebSocket } from 'ws';
import { normalizeFsPath } from './workspace-service.js';

const PTY_BRIDGE_PYTHON = `
import fcntl, json, os, pty, select, signal, struct, sys, termios

shell = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("SHELL", "/bin/zsh")
cols = int(sys.argv[2]) if len(sys.argv) > 2 else 100
rows = int(sys.argv[3]) if len(sys.argv) > 3 else 24

pid, master_fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.environ["COLORTERM"] = "truecolor"
    try:
        os.execvp(shell, [shell, "-l"])
    except Exception:
        os.execvp("/bin/sh", ["/bin/sh"])

def set_size(r, c):
    try:
        winsize = struct.pack("HHHH", max(2, r), max(10, c), 0, 0)
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, winsize)
        os.killpg(os.getpgid(pid), signal.SIGWINCH)
    except Exception:
        pass

set_size(rows, cols)

stdin_fd = sys.stdin.fileno()
stdout_fd = sys.stdout.fileno()
buf = b""

def cleanup(signum=None, frame=None):
    try:
        os.killpg(os.getpgid(pid), signal.SIGTERM)
    except Exception:
        try:
            os.kill(pid, signal.SIGTERM)
        except Exception:
            pass
    os._exit(0)

signal.signal(signal.SIGTERM, cleanup)
signal.signal(signal.SIGINT, cleanup)

while True:
    try:
        rlist, _, _ = select.select([master_fd, stdin_fd], [], [], 0.25)
    except InterruptedError:
        continue
    except Exception:
        break

    if master_fd in rlist:
        try:
            data = os.read(master_fd, 4096)
            if not data:
                break
            os.write(stdout_fd, data)
        except OSError:
            break

    if stdin_fd in rlist:
        try:
            chunk = os.read(stdin_fd, 4096)
            if not chunk:
                break
            buf += chunk
            while b"\\n" in buf:
                line, buf = buf.split(b"\\n", 1)
                if not line:
                    continue
                try:
                    msg = json.loads(line.decode("utf-8"))
                    t = msg.get("t")
                    if t == "i":
                        os.write(master_fd, msg.get("d", "").encode("utf-8"))
                    elif t == "r":
                        set_size(int(msg.get("r", rows)), int(msg.get("c", cols)))
                except Exception:
                    pass
        except OSError:
            break

    try:
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            break
    except ChildProcessError:
        break

cleanup()
`;

interface ActiveTerminal {
  proc: ChildProcessWithoutNullStreams;
  ws: WebSocket;
}

export class TerminalManager {
  private active = new Set<ActiveTerminal>();

  attach(ws: WebSocket, rawCwd: string, cols = 100, rows = 24): void {
    let cwd = normalizeFsPath(rawCwd || os.homedir());
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      cwd = os.homedir();
    }

    const shell = process.env.SHELL || '/bin/zsh';
    const safeCols = Math.max(20, Math.min(400, Math.floor(cols) || 100));
    const safeRows = Math.max(5, Math.min(150, Math.floor(rows) || 24));

    const proc = spawn('python3', ['-u', '-c', PTY_BRIDGE_PYTHON, shell, String(safeCols), String(safeRows)], {
      cwd,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const entry: ActiveTerminal = { proc, ws };
    this.active.add(entry);

    // Prevent unhandled EPIPE errors if shell exits while input/resize arrives
    proc.stdin.on('error', () => {
      // ignore EPIPE / closed pipe
    });

    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');

    const safeWriteStdin = (line: string) => {
      if (!proc.stdin.destroyed && proc.stdin.writable) {
        try {
          proc.stdin.write(line);
        } catch {
          // ignore closed pipe race
        }
      }
    };

    proc.stdout.on('data', (chunk: Buffer) => {
      const text = stdoutDecoder.write(chunk);
      if (text && ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'output', data: text }));
      }
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      const text = stderrDecoder.write(chunk);
      if (text && ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'output', data: text }));
      }
    });

    proc.on('exit', (code) => {
      this.active.delete(entry);
      const tail = stdoutDecoder.end() + stderrDecoder.end();
      if (tail && ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'output', data: tail }));
      }
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'exit', code: code ?? 0 }));
        ws.close();
      }
    });

    proc.on('error', (err) => {
      this.active.delete(entry);
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'output', data: `\r\n[Terminal error: ${err.message}]\r\n` }));
        ws.close();
      }
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          cols?: number;
          rows?: number;
        };
        if (msg.type === 'input' && typeof msg.data === 'string') {
          safeWriteStdin(JSON.stringify({ t: 'i', d: msg.data }) + '\n');
        } else if (
          msg.type === 'resize' &&
          typeof msg.cols === 'number' &&
          typeof msg.rows === 'number'
        ) {
          safeWriteStdin(
            JSON.stringify({
              t: 'r',
              c: Math.max(20, Math.min(400, Math.floor(msg.cols))),
              r: Math.max(5, Math.min(150, Math.floor(msg.rows))),
            }) + '\n',
          );
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      this.active.delete(entry);
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    });
  }

  closeAll(): void {
    for (const entry of this.active) {
      try {
        entry.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      try {
        entry.ws.close();
      } catch {
        // ignore
      }
    }
    this.active.clear();
  }
}
