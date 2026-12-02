import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

interface PendingRequest {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error & { code?: number; data?: unknown }) => void;
  timer?: NodeJS.Timeout;
}

export interface AcpTransportOptions {
  command?: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  unsetEnvKeys?: string[];
}

export class AcpTransport extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private pending = new Map<string, PendingRequest>();
  private closed = false;

  constructor(private readonly options: AcpTransportOptions) {
    super();
  }

  start(): void {
    if (this.proc) return;
    this.closed = false;

    const cmd = this.options.command || 'agy';
    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const key of this.options.unsetEnvKeys || []) {
      delete childEnv[key];
    }
    if (this.options.env) {
      Object.assign(childEnv, this.options.env);
    }

    const proc = spawn(cmd, this.options.args, {
      cwd: this.options.cwd,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.proc = proc;
    this.rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });

    this.rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        this.emit('raw_stdout', trimmed);
        return;
      }

      this.emit('message_in', msg);

      const hasId = msg.id !== undefined && msg.id !== null;
      const hasMethod = typeof msg.method === 'string';

      if (hasMethod && hasId) {
        // Incoming RPC request from agent -> client (e.g. session/request_permission)
        this.emit('request', msg as unknown as JsonRpcRequest);
        return;
      }

      if (hasMethod && !hasId) {
        // Incoming notification (e.g. session/update)
        this.emit('notification', msg as unknown as JsonRpcNotification);
        return;
      }

      if (hasId) {
        const key = String(msg.id);
        const entry = this.pending.get(key);
        if (!entry) return;
        this.pending.delete(key);
        if (entry.timer) clearTimeout(entry.timer);

        const errObj = msg.error as { code?: number; message?: string; data?: unknown } | undefined;
        if (errObj) {
          const err = new Error(errObj.message || `ACP error ${errObj.code ?? -1}`) as Error & {
            code?: number;
            data?: unknown;
          };
          err.code = errObj.code;
          err.data = errObj.data;
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
      }
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (text.trim()) {
        this.emit('stderr', text);
      }
    });

    proc.on('error', (err) => {
      this.rejectAllPending(new Error(`Failed to spawn agy acp: ${err.message}`));
      this.emit('error', err);
    });

    proc.on('exit', (code, signal) => {
      this.closed = true;
      this.rl?.close();
      this.rl = null;
      this.proc = null;
      this.rejectAllPending(
        new Error(`agy acp exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`),
      );
      this.emit('exit', { code, signal });
    });
  }

  get isRunning(): boolean {
    return this.proc !== null && !this.closed;
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 0): Promise<T> {
    if (!this.proc || this.closed) {
      return Promise.reject(new Error('ACP process is not running'));
    }

    const id = this.nextId++;
    const payload: JsonRpcRequest =
      params !== undefined
        ? { jsonrpc: '2.0', id, method, params }
        : { jsonrpc: '2.0', id, method };

    return new Promise<T>((resolve, reject) => {
      const key = String(id);
      let timer: NodeJS.Timeout | undefined;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(key);
          reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }

      this.pending.set(key, {
        method,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      this.writeMessage(payload);
    });
  }

  notify(method: string, params?: unknown): void {
    if (!this.proc || this.closed) return;
    const payload: JsonRpcNotification =
      params !== undefined ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', method };
    this.writeMessage(payload);
  }

  respond(id: string | number, result: unknown): void {
    if (!this.proc || this.closed) return;
    const payload: JsonRpcResponse = { jsonrpc: '2.0', id, result };
    this.writeMessage(payload);
  }

  respondError(id: string | number, code: number, message: string, data?: unknown): void {
    if (!this.proc || this.closed) return;
    const payload: JsonRpcResponse = {
      jsonrpc: '2.0',
      id,
      error: data !== undefined ? { code, message, data } : { code, message },
    };
    this.writeMessage(payload);
  }

  async stop(): Promise<void> {
    if (!this.proc) return;
    this.closed = true;
    const proc = this.proc;
    this.proc = null;
    this.rl?.close();
    this.rl = null;
    this.rejectAllPending(new Error('ACP transport stopped'));

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      proc.once('exit', done);
      try {
        proc.kill('SIGTERM');
      } catch {
        done();
        return;
      }
      setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        done();
      }, 2500);
    });
  }

  private writeMessage(msg: JsonRpcMessage): void {
    if (!this.proc || this.closed) return;
    this.emit('message_out', msg);
    this.proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  private rejectAllPending(err: Error): void {
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }
}
