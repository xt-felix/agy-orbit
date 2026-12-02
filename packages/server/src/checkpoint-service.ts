import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CheckpointRecord } from '@agy-client/shared';
import { getStateDir } from './preferences-service.js';
import { normalizeFsPath } from './workspace-service.js';

const execFileAsync = promisify(execFile);
const MAX_CHECKPOINTS = 200;

function getCheckpointsFile(): string {
  return path.join(getStateDir(), 'checkpoints.json');
}

let cache: CheckpointRecord[] | null = null;
let cachedFilePath = '';

function loadStore(): CheckpointRecord[] {
  const cpFile = getCheckpointsFile();
  if (cache && cachedFilePath === cpFile) return cache;
  cachedFilePath = cpFile;
  try {
    const raw = fsSync.readFileSync(cpFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      cache = parsed.filter(
        (x): x is CheckpointRecord =>
          Boolean(x && typeof x.id === 'string' && typeof x.treeHash === 'string' && typeof x.repoRoot === 'string'),
      );
      return cache;
    }
  } catch {
    // file may not exist yet
  }
  cache = [];
  return cache;
}

async function saveStore(items: CheckpointRecord[]): Promise<void> {
  const cpFile = getCheckpointsFile();
  const trimmed = items.slice(-MAX_CHECKPOINTS);
  cache = trimmed;
  cachedFilePath = cpFile;
  try {
    await fs.mkdir(path.dirname(cpFile), { recursive: true });
    await fs.writeFile(cpFile, JSON.stringify(trimmed, null, 2) + '\n', 'utf8');
  } catch {
    // non-fatal persistence failure
  }
}

async function resolveGitRoot(rootCwd: string): Promise<string | null> {
  const cwd = normalizeFsPath(rootCwd);
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      timeout: 3000,
    });
    const root = stdout.trim();
    return root || null;
  } catch {
    return null;
  }
}

/**
 * Create a non-invasive Git tree snapshot of the entire working tree (tracked + untracked
 * non-ignored files) using a temporary GIT_INDEX_FILE, without touching `.git/index`, `HEAD`,
 * or the user's stash stack.
 */
export async function createCheckpoint(
  rootCwd: string,
  sessionId: string,
  label: string,
  isAutoBackup = false,
): Promise<CheckpointRecord | null> {
  const repoRoot = await resolveGitRoot(rootCwd);
  if (!repoRoot) return null;

  const tmpIndex = path.join(os.tmpdir(), `agy_cp_idx_${crypto.randomBytes(8).toString('hex')}`);
  const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };

  try {
    // Seed temp index from HEAD if repo already has commits (unborn HEAD skips cleanly)
    try {
      await execFileAsync('git', ['read-tree', 'HEAD'], { cwd: repoRoot, env, timeout: 4000 });
    } catch {
      // Unborn HEAD
    }

    await execFileAsync('git', ['add', '-A'], { cwd: repoRoot, env, timeout: 8000 });
    const { stdout } = await execFileAsync('git', ['write-tree'], {
      cwd: repoRoot,
      env,
      timeout: 5000,
    });
    const treeHash = stdout.trim();
    if (!/^[0-9a-f]{40}$/i.test(treeHash)) return null;

    const record: CheckpointRecord = {
      id: `cp_${crypto.randomBytes(6).toString('hex')}`,
      sessionId,
      repoRoot,
      treeHash,
      label: (label || 'Checkpoint').trim().slice(0, 80),
      createdAt: new Date().toISOString(),
      isAutoBackup,
    };

    const items = loadStore();
    items.push(record);
    await saveStore(items);
    return record;
  } catch {
    return null;
  } finally {
    await fs.rm(tmpIndex, { force: true }).catch(() => {});
  }
}

export function listCheckpoints(sessionId?: string): CheckpointRecord[] {
  const items = loadStore();
  const filtered = sessionId ? items.filter((c) => c.sessionId === sessionId) : items;
  return [...filtered].reverse();
}

export async function restoreCheckpoint(checkpointId: string): Promise<{
  restored: CheckpointRecord;
  backup: CheckpointRecord | null;
  removedFiles: number;
}> {
  const items = loadStore();
  const target = items.find((c) => c.id === checkpointId);
  if (!target) {
    throw new Error(`Checkpoint not found: ${checkpointId}`);
  }

  const { repoRoot, treeHash } = target;
  if (!fsSync.existsSync(repoRoot)) {
    throw new Error(`Repository directory no longer exists: ${repoRoot}`);
  }

  // Verify git tree object still exists
  const { stdout: objType } = await execFileAsync('git', ['cat-file', '-t', treeHash], {
    cwd: repoRoot,
    timeout: 3000,
  });
  if (objType.trim() !== 'tree') {
    throw new Error('Checkpoint tree object is no longer available in Git object store');
  }

  // Safety net: automatically create a backup snapshot before reverting
  const backup = await createCheckpoint(
    repoRoot,
    target.sessionId,
    `回滚前自动备份 (${target.label})`,
    true,
  );

  // Determine files currently present (tracked + untracked non-ignored) vs snapshot tree
  const { stdout: currentFilesRaw } = await execFileAsync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: repoRoot, timeout: 6000, maxBuffer: 8 * 1024 * 1024 },
  );
  const { stdout: treeFilesRaw } = await execFileAsync(
    'git',
    ['ls-tree', '-r', '--name-only', '-z', treeHash],
    { cwd: repoRoot, timeout: 6000, maxBuffer: 8 * 1024 * 1024 },
  );

  const snapshotSet = new Set(treeFilesRaw.split('\0').filter(Boolean));
  const currentFiles = Array.from(new Set(currentFilesRaw.split('\0').filter(Boolean)));
  const realRoot = await fs.realpath(repoRoot);

  // Remove files created after the checkpoint
  let removedFiles = 0;
  for (const rel of currentFiles) {
    if (snapshotSet.has(rel)) continue;
    const abs = path.resolve(realRoot, rel);
    if (!abs.startsWith(realRoot + path.sep)) continue;
    try {
      await fs.rm(abs, { force: true });
      removedFiles++;
    } catch {
      // ignore already removed
    }
  }

  // Restore all files from snapshot tree using a temporary GIT_INDEX_FILE
  const tmpIndex = path.join(os.tmpdir(), `agy_cp_restore_${crypto.randomBytes(8).toString('hex')}`);
  const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
  try {
    await execFileAsync('git', ['read-tree', treeHash], { cwd: repoRoot, env, timeout: 5000 });
    await execFileAsync('git', ['checkout-index', '-a', '-f'], { cwd: repoRoot, env, timeout: 10_000 });
  } finally {
    await fs.rm(tmpIndex, { force: true }).catch(() => {});
  }

  return { restored: target, backup, removedFiles };
}
