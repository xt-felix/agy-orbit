import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  AddMcpServerRequestBody,
  CreateSessionRequestBody,
  PromptRequestBody,
  RestartAcpRequestBody,
  ServerToClientMessage,
} from '@agy-client/shared';
import { AcpManager } from './acp-manager.js';
import { createCheckpoint, listCheckpoints, restoreCheckpoint } from './checkpoint-service.js';
import { loadPreferences } from './preferences-service.js';
import {
  addMcpServer,
  getAgentsOutput,
  getCliSettingsSnapshot,
  getSettingsPath,
  listMcpServers,
  removeMcpServer,
  saveCliSettings,
  toggleMcpServer,
} from './settings-service.js';
import { TerminalManager } from './terminal-service.js';
import {
  createWorktree,
  getWorktreeDiff,
  listWorktrees,
  mergeWorktreeIntoMain,
  removeWorktree,
} from './worktree-service.js';
import {
  browseDirectories,
  createWorkspaceEntry,
  deleteWorkspaceEntry,
  getGitCommitDetail,
  getGitSummary,
  getQuickDirectories,
  getWorkspaceScripts,
  gitCheckout,
  gitCommit,
  gitDiscard,
  gitStage,
  gitSync,
  gitUnstage,
  grepWorkspaceContent,
  listDirectory,
  normalizeFsPath,
  openInExternalApp,
  pickNativeDirectory,
  readFilePreview,
  renameWorkspaceEntry,
  searchFiles,
  suggestGitCommitMessage,
  writeWorkspaceFile,
} from './workspace-service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HOST = '127.0.0.1';
const PORT = Number(process.env.AGY_CLIENT_PORT || 3789);
const DEFAULT_CWD = normalizeFsPath(process.env.AGY_CLIENT_CWD || process.cwd());
const AUTH_TOKEN = process.env.AGY_CLIENT_TOKEN || crypto.randomBytes(24).toString('hex');

const LOCAL_HOST_RE = /^(127\.0\.0\.1|localhost)(:\d+)?$/i;
const LOCAL_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;

function isValidLocalHost(hostHeader: string | undefined): boolean {
  return Boolean(hostHeader && LOCAL_HOST_RE.test(hostHeader));
}

function isValidLocalOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  return LOCAL_ORIGIN_RE.test(originHeader);
}

const savedPrefs = loadPreferences();

function resolveBoolFlag(envKey: string, savedVal: boolean | undefined, fallback = false): boolean {
  const raw = process.env[envKey];
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return savedVal ?? fallback;
}

const acp = new AcpManager({
  defaultCwd: DEFAULT_CWD,
  sandbox: resolveBoolFlag('AGY_CLIENT_SANDBOX', savedPrefs.sandbox, false),
  dangerouslySkipPermissions: resolveBoolFlag(
    'AGY_CLIENT_SKIP_PERMISSIONS',
    savedPrefs.dangerouslySkipPermissions,
    false,
  ),
  processPerSession: resolveBoolFlag(
    'AGY_CLIENT_PROCESS_PER_SESSION',
    savedPrefs.processPerSession,
    false,
  ),
  profileId: process.env.AGY_CC_SWITCH_PROFILE || savedPrefs.profileId || undefined,
});

const terminals = new TerminalManager();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '25mb' }));

// Guard against DNS rebinding and cross-origin browser requests
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!isValidLocalHost(req.headers.host)) {
    res.status(403).json({ error: 'Forbidden host header' });
    return;
  }
  if (!isValidLocalOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  next();
});

// Localhost bootstrap endpoint (same-origin / non-cross-site only, no CORS headers exposed)
app.get('/api/bootstrap', (req: Request, res: Response) => {
  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite === 'cross-site') {
    res.status(403).json({ error: 'Cross-site bootstrap forbidden' });
    return;
  }
  res.json({
    token: AUTH_TOKEN,
    status: acp.getStatus(),
  });
});

// Token auth middleware for all other /api endpoints
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const token = req.headers['x-agy-token'];
  if (token !== AUTH_TOKEN) {
    res.status(401).json({ error: 'Unauthorized: missing or invalid x-agy-token' });
    return;
  }
  next();
});

// Status & lifecycle
app.get('/api/status', (_req: Request, res: Response) => {
  res.json({ status: acp.getStatus() });
});

app.post('/api/auth', async (req: Request, res: Response) => {
  try {
    const { methodId, apiKey } = (req.body || {}) as { methodId?: string; apiKey?: string };
    if (!methodId || typeof methodId !== 'string') {
      res.status(400).json({ error: 'methodId is required' });
      return;
    }
    await acp.authenticate(methodId, apiKey);
    res.json({ ok: true, status: acp.getStatus() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/auto-approve', (req: Request, res: Response) => {
  const { enabled } = (req.body || {}) as { enabled?: boolean };
  if (typeof enabled !== 'boolean') {
    res.status(400).json({ error: 'enabled (boolean) is required' });
    return;
  }
  const status = acp.setAutoApprove(enabled);
  res.json({ ok: true, status });
});

app.post('/api/restart', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as RestartAcpRequestBody;
    await acp.restart({
      sandbox: body.sandbox,
      dangerouslySkipPermissions: body.dangerouslySkipPermissions,
      processPerSession: body.processPerSession,
      profileId: body.profileId,
    });
    res.json({ ok: true, status: acp.getStatus() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// cc-switch profiles
app.get('/api/profiles', async (_req: Request, res: Response) => {
  try {
    await acp.reloadProfiles();
    const st = acp.getStatus();
    res.json({
      activeProfileId: st.activeProfileId,
      activeProfile: st.activeProfile,
      profiles: st.availableProfiles,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/profiles/select', async (req: Request, res: Response) => {
  try {
    const { profileId } = (req.body || {}) as { profileId?: string };
    if (!profileId || typeof profileId !== 'string') {
      res.status(400).json({ error: 'profileId is required' });
      return;
    }
    await acp.selectProfile(profileId);
    res.json({ ok: true, status: acp.getStatus() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Sessions
app.get('/api/sessions', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' ? req.query.cwd : undefined;
    await acp.refreshSessions(cwd);
    res.json({ sessions: acp.store.getSessionSummaries() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/sessions', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as CreateSessionRequestBody;
    const session = await acp.createSession(body.cwd, body.additionalDirectories);
    res.json({ session });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/sessions/:id/load', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.body?.cwd === 'string' ? req.body.cwd : undefined;
    const session = await acp.loadSession(String(req.params.id), cwd);
    res.json({ session });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/sessions/:id/resume', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.body?.cwd === 'string' ? req.body.cwd : undefined;
    const session = await acp.resumeSession(String(req.params.id), cwd);
    res.json({ session });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/sessions/:id', async (req: Request, res: Response) => {
  try {
    await acp.closeSession(String(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/sessions/:id/prompt', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as PromptRequestBody;
    const text = typeof body.text === 'string' ? body.text : '';
    const attachments = Array.isArray(body.attachments) ? body.attachments : undefined;
    if (!text.trim() && (!attachments || attachments.length === 0)) {
      res.status(400).json({ error: 'Prompt text or attachment is required' });
      return;
    }
    await acp.sendPrompt(String(req.params.id), text, attachments);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/sessions/:id/cancel', (req: Request, res: Response) => {
  acp.cancelTurn(String(req.params.id));
  res.json({ ok: true });
});

app.post('/api/sessions/:id/config', async (req: Request, res: Response) => {
  try {
    const { configId, value } = (req.body || {}) as {
      configId?: string;
      value?: string | boolean;
    };
    if (!configId || value === undefined) {
      res.status(400).json({ error: 'configId and value are required' });
      return;
    }
    await acp.setConfigOption(String(req.params.id), configId, value);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/sessions/:id/mode', async (req: Request, res: Response) => {
  try {
    const { modeId } = (req.body || {}) as { modeId?: string };
    if (!modeId) {
      res.status(400).json({ error: 'modeId is required' });
      return;
    }
    await acp.setMode(String(req.params.id), modeId);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Permissions & Elicitations
app.post('/api/permissions/:requestId', (req: Request, res: Response) => {
  const { optionId } = (req.body || {}) as { optionId?: string | null };
  const ok = acp.resolvePermission(String(req.params.requestId), optionId ?? null);
  if (!ok) {
    res.status(404).json({ error: 'Permission request not found or already resolved' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/elicitations/:requestId', (req: Request, res: Response) => {
  const { action, content } = (req.body || {}) as {
    action?: 'accept' | 'decline' | 'cancel';
    content?: Record<string, unknown>;
  };
  if (action !== 'accept' && action !== 'decline' && action !== 'cancel') {
    res.status(400).json({ error: 'action must be accept, decline, or cancel' });
    return;
  }
  const ok = acp.resolveElicitation(String(req.params.requestId), action, content);
  if (!ok) {
    res.status(404).json({ error: 'Elicitation request not found or already resolved' });
    return;
  }
  res.json({ ok: true });
});

// Workspace browsing & git diff
app.get('/api/workspace/tree', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const rel = typeof req.query.path === 'string' ? req.query.path : '';
    const entries = await listDirectory(cwd, rel);
    res.json({ cwd, path: rel, entries });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/workspace/search', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const entries = await searchFiles(cwd, q);
    res.json({ entries });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/workspace/file', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const rel = typeof req.query.path === 'string' ? req.query.path : '';
    if (!rel) {
      res.status(400).json({ error: 'path query parameter is required' });
      return;
    }
    const file = await readFilePreview(cwd, rel);
    res.json(file);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/workspace/file', async (req: Request, res: Response) => {
  try {
    const { cwd, path: relPath, content } = (req.body || {}) as {
      cwd?: string;
      path?: string;
      content?: string;
    };
    const saved = await writeWorkspaceFile(cwd || DEFAULT_CWD, relPath || '', content ?? '');
    res.json({ ok: true, ...saved });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/entry', async (req: Request, res: Response) => {
  try {
    const { cwd, path: relPath, kind } = (req.body || {}) as {
      cwd?: string;
      path?: string;
      kind?: 'file' | 'dir';
    };
    const created = await createWorkspaceEntry(
      cwd || DEFAULT_CWD,
      relPath || '',
      kind === 'dir' ? 'dir' : 'file',
    );
    res.json({ ok: true, ...created });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/rename', async (req: Request, res: Response) => {
  try {
    const { cwd, oldPath, newPath } = (req.body || {}) as {
      cwd?: string;
      oldPath?: string;
      newPath?: string;
    };
    const renamed = await renameWorkspaceEntry(cwd || DEFAULT_CWD, oldPath || '', newPath || '');
    res.json({ ok: true, ...renamed });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/workspace/entry', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const rel = typeof req.query.path === 'string' ? req.query.path : '';
    const deleted = await deleteWorkspaceEntry(cwd, rel);
    res.json({ ok: true, ...deleted });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/workspace/grep', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const caseSensitive = req.query.caseSensitive === '1' || req.query.caseSensitive === 'true';
    const regex = req.query.regex === '1' || req.query.regex === 'true';
    const glob = typeof req.query.glob === 'string' ? req.query.glob : undefined;
    const result = await grepWorkspaceContent(cwd, q, { caseSensitive, regex, glob });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/open-external', async (req: Request, res: Response) => {
  try {
    const { path: targetPath, app: appName, line } = (req.body || {}) as {
      path?: string;
      app?: 'vscode' | 'finder';
      line?: number;
    };
    const result = await openInExternalApp(
      targetPath || DEFAULT_CWD,
      appName === 'finder' ? 'finder' : 'vscode',
      line,
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/workspace/git-diff', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const file = typeof req.query.file === 'string' && req.query.file ? req.query.file : undefined;
    const rawScope = typeof req.query.scope === 'string' ? req.query.scope : 'all';
    const scope = rawScope === 'staged' || rawScope === 'unstaged' ? rawScope : 'all';
    const summary = await getGitSummary(cwd, file, scope);
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/workspace/git-commit', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const hash = typeof req.query.hash === 'string' ? req.query.hash : '';
    if (!hash) {
      res.status(400).json({ error: 'hash query parameter is required' });
      return;
    }
    const detail = await getGitCommitDetail(cwd, hash);
    res.json(detail);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/git/stage', async (req: Request, res: Response) => {
  try {
    const { cwd, file } = (req.body || {}) as { cwd?: string; file?: string };
    const summary = await gitStage(cwd || DEFAULT_CWD, file);
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/git/unstage', async (req: Request, res: Response) => {
  try {
    const { cwd, file } = (req.body || {}) as { cwd?: string; file?: string };
    const summary = await gitUnstage(cwd || DEFAULT_CWD, file);
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/git/discard', async (req: Request, res: Response) => {
  try {
    const { cwd, file, untracked } = (req.body || {}) as {
      cwd?: string;
      file?: string;
      untracked?: boolean;
    };
    const summary = await gitDiscard(cwd || DEFAULT_CWD, file || '', Boolean(untracked));
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/git/commit', async (req: Request, res: Response) => {
  try {
    const { cwd, message, stageAll } = (req.body || {}) as {
      cwd?: string;
      message?: string;
      stageAll?: boolean;
    };
    const result = await gitCommit(cwd || DEFAULT_CWD, message || '', Boolean(stageAll));
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/git/checkout', async (req: Request, res: Response) => {
  try {
    const { cwd, branch, create } = (req.body || {}) as {
      cwd?: string;
      branch?: string;
      create?: boolean;
    };
    const result = await gitCheckout(cwd || DEFAULT_CWD, branch || '', Boolean(create));
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/git/sync', async (req: Request, res: Response) => {
  try {
    const { cwd, action } = (req.body || {}) as {
      cwd?: string;
      action?: 'pull' | 'push' | 'fetch';
    };
    if (action !== 'pull' && action !== 'push' && action !== 'fetch') {
      res.status(400).json({ error: 'action must be pull, push, or fetch' });
      return;
    }
    const result = await gitSync(cwd || DEFAULT_CWD, action);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/git/suggest-commit', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.body?.cwd === 'string' && req.body.cwd ? req.body.cwd : DEFAULT_CWD;
    const aiCtx = acp.getActiveAiRunContext();
    const result = await suggestGitCommitMessage(cwd, aiCtx);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/workspace/scripts', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const result = await getWorkspaceScripts(cwd);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Code Checkpoints (non-invasive git write-tree snapshots & rollback)
app.get('/api/checkpoints', (req: Request, res: Response) => {
  const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
  res.json({ checkpoints: listCheckpoints(sessionId) });
});

app.post('/api/checkpoints', async (req: Request, res: Response) => {
  try {
    const { cwd, sessionId, label } = (req.body || {}) as {
      cwd?: string;
      sessionId?: string;
      label?: string;
    };
    const cp = await createCheckpoint(
      cwd || DEFAULT_CWD,
      sessionId || 'manual',
      label || 'Manual Checkpoint',
    );
    if (!cp) {
      res.status(400).json({ error: '当前目录不是 Git 仓库，无法创建检查点' });
      return;
    }
    res.json({ ok: true, checkpoint: cp });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/checkpoints/:id/restore', async (req: Request, res: Response) => {
  try {
    const result = await restoreCheckpoint(String(req.params.id));
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Git Worktrees (Multi-Agent Parallel Isolation)
app.get('/api/workspace/worktrees', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const result = await listWorktrees(cwd);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/worktrees', async (req: Request, res: Response) => {
  try {
    const { cwd, branchName, baseRef } = (req.body || {}) as {
      cwd?: string;
      branchName?: string;
      baseRef?: string;
    };
    const result = await createWorktree(cwd || DEFAULT_CWD, {
      branchName: branchName || '',
      baseRef,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/workspace/worktrees/diff', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : DEFAULT_CWD;
    const worktreePath = typeof req.query.worktreePath === 'string' ? req.query.worktreePath : '';
    if (!worktreePath) {
      res.status(400).json({ error: 'worktreePath query parameter is required' });
      return;
    }
    const result = await getWorktreeDiff(cwd, worktreePath);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/workspace/worktrees/merge', async (req: Request, res: Response) => {
  try {
    const { cwd, worktreePath, removeAfter, autoCommitMessage } = (req.body || {}) as {
      cwd?: string;
      worktreePath?: string;
      removeAfter?: boolean;
      autoCommitMessage?: string;
    };
    if (!worktreePath) {
      res.status(400).json({ error: 'worktreePath is required' });
      return;
    }
    const result = await mergeWorktreeIntoMain(cwd || DEFAULT_CWD, worktreePath, {
      removeAfter: Boolean(removeAfter),
      autoCommitMessage,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/workspace/worktrees', async (req: Request, res: Response) => {
  try {
    const cwd = typeof req.body?.cwd === 'string' && req.body.cwd ? req.body.cwd : DEFAULT_CWD;
    const worktreePath = typeof req.body?.worktreePath === 'string' ? req.body.worktreePath : '';
    if (!worktreePath) {
      res.status(400).json({ error: 'worktreePath is required' });
      return;
    }
    const result = await removeWorktree(cwd, worktreePath, {
      force: Boolean(req.body?.force),
      deleteBranch: Boolean(req.body?.deleteBranch),
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/fs/dirs', async (req: Request, res: Response) => {
  try {
    const dir = typeof req.query.path === 'string' ? req.query.path : undefined;
    const includeHidden = req.query.hidden === '1' || req.query.hidden === 'true';
    const result = await browseDirectories(dir, includeHidden);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/fs/quick-dirs', async (_req: Request, res: Response) => {
  try {
    const settingsPath = getSettingsPath(acp.getActiveSettingsContext());
    const result = await getQuickDirectories(settingsPath);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/fs/pick-folder', async (req: Request, res: Response) => {
  try {
    const defaultPath = typeof req.body?.defaultPath === 'string' ? req.body.defaultPath : undefined;
    const result = await pickNativeDirectory(defaultPath);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// CLI Settings & Ecosystem info
app.get('/api/settings', async (_req: Request, res: Response) => {
  try {
    const snapshot = await getCliSettingsSnapshot(acp.getActiveSettingsContext());
    res.json(snapshot);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.put('/api/settings', async (req: Request, res: Response) => {
  try {
    const settings = req.body?.settings;
    const saved = await saveCliSettings(settings, acp.getActiveSettingsContext());
    res.json({ ok: true, ...saved });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// MCP & Agents Management
app.get('/api/agents', async (_req: Request, res: Response) => {
  try {
    const output = await getAgentsOutput(acp.getActiveSettingsContext());
    res.json({ output });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get('/api/mcp', async (_req: Request, res: Response) => {
  try {
    const result = await listMcpServers(acp.getActiveSettingsContext());
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/mcp', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as AddMcpServerRequestBody;
    const result = await addMcpServer(body, acp.getActiveSettingsContext());
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/mcp/:name/toggle', async (req: Request, res: Response) => {
  try {
    const { enabled } = (req.body || {}) as { enabled?: boolean };
    if (typeof enabled !== 'boolean') {
      res.status(400).json({ error: 'enabled (boolean) is required' });
      return;
    }
    const result = await toggleMcpServer(
      String(req.params.name),
      enabled,
      acp.getActiveSettingsContext(),
    );
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete('/api/mcp/:name', async (req: Request, res: Response) => {
  try {
    const result = await removeMcpServer(
      String(req.params.name),
      acp.getActiveSettingsContext(),
    );
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Serve built web assets in production mode (supports AGY_CLIENT_WEB_DIST for bundled desktop app)
const webDistDir = process.env.AGY_CLIENT_WEB_DIST
  ? path.resolve(process.env.AGY_CLIENT_WEB_DIST)
  : path.resolve(__dirname, '../../web/dist');
if (fs.existsSync(webDistDir)) {
  app.use(express.static(webDistDir));
  app.get('/{*splat}', (req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
      next();
      return;
    }
    res.sendFile(path.join(webDistDir, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const termWss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  if (!isValidLocalHost(req.headers.host) || !isValidLocalOrigin(req.headers.origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }

  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  if (url.searchParams.get('token') !== AUTH_TOKEN) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  if (url.pathname === '/ws') {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
    return;
  }

  if (url.pathname === '/ws/terminal') {
    const cwd = url.searchParams.get('cwd') || DEFAULT_CWD;
    const cols = Number(url.searchParams.get('cols') || 100);
    const rows = Number(url.searchParams.get('rows') || 24);
    termWss.handleUpgrade(req, socket, head, (ws) => {
      terminals.attach(ws, cwd, cols, rows);
    });
    return;
  }

  socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
  socket.destroy();
});

function broadcastToClients(msg: ServerToClientMessage): void {
  const encoded = JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(encoded);
    }
  }
}

acp.on('broadcast', (msg: ServerToClientMessage) => {
  broadcastToClients(msg);
});

wss.on('connection', (ws: WebSocket) => {
  ws.send(JSON.stringify(acp.getInitPayload()));
});

async function main(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        console.error(
          `[agy-web-client] Port ${PORT} is already in use on ${HOST}. Stop the existing process (e.g. \`lsof -i :${PORT}\`) or start with another port: AGY_CLIENT_PORT=3790 pnpm start`,
        );
        process.exit(1);
      }
      reject(err);
    });
    server.listen(PORT, HOST, () => {
      console.log(`[agy-web-client] Server listening at http://${HOST}:${PORT}`);
      console.log(`[agy-web-client] Default workspace: ${DEFAULT_CWD}`);
      if (fs.existsSync(webDistDir)) {
        console.log(`[agy-web-client] Serving static web UI from ${webDistDir}`);
      } else {
        console.log(`[agy-web-client] Dev mode: open Vite UI at http://127.0.0.1:5173`);
      }
      resolve();
    });
  });

  try {
    await acp.start();
    const st = acp.getStatus();
    console.log(
      `[agy-web-client] Connected to ${st.agentInfo?.name || 'agy acp'} ${st.agentInfo?.version || ''} (authenticated=${st.authenticated})`,
    );
    if (st.activeProfile) {
      console.log(
        `[agy-web-client] Active profile: ${st.activeProfile.name}${st.activeProfile.defaultModel ? ` | defaultModel=${st.activeProfile.defaultModel}` : ''}`,
      );
    }
  } catch (err) {
    console.error('[agy-web-client] Initial ACP start failed:', err);
  }
}

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n[agy-web-client] Shutting down...');
  terminals.closeAll();
  await acp.stop();
  wss.close();
  termWss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

void main();
