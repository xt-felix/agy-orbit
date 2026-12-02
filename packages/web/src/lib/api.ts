import type {
  AddMcpServerRequestBody,
  AttachmentItem,
  CcSwitchProfileInfo,
  CheckpointRecord,
  CliSettingsSnapshot,
  ContentSearchResult,
  FileEntry,
  GitCommitDetail,
  GitSummary,
  GitWorktreeDiffResult,
  GitWorktreeItem,
  GitWorktreeListResult,
  McpServerItem,
  QuickDirectoryItem,
  RestartAcpRequestBody,
  ServerStatus,
  SessionState,
  SessionSummary,
  WorkspaceScriptsResult,
} from '@agy-client/shared';

let authToken = '';

export function setAuthToken(token: string): void {
  authToken = token;
}

export function getAuthToken(): string {
  return authToken;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  if (authToken) {
    headers.set('x-agy-token', authToken);
  }
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
  }
  return data as T;
}

export async function bootstrap(): Promise<{ token: string; status: ServerStatus }> {
  const res = await fetch('/api/bootstrap');
  if (!res.ok) {
    throw new Error(`Failed to bootstrap server (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { token: string; status: ServerStatus };
  authToken = data.token;
  return data;
}

export function authenticate(methodId: string, apiKey?: string): Promise<{ ok: boolean; status: ServerStatus }> {
  return apiFetch('/api/auth', {
    method: 'POST',
    body: JSON.stringify({ methodId, apiKey }),
  });
}

export function setAutoApprove(enabled: boolean): Promise<{ ok: boolean; status: ServerStatus }> {
  return apiFetch('/api/auto-approve', {
    method: 'POST',
    body: JSON.stringify({ enabled }),
  });
}

export function restartAcp(body: RestartAcpRequestBody): Promise<{ ok: boolean; status: ServerStatus }> {
  return apiFetch('/api/restart', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function getProfiles(): Promise<{
  activeProfileId: string | null;
  activeProfile: CcSwitchProfileInfo | null;
  profiles: CcSwitchProfileInfo[];
}> {
  return apiFetch('/api/profiles');
}

export function selectProfile(profileId: string): Promise<{ ok: boolean; status: ServerStatus }> {
  return apiFetch('/api/profiles/select', {
    method: 'POST',
    body: JSON.stringify({ profileId }),
  });
}

export function refreshSessions(cwd?: string): Promise<{ sessions: SessionSummary[] }> {
  const q = cwd ? `?cwd=${encodeURIComponent(cwd)}` : '';
  return apiFetch(`/api/sessions${q}`);
}

export function createSession(
  cwd?: string,
  additionalDirectories?: string[],
): Promise<{ session: SessionState }> {
  return apiFetch('/api/sessions', {
    method: 'POST',
    body: JSON.stringify({ cwd, additionalDirectories }),
  });
}

export function loadSession(sessionId: string, cwd?: string): Promise<{ session: SessionState }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/load`, {
    method: 'POST',
    body: JSON.stringify({ cwd }),
  });
}

export function resumeSession(sessionId: string, cwd?: string): Promise<{ session: SessionState }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/resume`, {
    method: 'POST',
    body: JSON.stringify({ cwd }),
  });
}

export function closeSession(sessionId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
}

export function sendPrompt(
  sessionId: string,
  text: string,
  attachments?: AttachmentItem[],
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/prompt`, {
    method: 'POST',
    body: JSON.stringify({ text, attachments }),
  });
}

export function cancelTurn(sessionId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/cancel`, {
    method: 'POST',
  });
}

export function setConfigOption(
  sessionId: string,
  configId: string,
  value: string | boolean,
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/config`, {
    method: 'POST',
    body: JSON.stringify({ configId, value }),
  });
}

export function setMode(sessionId: string, modeId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionId)}/mode`, {
    method: 'POST',
    body: JSON.stringify({ modeId }),
  });
}

export function resolvePermission(requestId: string, optionId: string | null): Promise<{ ok: boolean }> {
  return apiFetch(`/api/permissions/${encodeURIComponent(requestId)}`, {
    method: 'POST',
    body: JSON.stringify({ optionId }),
  });
}

export function resolveElicitation(
  requestId: string,
  action: 'accept' | 'decline' | 'cancel',
  content?: Record<string, unknown>,
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/elicitations/${encodeURIComponent(requestId)}`, {
    method: 'POST',
    body: JSON.stringify({ action, content }),
  });
}

export function listWorkspaceTree(
  cwd: string,
  relPath = '',
): Promise<{ cwd: string; path: string; entries: FileEntry[] }> {
  const params = new URLSearchParams({ cwd, path: relPath });
  return apiFetch(`/api/workspace/tree?${params.toString()}`);
}

export function searchWorkspaceFiles(cwd: string, query: string): Promise<{ entries: FileEntry[] }> {
  const params = new URLSearchParams({ cwd, q: query });
  return apiFetch(`/api/workspace/search?${params.toString()}`);
}

export function readWorkspaceFile(
  cwd: string,
  relPath: string,
): Promise<{ path: string; relativePath: string; content: string; truncated: boolean; size: number }> {
  const params = new URLSearchParams({ cwd, path: relPath });
  return apiFetch(`/api/workspace/file?${params.toString()}`);
}

export function writeWorkspaceFile(
  cwd: string,
  relPath: string,
  content: string,
): Promise<{ ok: boolean; path: string; relativePath: string; size: number }> {
  return apiFetch('/api/workspace/file', {
    method: 'PUT',
    body: JSON.stringify({ cwd, path: relPath, content }),
  });
}

export function createWorkspaceEntry(
  cwd: string,
  relPath: string,
  kind: 'file' | 'dir',
): Promise<{ ok: boolean; path: string; relativePath: string; isDirectory: boolean }> {
  return apiFetch('/api/workspace/entry', {
    method: 'POST',
    body: JSON.stringify({ cwd, path: relPath, kind }),
  });
}

export function renameWorkspaceEntry(
  cwd: string,
  oldPath: string,
  newPath: string,
): Promise<{ ok: boolean; oldPath: string; path: string; relativePath: string }> {
  return apiFetch('/api/workspace/rename', {
    method: 'POST',
    body: JSON.stringify({ cwd, oldPath, newPath }),
  });
}

export function deleteWorkspaceEntry(
  cwd: string,
  relPath: string,
): Promise<{ ok: boolean; deleted: string }> {
  const params = new URLSearchParams({ cwd, path: relPath });
  return apiFetch(`/api/workspace/entry?${params.toString()}`, {
    method: 'DELETE',
  });
}

export function grepWorkspaceContent(
  cwd: string,
  query: string,
  opts?: { caseSensitive?: boolean; regex?: boolean; glob?: string },
): Promise<ContentSearchResult> {
  const params = new URLSearchParams({ cwd, q: query });
  if (opts?.caseSensitive) params.set('caseSensitive', '1');
  if (opts?.regex) params.set('regex', '1');
  if (opts?.glob) params.set('glob', opts.glob);
  return apiFetch(`/api/workspace/grep?${params.toString()}`);
}

export function openInExternalApp(
  targetPath: string,
  app: 'vscode' | 'finder',
  line?: number,
): Promise<{ ok: boolean; path: string }> {
  return apiFetch('/api/workspace/open-external', {
    method: 'POST',
    body: JSON.stringify({ path: targetPath, app, line }),
  });
}

export function getGitDiff(
  cwd: string,
  file?: string,
  scope: 'all' | 'staged' | 'unstaged' = 'all',
): Promise<GitSummary> {
  const params = new URLSearchParams({ cwd });
  if (file) params.set('file', file);
  if (scope !== 'all') params.set('scope', scope);
  return apiFetch(`/api/workspace/git-diff?${params.toString()}`);
}

export function getGitCommitDetail(cwd: string, hash: string): Promise<GitCommitDetail> {
  const params = new URLSearchParams({ cwd, hash });
  return apiFetch(`/api/workspace/git-commit?${params.toString()}`);
}

export function gitStage(cwd: string, file?: string): Promise<{ ok: boolean; summary: GitSummary }> {
  return apiFetch('/api/workspace/git/stage', {
    method: 'POST',
    body: JSON.stringify({ cwd, file }),
  });
}

export function gitUnstage(cwd: string, file?: string): Promise<{ ok: boolean; summary: GitSummary }> {
  return apiFetch('/api/workspace/git/unstage', {
    method: 'POST',
    body: JSON.stringify({ cwd, file }),
  });
}

export function gitDiscard(
  cwd: string,
  file: string,
  untracked = false,
): Promise<{ ok: boolean; summary: GitSummary }> {
  return apiFetch('/api/workspace/git/discard', {
    method: 'POST',
    body: JSON.stringify({ cwd, file, untracked }),
  });
}

export function gitCommit(
  cwd: string,
  message: string,
  stageAll = false,
): Promise<{ ok: boolean; output: string; summary: GitSummary }> {
  return apiFetch('/api/workspace/git/commit', {
    method: 'POST',
    body: JSON.stringify({ cwd, message, stageAll }),
  });
}

export function gitCheckout(
  cwd: string,
  branch: string,
  create = false,
): Promise<{ ok: boolean; output: string; summary: GitSummary }> {
  return apiFetch('/api/workspace/git/checkout', {
    method: 'POST',
    body: JSON.stringify({ cwd, branch, create }),
  });
}

export function gitSync(
  cwd: string,
  action: 'pull' | 'push' | 'fetch',
): Promise<{ ok: boolean; output: string; summary: GitSummary }> {
  return apiFetch('/api/workspace/git/sync', {
    method: 'POST',
    body: JSON.stringify({ cwd, action }),
  });
}

export function suggestGitCommitMessage(
  cwd: string,
): Promise<{ ok: boolean; message: string; source: 'ai' | 'heuristic' }> {
  return apiFetch('/api/workspace/git/suggest-commit', {
    method: 'POST',
    body: JSON.stringify({ cwd }),
  });
}

export function getWorkspaceScripts(cwd: string): Promise<WorkspaceScriptsResult> {
  const params = new URLSearchParams({ cwd });
  return apiFetch(`/api/workspace/scripts?${params.toString()}`);
}

export function listCheckpoints(sessionId?: string): Promise<{ checkpoints: CheckpointRecord[] }> {
  const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
  return apiFetch(`/api/checkpoints${q}`);
}

export function createManualCheckpoint(
  cwd: string,
  sessionId: string,
  label?: string,
): Promise<{ ok: boolean; checkpoint: CheckpointRecord }> {
  return apiFetch('/api/checkpoints', {
    method: 'POST',
    body: JSON.stringify({ cwd, sessionId, label }),
  });
}

export function restoreCheckpoint(
  checkpointId: string,
): Promise<{ ok: boolean; restored: CheckpointRecord; backup: CheckpointRecord | null; removedFiles: number }> {
  return apiFetch(`/api/checkpoints/${encodeURIComponent(checkpointId)}/restore`, {
    method: 'POST',
  });
}

export function listWorktrees(cwd: string): Promise<GitWorktreeListResult> {
  const params = new URLSearchParams({ cwd });
  return apiFetch(`/api/workspace/worktrees?${params.toString()}`);
}

export function createWorktree(
  cwd: string,
  branchName: string,
  baseRef?: string,
): Promise<{ ok: boolean; worktree: GitWorktreeItem; list: GitWorktreeListResult }> {
  return apiFetch('/api/workspace/worktrees', {
    method: 'POST',
    body: JSON.stringify({ cwd, branchName, baseRef }),
  });
}

export function getWorktreeDiff(cwd: string, worktreePath: string): Promise<GitWorktreeDiffResult> {
  const params = new URLSearchParams({ cwd, worktreePath });
  return apiFetch(`/api/workspace/worktrees/diff?${params.toString()}`);
}

export function mergeWorktree(
  cwd: string,
  worktreePath: string,
  opts?: { removeAfter?: boolean; autoCommitMessage?: string },
): Promise<{
  ok: boolean;
  output: string;
  mergedBranch: string;
  targetBranch: string;
  removed: boolean;
  list: GitWorktreeListResult;
}> {
  return apiFetch('/api/workspace/worktrees/merge', {
    method: 'POST',
    body: JSON.stringify({ cwd, worktreePath, ...opts }),
  });
}

export function removeWorktree(
  cwd: string,
  worktreePath: string,
  opts?: { force?: boolean; deleteBranch?: boolean },
): Promise<{
  ok: boolean;
  removedPath: string;
  deletedBranch: string | null;
  list: GitWorktreeListResult;
}> {
  return apiFetch('/api/workspace/worktrees', {
    method: 'DELETE',
    body: JSON.stringify({ cwd, worktreePath, ...opts }),
  });
}

export function browseDirectories(
  dirPath?: string,
  includeHidden = false,
): Promise<{ current: string; parent: string | null; directories: { name: string; path: string }[] }> {
  const params = new URLSearchParams();
  if (dirPath) params.set('path', dirPath);
  if (includeHidden) params.set('hidden', '1');
  const q = params.toString() ? `?${params.toString()}` : '';
  return apiFetch(`/api/fs/dirs${q}`);
}

export function getQuickDirectories(): Promise<{
  quick: QuickDirectoryItem[];
  recent: QuickDirectoryItem[];
  trusted: QuickDirectoryItem[];
}> {
  return apiFetch('/api/fs/quick-dirs');
}

export function pickNativeFolder(
  defaultPath?: string,
): Promise<{ cancelled: boolean; path: string | null }> {
  return apiFetch('/api/fs/pick-folder', {
    method: 'POST',
    body: JSON.stringify({ defaultPath }),
  });
}

export function getSettings(): Promise<CliSettingsSnapshot> {
  return apiFetch('/api/settings');
}

export function saveSettings(
  settings: Record<string, unknown>,
): Promise<{ ok: boolean; settingsPath: string; settings: Record<string, unknown> }> {
  return apiFetch('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({ settings }),
  });
}

export function getAgentsOutput(): Promise<{ output: string }> {
  return apiFetch('/api/agents');
}

export function listMcpServers(): Promise<{ output: string; servers: McpServerItem[] }> {
  return apiFetch('/api/mcp');
}

export function addMcpServer(
  body: AddMcpServerRequestBody,
): Promise<{ ok: boolean; message: string; output: string; servers: McpServerItem[] }> {
  return apiFetch('/api/mcp', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function toggleMcpServer(
  name: string,
  enabled: boolean,
): Promise<{ ok: boolean; message: string; output: string; servers: McpServerItem[] }> {
  return apiFetch(`/api/mcp/${encodeURIComponent(name)}/toggle`, {
    method: 'POST',
    body: JSON.stringify({ enabled }),
  });
}

export function removeMcpServer(
  name: string,
): Promise<{ ok: boolean; message: string; output: string; servers: McpServerItem[] }> {
  return apiFetch(`/api/mcp/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  });
}
