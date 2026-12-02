import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AddMcpServerRequestBody,
  CliSettingsSnapshot,
  McpServerItem,
} from '@agy-client/shared';

const execFileAsync = promisify(execFile);

export interface SettingsContext {
  appDataDir?: string | null;
  env?: NodeJS.ProcessEnv;
}

export function getSettingsPath(ctx?: SettingsContext): string {
  if (ctx?.appDataDir) {
    return path.join(ctx.appDataDir, 'settings.json');
  }
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    return path.join(process.env.ANTIGRAVITY_APP_DATA_DIR, 'settings.json');
  }
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
}

async function runAgyInfo(args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(process.env.AGY_BIN || 'agy', args, {
      timeout: 8000,
      maxBuffer: 1024 * 1024,
      env: env || process.env,
    });
    return (stdout || stderr || '').trim();
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return (e.stdout || e.stderr || e.message || '').trim();
  }
}

async function runAgyStrict(args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(process.env.AGY_BIN || 'agy', args, {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
      env: env || process.env,
    });
    return (stdout || stderr || '').trim();
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    throw new Error((e.stderr || e.stdout || e.message || 'agy command failed').trim());
  }
}

export function parseMcpListOutput(output: string): McpServerItem[] {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const servers: McpServerItem[] = [];

  for (const line of lines) {
    if (/^no mcp servers/i.test(line)) return [];
    if (/^NAME\s+TYPE\s+STATUS/i.test(line)) continue;
    if (/^[-=]+$/.test(line)) continue;

    const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/.exec(line);
    if (m) {
      const [, name, type, status, target] = m;
      servers.push({
        name,
        type,
        status,
        enabled: status.toLowerCase() === 'enabled',
        target: target.trim(),
      });
    }
  }
  return servers;
}

export async function listMcpServers(
  ctx?: SettingsContext,
): Promise<{ output: string; servers: McpServerItem[] }> {
  const output = await runAgyInfo(['mcp', 'list'], ctx?.env);
  return {
    output,
    servers: parseMcpListOutput(output),
  };
}

export async function addMcpServer(
  body: AddMcpServerRequestBody,
  ctx?: SettingsContext,
): Promise<{ message: string; output: string; servers: McpServerItem[] }> {
  const name = (body.name || '').trim();
  const commandOrUrl = (body.commandOrUrl || '').trim();
  const type = body.type === 'http' ? 'http' : 'stdio';

  if (!name || !/^[a-zA-Z0-9._-]+$/.test(name)) {
    throw new Error('MCP 名称只能包含字母、数字、点、下划线和短横线');
  }
  if (!commandOrUrl) {
    throw new Error('请填写启动命令或 HTTP URL');
  }

  const cliArgs: string[] = ['mcp', 'add', '--type', type];
  if (Array.isArray(body.env)) {
    for (const item of body.env) {
      const clean = item.trim();
      if (clean && clean.includes('=')) {
        cliArgs.push('--env', clean);
      }
    }
  }
  if (Array.isArray(body.headers)) {
    for (const item of body.headers) {
      const clean = item.trim();
      if (clean && clean.includes(':')) {
        cliArgs.push('--header', clean);
      }
    }
  }

  cliArgs.push(name);
  if (type === 'stdio') {
    const extraArgs = Array.isArray(body.args)
      ? body.args.map((a) => a.trim()).filter(Boolean)
      : [];
    // Use `--` before command/args when any argument starts with `-`
    if (commandOrUrl.startsWith('-') || extraArgs.some((a) => a.startsWith('-'))) {
      cliArgs.push('--');
    }
    cliArgs.push(commandOrUrl, ...extraArgs);
  } else {
    cliArgs.push(commandOrUrl);
  }

  const message = await runAgyStrict(cliArgs, ctx?.env);
  const listed = await listMcpServers(ctx);
  return { message, ...listed };
}

export async function toggleMcpServer(
  name: string,
  enabled: boolean,
  ctx?: SettingsContext,
): Promise<{ message: string; output: string; servers: McpServerItem[] }> {
  const clean = name.trim();
  if (!clean) throw new Error('MCP server name is required');
  const message = await runAgyStrict(['mcp', enabled ? 'enable' : 'disable', clean], ctx?.env);
  const listed = await listMcpServers(ctx);
  return { message, ...listed };
}

export async function removeMcpServer(
  name: string,
  ctx?: SettingsContext,
): Promise<{ message: string; output: string; servers: McpServerItem[] }> {
  const clean = name.trim();
  if (!clean) throw new Error('MCP server name is required');
  const message = await runAgyStrict(['mcp', 'remove', clean], ctx?.env);
  const listed = await listMcpServers(ctx);
  return { message, ...listed };
}

export async function getAgentsOutput(ctx?: SettingsContext): Promise<string> {
  return runAgyInfo(['agents'], ctx?.env);
}

export async function getCliSettingsSnapshot(ctx?: SettingsContext): Promise<CliSettingsSnapshot> {
  const settingsPath = getSettingsPath(ctx);
  let settings: Record<string, unknown> = {};
  try {
    const raw = await fs.readFile(settingsPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      settings = parsed as Record<string, unknown>;
    }
  } catch {
    // File may not exist yet; return empty object
  }

  return {
    settingsPath,
    settings,
    mcpOutput: '',
    mcpServers: [],
    agentsOutput: '',
    modelsOutput: '',
  };
}

export async function saveCliSettings(
  nextSettings: Record<string, unknown>,
  ctx?: SettingsContext,
): Promise<{ settingsPath: string; settings: Record<string, unknown> }> {
  if (!nextSettings || typeof nextSettings !== 'object' || Array.isArray(nextSettings)) {
    throw new Error('Settings must be a JSON object');
  }
  const settingsPath = getSettingsPath(ctx);
  await fs.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.writeFile(settingsPath, JSON.stringify(nextSettings, null, 2) + '\n', 'utf8');
  return { settingsPath, settings: nextSettings };
}
