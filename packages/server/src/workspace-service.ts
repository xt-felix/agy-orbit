import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type {
  ContentSearchMatch,
  ContentSearchResult,
  FileEntry,
  GitCommitDetail,
  GitCommitItem,
  GitFileChange,
  GitSummary,
  QuickDirectoryItem,
  WorkspaceScriptsResult,
} from '@agy-client/shared';

import { getStateDir } from './preferences-service.js';

const execFileAsync = promisify(execFile);

function getRecentFile(): string {
  return path.join(getStateDir(), 'recent-workspaces.json');
}

export function expandHomePath(inputPath: string): string {
  const trimmed = (inputPath || '').trim();
  if (!trimmed) return os.homedir();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Normalize a workspace or filesystem path that may contain `~`, `file://` URI,
 * or percent-encoded characters (e.g. `agy acp`'s `session/list` returns `%20` /
 * UTF-8 percent-encoded paths for directories containing spaces or CJK text).
 */
export function normalizeFsPath(inputPath: string): string {
  let raw = (inputPath || '').trim();
  if (!raw) return os.homedir();

  if (raw.startsWith('file://')) {
    try {
      raw = fileURLToPath(raw);
    } catch {
      raw = raw.replace(/^file:\/\//, '');
    }
  }

  const expanded = expandHomePath(raw);

  // If the literal path already exists on disk, preserve it as-is
  if (fsSync.existsSync(expanded)) {
    return path.resolve(expanded);
  }

  if (/%[0-9a-fA-F]{2}/.test(expanded)) {
    try {
      const decoded = decodeURIComponent(expanded);
      const decodedExpanded = expandHomePath(decoded);
      if (fsSync.existsSync(decodedExpanded) || decoded !== expanded) {
        return path.resolve(decodedExpanded);
      }
    } catch {
      // Keep original on malformed percent sequence
    }
  }

  return path.resolve(expanded);
}

async function isExistingDirectory(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

export async function recordRecentWorkspace(dirPath: string): Promise<void> {
  const resolved = normalizeFsPath(dirPath);
  const recentFile = getRecentFile();
  try {
    const existing = await getRecentWorkspaces();
    const next = [resolved, ...existing.filter((d) => d !== resolved)].slice(0, 12);
    await fs.mkdir(path.dirname(recentFile), { recursive: true });
    await fs.writeFile(recentFile, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch {
    // Non-fatal persistence error
  }
}

export async function getRecentWorkspaces(): Promise<string[]> {
  try {
    const raw = await fs.readFile(getRecentFile(), 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && (await isExistingDirectory(item))) {
        valid.push(item);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export async function getQuickDirectories(settingsPath: string): Promise<{
  quick: QuickDirectoryItem[];
  recent: QuickDirectoryItem[];
  trusted: QuickDirectoryItem[];
}> {
  const home = os.homedir();
  const candidates = [
    { label: 'Home (~)', path: home },
    { label: 'Desktop', path: path.join(home, 'Desktop') },
    { label: 'Projects', path: path.join(home, 'Projects') },
    { label: 'Documents', path: path.join(home, 'Documents') },
    { label: 'Downloads', path: path.join(home, 'Downloads') },
  ];

  const quick: QuickDirectoryItem[] = [];
  for (const c of candidates) {
    if (await isExistingDirectory(c.path)) {
      quick.push({ label: c.label, path: c.path, category: 'quick' });
    }
  }

  const recentPaths = await getRecentWorkspaces();
  const recent: QuickDirectoryItem[] = recentPaths.map((p) => ({
    label: path.basename(p) || p,
    path: p,
    category: 'recent',
  }));

  const trusted: QuickDirectoryItem[] = [];
  try {
    const raw = await fs.readFile(settingsPath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (Array.isArray(parsed.trustedWorkspaces)) {
      const seen = new Set<string>();
      for (const item of parsed.trustedWorkspaces) {
        if (typeof item !== 'string') continue;
        const resolved = normalizeFsPath(item);
        if (seen.has(resolved)) continue;
        if (await isExistingDirectory(resolved)) {
          seen.add(resolved);
          trusted.push({
            label: path.basename(resolved) || resolved,
            path: resolved,
            category: 'trusted',
          });
        }
      }
    }
  } catch {
    // Ignore missing/unreadable settings.json
  }

  return { quick, recent, trusted };
}

export async function pickNativeDirectory(
  defaultDir?: string,
): Promise<{ cancelled: boolean; path: string | null }> {
  if (process.platform !== 'darwin') {
    throw new Error('Native folder picker is currently supported on macOS only');
  }

  let initialDir = '';
  if (defaultDir && defaultDir.trim()) {
    const resolved = normalizeFsPath(defaultDir);
    if (await isExistingDirectory(resolved)) {
      initialDir = resolved;
    }
  }

  const script = [
    'on run argv',
    '  set promptText to "Choose a workspace folder for Antigravity"',
    '  activate',
    '  if (count of argv) > 0 and item 1 of argv is not "" then',
    '    try',
    '      set defaultLoc to POSIX file (item 1 of argv) as alias',
    '      return POSIX path of (choose folder with prompt promptText default location defaultLoc)',
    '    end try',
    '  end if',
    '  return POSIX path of (choose folder with prompt promptText)',
    'end run',
  ].join('\n');

  try {
    const { stdout } = await execFileAsync('osascript', ['-e', script, '--', initialDir], {
      timeout: 120_000,
    });
    const picked = stdout.trim().replace(/\/+$/, '') || '/';
    return { cancelled: false, path: picked };
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    const msg = `${e.stderr || ''} ${e.message || ''}`;
    if (msg.includes('-128') || /cancel/i.test(msg)) {
      return { cancelled: true, path: null };
    }
    throw new Error(`Failed to open macOS Finder dialog: ${msg.trim()}`);
  }
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  'dist',
  'build',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'target',
]);

async function resolveSafePath(rootCwd: string, relPath = ''): Promise<string> {
  const base = normalizeFsPath(rootCwd);
  const target = path.resolve(base, relPath || '.');
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new Error('Path escapes workspace root');
  }
  const realBase = await fs.realpath(base);
  const realTarget = await fs.realpath(target);
  if (realTarget !== realBase && !realTarget.startsWith(realBase + path.sep)) {
    throw new Error('Path escapes workspace root via symlink');
  }
  return realTarget;
}

export async function listDirectory(rootCwd: string, relPath = ''): Promise<FileEntry[]> {
  const base = await fs.realpath(normalizeFsPath(rootCwd));
  const target = await resolveSafePath(base, relPath);
  const entries = await fs.readdir(target, { withFileTypes: true });

  const results: FileEntry[] = [];
  for (const ent of entries) {
    if (ent.name === '.DS_Store') continue;
    const fullPath = path.join(target, ent.name);
    const relativePath = path.relative(base, fullPath);
    let size: number | undefined;
    if (ent.isFile()) {
      try {
        const st = await fs.stat(fullPath);
        size = st.size;
      } catch {
        // ignore unreadable entries
      }
    }
    results.push({
      name: ent.name,
      path: fullPath,
      relativePath,
      isDirectory: ent.isDirectory(),
      size,
    });
  }

  return results.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export async function searchFiles(
  rootCwd: string,
  query: string,
  limit = 40,
): Promise<FileEntry[]> {
  const base = normalizeFsPath(rootCwd);
  const q = query.trim().toLowerCase();
  const results: FileEntry[] = [];
  let visited = 0;
  const maxVisited = 3000;

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 7 || results.length >= limit || visited >= maxVisited) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const ent of entries) {
      if (results.length >= limit || visited >= maxVisited) break;
      if (ent.name === '.DS_Store') continue;
      if (ent.isDirectory() && IGNORED_DIRS.has(ent.name)) continue;

      visited++;
      const fullPath = path.join(dir, ent.name);
      const relativePath = path.relative(base, fullPath);

      if (ent.isFile()) {
        if (!q || relativePath.toLowerCase().includes(q) || ent.name.toLowerCase().includes(q)) {
          results.push({
            name: ent.name,
            path: fullPath,
            relativePath,
            isDirectory: false,
          });
        }
      } else if (ent.isDirectory()) {
        await walk(fullPath, depth + 1);
      }
    }
  }

  await walk(base, 0);
  return results;
}

export async function readFilePreview(
  rootCwd: string,
  relPath: string,
): Promise<{ path: string; relativePath: string; content: string; truncated: boolean; size: number }> {
  const base = await fs.realpath(normalizeFsPath(rootCwd));
  const target = await resolveSafePath(base, relPath);
  const st = await fs.stat(target);
  if (!st.isFile()) {
    throw new Error('Target is not a file');
  }

  const maxBytes = 512 * 1024;
  const fh = await fs.open(target, 'r');
  try {
    const readSize = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(readSize);
    await fh.read(buf, 0, readSize, 0);

    // Quick binary detection
    if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) {
      return {
        path: target,
        relativePath: path.relative(base, target),
        content: `[Binary file: ${st.size} bytes]`,
        truncated: false,
        size: st.size,
      };
    }

    return {
      path: target,
      relativePath: path.relative(base, target),
      content: buf.toString('utf8'),
      truncated: st.size > maxBytes,
      size: st.size,
    };
  } finally {
    await fh.close();
  }
}

/**
 * Resolve a target path that may not exist yet (for create/write/rename) while still
 * guaranteeing that the nearest existing ancestor cannot escape `rootCwd` via symlink.
 */
async function resolveSafeTargetPath(rootCwd: string, relPath: string): Promise<{
  realBase: string;
  targetPath: string;
  relativePath: string;
}> {
  const cleanRel = (relPath || '').trim();
  if (!cleanRel) {
    throw new Error('Relative path is required');
  }
  const base = normalizeFsPath(rootCwd);
  const realBase = await fs.realpath(base);
  const resolved = path.resolve(realBase, cleanRel);
  if (resolved !== realBase && !resolved.startsWith(realBase + path.sep)) {
    throw new Error('Path escapes workspace root');
  }

  // Walk up until we find an existing ancestor and verify its realpath stays inside realBase
  let probe = resolved;
  while (!fsSync.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fsSync.existsSync(probe)) {
    const realProbe = await fs.realpath(probe);
    if (realProbe !== realBase && !realProbe.startsWith(realBase + path.sep)) {
      throw new Error('Path escapes workspace root via symlink');
    }
  }

  return {
    realBase,
    targetPath: resolved,
    relativePath: path.relative(realBase, resolved),
  };
}

export async function writeWorkspaceFile(
  rootCwd: string,
  relPath: string,
  content: string,
): Promise<{ path: string; relativePath: string; size: number }> {
  if (typeof content !== 'string') {
    throw new Error('File content must be a string');
  }
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > 5 * 1024 * 1024) {
    throw new Error('File exceeds 5MB editor limit');
  }

  const { targetPath, relativePath } = await resolveSafeTargetPath(rootCwd, relPath);
  if (!relativePath || relativePath === '.' || relativePath === '.git' || relativePath.startsWith(`.git${path.sep}`)) {
    throw new Error('Refusing to overwrite protected path');
  }
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, content, 'utf8');
  return { path: targetPath, relativePath, size: bytes };
}

export async function createWorkspaceEntry(
  rootCwd: string,
  relPath: string,
  kind: 'file' | 'dir',
): Promise<{ path: string; relativePath: string; isDirectory: boolean }> {
  const { targetPath, relativePath } = await resolveSafeTargetPath(rootCwd, relPath);
  if (!relativePath || relativePath === '.' || relativePath === '.git' || relativePath.startsWith(`.git${path.sep}`)) {
    throw new Error('Invalid target path');
  }
  if (fsSync.existsSync(targetPath)) {
    throw new Error(`已存在同名文件或目录: ${relativePath}`);
  }
  if (kind === 'dir') {
    await fs.mkdir(targetPath, { recursive: true });
    return { path: targetPath, relativePath, isDirectory: true };
  }
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, '', 'utf8');
  return { path: targetPath, relativePath, isDirectory: false };
}

export async function renameWorkspaceEntry(
  rootCwd: string,
  oldRelPath: string,
  newRelPath: string,
): Promise<{ oldPath: string; path: string; relativePath: string }> {
  const realBase = await fs.realpath(normalizeFsPath(rootCwd));
  const oldAbs = await resolveSafePath(realBase, oldRelPath);
  if (oldAbs === realBase) {
    throw new Error('Cannot rename workspace root');
  }
  const { targetPath: newAbs, relativePath } = await resolveSafeTargetPath(realBase, newRelPath);
  if (!relativePath || relativePath === '.' || relativePath === '.git' || relativePath.startsWith(`.git${path.sep}`)) {
    throw new Error('Invalid destination path');
  }
  if (fsSync.existsSync(newAbs)) {
    throw new Error(`目标路径已存在: ${relativePath}`);
  }
  await fs.mkdir(path.dirname(newAbs), { recursive: true });
  await fs.rename(oldAbs, newAbs);
  return { oldPath: oldAbs, path: newAbs, relativePath };
}

export async function deleteWorkspaceEntry(
  rootCwd: string,
  relPath: string,
): Promise<{ deleted: string }> {
  const realBase = await fs.realpath(normalizeFsPath(rootCwd));
  const targetAbs = await resolveSafePath(realBase, relPath);
  const relativePath = path.relative(realBase, targetAbs);
  if (!relativePath || relativePath === '.' || relativePath === '.git' || relativePath.startsWith(`.git${path.sep}`)) {
    throw new Error('Refusing to delete workspace root or .git');
  }
  await fs.rm(targetAbs, { recursive: true, force: false });
  return { deleted: relativePath };
}

export async function grepWorkspaceContent(
  rootCwd: string,
  query: string,
  opts?: { caseSensitive?: boolean; regex?: boolean; glob?: string; limit?: number },
): Promise<ContentSearchResult> {
  const startedAt = Date.now();
  const q = (query || '').trim();
  const limit = Math.max(1, Math.min(500, opts?.limit ?? 200));
  if (!q) {
    return { query: '', matches: [], truncated: false, engine: 'rg', elapsedMs: 0 };
  }

  const base = await fs.realpath(normalizeFsPath(rootCwd));
  const caseSensitive = Boolean(opts?.caseSensitive);
  const regex = Boolean(opts?.regex);
  const rawGlobs = (opts?.glob || '')
    .split(',')
    .map((g) => g.trim())
    .filter(Boolean);

  // Try ripgrep first for instant IDE-grade speed
  const rgArgs = [
    '--json',
    '--max-count',
    '25',
    '--max-filesize',
    '512K',
    '--hidden',
    '--glob',
    '!.git',
    '--glob',
    '!node_modules',
    '--glob',
    '!dist',
    '--glob',
    '!build',
    '--glob',
    '!.next',
    '--glob',
    '!target',
  ];
  if (!caseSensitive) rgArgs.push('-i');
  if (!regex) rgArgs.push('-F');
  for (const g of rawGlobs) {
    rgArgs.push('--glob', g);
  }
  rgArgs.push('--', q, '.');

  try {
    let stdout = '';
    try {
      const res = await execFileAsync('rg', rgArgs, {
        cwd: base,
        timeout: 8000,
        maxBuffer: 8 * 1024 * 1024,
      });
      stdout = res.stdout;
    } catch (err) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string };
      if (e.code === 'ENOENT') {
        throw err; // Fall through to Node fallback
      }
      if (e.code === 1) {
        // Exit code 1 means zero matches
        return {
          query: q,
          matches: [],
          truncated: false,
          engine: 'rg',
          elapsedMs: Date.now() - startedAt,
        };
      }
      if (e.stdout) {
        stdout = e.stdout;
      } else {
        throw new Error((e.stderr || 'Search failed').trim());
      }
    }

    const matches: ContentSearchMatch[] = [];
    let truncated = false;
    for (const lineStr of stdout.split('\n')) {
      if (!lineStr) continue;
      try {
        const ev = JSON.parse(lineStr) as {
          type?: string;
          data?: {
            path?: { text?: string };
            lines?: { text?: string };
            line_number?: number;
            submatches?: Array<{ start?: number; end?: number }>;
          };
        };
        if (ev.type !== 'match' || !ev.data?.path?.text) continue;
        const rel = ev.data.path.text.replace(/^\.\//, '');
        const lineText = (ev.data.lines?.text || '').replace(/\r?\n$/, '');
        const lineNo = ev.data.line_number || 1;
        const sub = ev.data.submatches?.[0];
        const matchStart = sub?.start ?? 0;
        const matchEnd = sub?.end ?? matchStart;
        matches.push({
          path: path.join(base, rel),
          relativePath: rel,
          line: lineNo,
          column: matchStart + 1,
          text: lineText.length > 300 ? lineText.slice(0, 300) + '…' : lineText,
          matchStart,
          matchEnd,
        });
        if (matches.length >= limit) {
          truncated = true;
          break;
        }
      } catch {
        // ignore unparseable line
      }
    }

    return {
      query: q,
      matches,
      truncated,
      engine: 'rg',
      elapsedMs: Date.now() - startedAt,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }

  // Pure Node fallback if ripgrep is unavailable
  const pattern = regex
    ? new RegExp(q, caseSensitive ? 'g' : 'gi')
    : null;
  const needle = caseSensitive ? q : q.toLowerCase();
  const matches: ContentSearchMatch[] = [];
  let truncated = false;
  let visited = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 8 || matches.length >= limit || visited > 2500) return;
    let ents;
    try {
      ents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      if (matches.length >= limit || visited > 2500) {
        truncated = matches.length >= limit;
        break;
      }
      if (ent.name === '.DS_Store') continue;
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        await walk(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile()) {
        visited++;
        const full = path.join(dir, ent.name);
        try {
          const st = await fs.stat(full);
          if (st.size > 512 * 1024) continue;
          const buf = await fs.readFile(full);
          if (buf.subarray(0, Math.min(buf.length, 2048)).includes(0)) continue;
          const lines = buf.toString('utf8').split(/\r?\n/);
          const rel = path.relative(base, full);
          for (let i = 0; i < lines.length; i++) {
            const text = lines[i];
            let start = -1;
            let end = -1;
            if (pattern) {
              pattern.lastIndex = 0;
              const m = pattern.exec(text);
              if (m) {
                start = m.index;
                end = m.index + m[0].length;
              }
            } else {
              const hay = caseSensitive ? text : text.toLowerCase();
              const idx = hay.indexOf(needle);
              if (idx >= 0) {
                start = idx;
                end = idx + needle.length;
              }
            }
            if (start >= 0) {
              matches.push({
                path: full,
                relativePath: rel,
                line: i + 1,
                column: start + 1,
                text: text.length > 300 ? text.slice(0, 300) + '…' : text,
                matchStart: start,
                matchEnd: end,
              });
              if (matches.length >= limit) {
                truncated = true;
                break;
              }
            }
          }
        } catch {
          // skip unreadable
        }
      }
    }
  }

  await walk(base, 0);
  return {
    query: q,
    matches,
    truncated,
    engine: 'node',
    elapsedMs: Date.now() - startedAt,
  };
}

export async function openInExternalApp(
  targetPath: string,
  app: 'vscode' | 'finder',
  line?: number,
): Promise<{ ok: boolean; path: string }> {
  const resolved = normalizeFsPath(targetPath);
  if (!fsSync.existsSync(resolved)) {
    throw new Error(`Path does not exist: ${resolved}`);
  }
  const st = await fs.stat(resolved);

  if (app === 'finder') {
    if (process.platform !== 'darwin') {
      throw new Error('Reveal in Finder is supported on macOS only');
    }
    const args = st.isDirectory() ? [resolved] : ['-R', resolved];
    await execFileAsync('open', args, { timeout: 5000 });
    return { ok: true, path: resolved };
  }

  // Open in VS Code (`code --goto path:line` or macOS app fallback)
  try {
    const targetArg =
      !st.isDirectory() && typeof line === 'number' && line > 0
        ? `${resolved}:${Math.floor(line)}`
        : resolved;
    const args = !st.isDirectory() && typeof line === 'number' && line > 0
      ? ['--goto', targetArg]
      : [targetArg];
    await execFileAsync('code', args, { timeout: 6000 });
    return { ok: true, path: resolved };
  } catch {
    if (process.platform === 'darwin') {
      await execFileAsync('open', ['-a', 'Visual Studio Code', resolved], { timeout: 6000 });
      return { ok: true, path: resolved };
    }
    throw new Error('VS Code CLI (`code`) not found on PATH');
  }
}

async function synthesizeUntrackedDiff(repoRoot: string, relPath: string): Promise<string> {
  try {
    const preview = await readFilePreview(repoRoot, relPath);
    if (preview.size > 128 * 1024) {
      return `diff --git a/${relPath} b/${relPath}\nnew file\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,1 @@\n+[Untracked file too large to inline: ${preview.size} bytes]`;
    }
    const lines = preview.content.split('\n');
    const addedLines = lines.map((l) => `+${l}`).join('\n');
    return `diff --git a/${relPath} b/${relPath}\nnew file\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${addedLines}`;
  } catch {
    return '';
  }
}

function parseRefs(rawRefs: string): string[] {
  return rawRefs
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);
}

export async function getGitSummary(
  rootCwd: string,
  filePath?: string,
  scope: 'all' | 'staged' | 'unstaged' = 'all',
): Promise<GitSummary> {
  const cwd = normalizeFsPath(rootCwd);
  try {
    // `--show-toplevel` works reliably on subdirectories AND freshly initialized repos with 0 commits
    const { stdout: topLevelOut } = await execFileAsync(
      'git',
      ['rev-parse', '--show-toplevel'],
      { cwd, timeout: 4000 },
    );
    const repoRoot = topLevelOut.trim();
    if (!repoRoot) {
      return {
        isGitRepo: false,
        repoRoot: '',
        branch: '',
        branches: [],
        changes: [],
        diff: '',
        commits: [],
        selectedFile: null,
      };
    }

    // Branch name (handles normal branch, unborn HEAD after `git init`, and detached HEAD)
    let branch = '';
    try {
      const { stdout } = await execFileAsync('git', ['symbolic-ref', '--short', 'HEAD'], {
        cwd: repoRoot,
        timeout: 3000,
      });
      branch = stdout.trim();
    } catch {
      try {
        const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
          cwd: repoRoot,
          timeout: 3000,
        });
        branch = `detached@${stdout.trim()}`;
      } catch {
        branch = 'HEAD (unborn)';
      }
    }

    // Local branches list
    let branches: string[] = [];
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['branch', '--format=%(refname:short)'],
        { cwd: repoRoot, timeout: 3000 },
      );
      branches = stdout
        .split(/\r?\n/)
        .map((b) => b.trim())
        .filter(Boolean);
    } catch {
      // Unborn repo has no branches yet
    }
    if (branch && !branch.startsWith('detached@') && !branch.includes('unborn') && !branches.includes(branch)) {
      branches.unshift(branch);
    }

    // Upstream ahead/behind counts (best effort)
    let ahead: number | undefined;
    let behind: number | undefined;
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['rev-list', '--left-right', '--count', '@{upstream}...HEAD'],
        { cwd: repoRoot, timeout: 2500 },
      );
      const parts = stdout.trim().split(/\s+/);
      if (parts.length === 2) {
        const b = Number(parts[0]);
        const a = Number(parts[1]);
        if (!Number.isNaN(a) && !Number.isNaN(b)) {
          ahead = a;
          behind = b;
        }
      }
    } catch {
      // No upstream tracking branch
    }

    // Status: NUL-delimited `-z` never quotes spaces or octal-escapes Unicode filenames,
    // and `-uall` expands untracked directories into individual clickable files.
    const { stdout: statusOut } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z', '-uall'],
      { cwd: repoRoot, timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
    );

    const changes: GitFileChange[] = [];
    const tokens = statusOut.split('\0');
    for (let i = 0; i < tokens.length; i++) {
      const rec = tokens[i];
      if (!rec || rec.length < 4) continue;
      const x = rec[0];
      const y = rec[1];
      const fp = rec.slice(3);
      let origPath: string | undefined;
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
        const nextToken = tokens[i + 1];
        if (nextToken) {
          origPath = nextToken;
          i++;
        }
      }
      const isUntracked = x === '?' && y === '?';
      const hasStaged = !isUntracked && x !== ' ';
      const hasUnstaged = isUntracked || y !== ' ';
      const status = isUntracked ? '??' : `${x}${y}`.trim() || 'M';
      changes.push({
        path: fp,
        status,
        staged: hasStaged,
        indexStatus: x,
        worktreeStatus: y,
        hasStaged,
        hasUnstaged,
        origPath,
      });
    }

    // Working tree + staged diff (relative to repoRoot so subdirectory workspaces work)
    const cleanFile = filePath?.trim() || null;
    let diff = '';
    try {
      const targetChange = cleanFile ? changes.find((c) => c.path === cleanFile) : null;
      if (cleanFile && targetChange?.status === '??' && scope !== 'staged') {
        diff = await synthesizeUntrackedDiff(repoRoot, cleanFile);
      } else {
        const pathArgs = cleanFile ? ['--', cleanFile] : [];
        const parts: string[] = [];

        if (scope === 'all' || scope === 'staged') {
          const { stdout: stagedOut } = await execFileAsync(
            'git',
            ['-c', 'core.quotepath=false', 'diff', '--cached', '--no-color', ...pathArgs],
            { cwd: repoRoot, timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
          );
          if (stagedOut.trim()) parts.push(stagedOut.trim());
        }

        if (scope === 'all' || scope === 'unstaged') {
          const { stdout: unstagedOut } = await execFileAsync(
            'git',
            ['-c', 'core.quotepath=false', 'diff', '--no-color', ...pathArgs],
            { cwd: repoRoot, timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
          );
          if (unstagedOut.trim()) parts.push(unstagedOut.trim());
        }

        // When showing All files and there are untracked files, include small untracked previews too
        if (!cleanFile && scope !== 'staged') {
          const untracked = changes.filter((c) => c.status === '??').slice(0, 8);
          for (const u of untracked) {
            const synth = await synthesizeUntrackedDiff(repoRoot, u.path);
            if (synth) parts.push(synth);
          }
        }
        diff = parts.join('\n');
      }
    } catch {
      // ignore oversized diff errors
    }

    // Recent commit history (`git log -n 40`); unborn repos cleanly return []
    const commits: GitCommitItem[] = [];
    try {
      const { stdout: logOut } = await execFileAsync(
        'git',
        [
          '-c',
          'core.quotepath=false',
          'log',
          '-n',
          '40',
          '--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%ar%x1f%D%x1e',
        ],
        { cwd: repoRoot, timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
      );

      for (const rawRecord of logOut.split('\x1e')) {
        const rec = rawRecord.trim();
        if (!rec) continue;
        const fields = rec.split('\x1f');
        if (fields.length < 6) continue;
        const [hash, shortHash, subject, author, dateIso, relativeDate, rawRefs = ''] = fields;
        if (!hash) continue;
        commits.push({
          hash,
          shortHash,
          subject,
          author,
          dateIso,
          relativeDate,
          refs: parseRefs(rawRefs),
        });
      }
    } catch {
      // Unborn HEAD (no commits yet)
    }

    return {
      isGitRepo: true,
      repoRoot,
      branch,
      branches,
      ahead,
      behind,
      changes,
      diff,
      commits,
      selectedFile: cleanFile,
    };
  } catch {
    return {
      isGitRepo: false,
      repoRoot: '',
      branch: '',
      branches: [],
      changes: [],
      diff: '',
      commits: [],
      selectedFile: null,
    };
  }
}

async function resolveGitRoot(rootCwd: string): Promise<string> {
  const cwd = normalizeFsPath(rootCwd);
  const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    timeout: 4000,
  });
  const repoRoot = stdout.trim();
  if (!repoRoot) throw new Error('Not a Git repository');
  return repoRoot;
}

async function runGitCommand(repoRoot: string, args: string[], timeout = 15_000): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd: repoRoot,
      timeout,
      maxBuffer: 2 * 1024 * 1024,
    });
    return (stdout || stderr || '').trim();
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    throw new Error((e.stderr || e.stdout || e.message || 'Git command failed').trim());
  }
}

export async function gitStage(rootCwd: string, filePath?: string): Promise<GitSummary> {
  const repoRoot = await resolveGitRoot(rootCwd);
  if (filePath && filePath.trim()) {
    await runGitCommand(repoRoot, ['add', '--', filePath.trim()]);
  } else {
    await runGitCommand(repoRoot, ['add', '-A']);
  }
  return getGitSummary(repoRoot);
}

export async function gitUnstage(rootCwd: string, filePath?: string): Promise<GitSummary> {
  const repoRoot = await resolveGitRoot(rootCwd);
  const cleanFile = filePath?.trim();
  try {
    if (cleanFile) {
      await runGitCommand(repoRoot, ['reset', 'HEAD', '--', cleanFile]);
    } else {
      await runGitCommand(repoRoot, ['reset', 'HEAD']);
    }
  } catch {
    // Fallback for unborn HEAD (before initial commit)
    if (cleanFile) {
      await runGitCommand(repoRoot, ['rm', '--cached', '-r', '--', cleanFile]);
    } else {
      await runGitCommand(repoRoot, ['rm', '--cached', '-r', '.']);
    }
  }
  return getGitSummary(repoRoot);
}

export async function gitDiscard(
  rootCwd: string,
  filePath: string,
  untracked = false,
): Promise<GitSummary> {
  const cleanFile = (filePath || '').trim();
  if (!cleanFile) throw new Error('filePath is required');
  const repoRoot = await resolveGitRoot(rootCwd);
  if (untracked) {
    const absTarget = await resolveSafePath(repoRoot, cleanFile);
    const rel = path.relative(await fs.realpath(repoRoot), absTarget);
    if (!rel || rel === '.' || rel === '.git' || rel.startsWith(`.git${path.sep}`)) {
      throw new Error('Refusing to remove protected path');
    }
    await fs.rm(absTarget, { recursive: true, force: false });
  } else {
    await runGitCommand(repoRoot, ['checkout', '--', cleanFile]);
  }
  return getGitSummary(repoRoot);
}

export async function gitCommit(
  rootCwd: string,
  message: string,
  stageAll = false,
): Promise<{ output: string; summary: GitSummary }> {
  const cleanMsg = (message || '').trim();
  if (!cleanMsg) throw new Error('提交信息不能为空');
  const repoRoot = await resolveGitRoot(rootCwd);
  if (stageAll) {
    await runGitCommand(repoRoot, ['add', '-A']);
  }
  const output = await runGitCommand(repoRoot, ['commit', '-m', cleanMsg]);
  const summary = await getGitSummary(repoRoot);
  return { output, summary };
}

export async function gitCheckout(
  rootCwd: string,
  branch: string,
  create = false,
): Promise<{ output: string; summary: GitSummary }> {
  const cleanBranch = (branch || '').trim();
  if (!cleanBranch || cleanBranch.startsWith('-')) {
    throw new Error('无效的分支名');
  }
  const repoRoot = await resolveGitRoot(rootCwd);
  await runGitCommand(repoRoot, ['check-ref-format', '--branch', cleanBranch]);
  const args = create ? ['checkout', '-b', cleanBranch] : ['checkout', cleanBranch];
  const output = await runGitCommand(repoRoot, args);
  const summary = await getGitSummary(repoRoot);
  return { output, summary };
}

export async function gitSync(
  rootCwd: string,
  action: 'pull' | 'push' | 'fetch',
): Promise<{ output: string; summary: GitSummary }> {
  const repoRoot = await resolveGitRoot(rootCwd);
  let output = '';
  if (action === 'pull') {
    output = await runGitCommand(repoRoot, ['pull', '--ff-only'], 30_000);
  } else if (action === 'fetch') {
    output = await runGitCommand(repoRoot, ['fetch', '--prune'], 30_000);
  } else {
    try {
      output = await runGitCommand(repoRoot, ['push'], 30_000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/no upstream branch|set-upstream/i.test(msg)) {
        output = await runGitCommand(repoRoot, ['push', '--set-upstream', 'origin', 'HEAD'], 30_000);
      } else {
        throw err;
      }
    }
  }
  const summary = await getGitSummary(repoRoot);
  return { output: output || `${action} completed`, summary };
}

export async function getWorkspaceScripts(rootCwd: string): Promise<WorkspaceScriptsResult> {
  const cwd = normalizeFsPath(rootCwd);
  let packageManager: WorkspaceScriptsResult['packageManager'] = 'npm';
  if (fsSync.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) {
    packageManager = 'pnpm';
  } else if (fsSync.existsSync(path.join(cwd, 'yarn.lock'))) {
    packageManager = 'yarn';
  } else if (
    fsSync.existsSync(path.join(cwd, 'bun.lockb')) ||
    fsSync.existsSync(path.join(cwd, 'bun.lock'))
  ) {
    packageManager = 'bun';
  }

  const pkgPath = path.join(cwd, 'package.json');
  try {
    const raw = await fs.readFile(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { scripts?: Record<string, unknown> };
    const scriptsObj = parsed?.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : {};
    const scripts = Object.entries(scriptsObj)
      .filter(([, cmd]) => typeof cmd === 'string' && cmd.trim().length > 0)
      .map(([name, cmd]) => ({ name, command: String(cmd) }));
    return { hasPackageJson: true, packageManager, scripts };
  } catch {
    return { hasPackageJson: false, packageManager, scripts: [] };
  }
}

function buildHeuristicCommitMessage(changes: GitFileChange[]): string {
  if (changes.length === 0) return 'chore: update workspace';
  const hasTests = changes.every((c) => /test|spec/i.test(c.path));
  const hasDocs = changes.every((c) => /\.(md|txt)$/i.test(c.path));
  const allAdded = changes.every((c) => c.status === '??' || c.indexStatus === 'A');
  const type = hasDocs ? 'docs' : hasTests ? 'test' : allAdded ? 'feat' : 'chore';
  const firstBase = path.basename(changes[0].path);
  const dirs = Array.from(
    new Set(
      changes
        .map((c) => c.path.split('/')[0])
        .filter((seg) => seg && !seg.includes('.')),
    ),
  );
  const scope = dirs.length === 1 ? `(${dirs[0]})` : '';
  if (changes.length === 1) {
    return `${type}${scope}: update ${firstBase}`;
  }
  return `${type}${scope}: update ${firstBase} and ${changes.length - 1} more files`;
}

export async function suggestGitCommitMessage(
  rootCwd: string,
  opts?: { env?: NodeJS.ProcessEnv; model?: string | null },
): Promise<{ message: string; source: 'ai' | 'heuristic' }> {
  const repoRoot = await resolveGitRoot(rootCwd);
  const summary = await getGitSummary(repoRoot);
  if (!summary.isGitRepo || summary.changes.length === 0) {
    throw new Error('当前工作区没有未提交更改');
  }

  const stagedChanges = summary.changes.filter((c) => c.hasStaged ?? c.staged);
  const targetChanges = stagedChanges.length > 0 ? stagedChanges : summary.changes;

  let diffText = '';
  try {
    const args =
      stagedChanges.length > 0
        ? ['-c', 'core.quotepath=false', 'diff', '--cached', '--no-color']
        : ['-c', 'core.quotepath=false', 'diff', '--no-color'];
    const { stdout } = await execFileAsync('git', args, {
      cwd: repoRoot,
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    });
    diffText = stdout.trim();
  } catch {
    // ignore
  }

  const fileList = targetChanges
    .slice(0, 30)
    .map((c) => `${c.status} ${c.path}`)
    .join('\n');
  const truncatedDiff = diffText.slice(0, 10_000);

  const prompt = [
    'Generate a single concise Conventional Commit message (e.g. `feat(scope): 简明中文或英文描述`) for the following Git changes.',
    'Rules:',
    '- Output ONLY the commit message text (one line, <= 72 chars), no markdown code fences, no quotes, no explanation.',
    '- Match the style of recent commits if clear, otherwise use concise Chinese or English.',
    '',
    'Changed files:',
    fileList,
    truncatedDiff ? `\nDiff snippet:\n${truncatedDiff}` : '',
  ].join('\n');

  try {
    const cliArgs = [
      '-p',
      prompt,
      '--output-format',
      'text',
      '--disable-slash-commands',
      '--print-timeout',
      '22s',
    ];
    if (opts?.model) {
      cliArgs.push('--model', opts.model);
    }
    const { stdout } = await execFileAsync(process.env.AGY_BIN || 'agy', cliArgs, {
      cwd: repoRoot,
      env: opts?.env || process.env,
      timeout: 25_000,
      maxBuffer: 1024 * 1024,
    });
    const cleaned = stdout
      .replace(/^```[\w-]*\s*/i, '')
      .replace(/```$/i, '')
      .trim()
      .split(/\r?\n/)[0]
      ?.replace(/^["'`]+|["'`]+$/g, '')
      .trim();

    if (cleaned && cleaned.length >= 4 && cleaned.length <= 160) {
      return { message: cleaned, source: 'ai' };
    }
  } catch {
    // Fall back to deterministic heuristic below so the UX never hard-fails
  }

  return {
    message: buildHeuristicCommitMessage(targetChanges),
    source: 'heuristic',
  };
}

export async function getGitCommitDetail(
  rootCwd: string,
  hash: string,
): Promise<GitCommitDetail> {
  const cleanHash = (hash || '').trim();
  if (!/^[0-9a-fA-F]{4,40}$/.test(cleanHash)) {
    throw new Error('Invalid commit hash');
  }
  const cwd = normalizeFsPath(rootCwd);
  const { stdout: topLevelOut } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    timeout: 4000,
  });
  const repoRoot = topLevelOut.trim();

  const { stdout: metaOut } = await execFileAsync(
    'git',
    [
      '-c',
      'core.quotepath=false',
      'show',
      '-s',
      '--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI%x1f%ar%x1f%D',
      cleanHash,
    ],
    { cwd: repoRoot, timeout: 4000 },
  );

  const fields = metaOut.split('\x1f');
  const [
    fullHash = cleanHash,
    shortHash = cleanHash.slice(0, 7),
    subject = '',
    body = '',
    author = '',
    authorEmail = '',
    dateIso = '',
    relativeDate = '',
    rawRefs = '',
  ] = fields;

  const { stdout: statOut } = await execFileAsync(
    'git',
    ['-c', 'core.quotepath=false', 'show', '--stat', '--format=', '--no-color', cleanHash],
    { cwd: repoRoot, timeout: 5000, maxBuffer: 1024 * 1024 },
  );

  let diff = '';
  let truncated = false;
  try {
    const { stdout: patchOut } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=false', 'show', '--format=', '--no-color', '-p', cleanHash],
      { cwd: repoRoot, timeout: 8000, maxBuffer: 4 * 1024 * 1024 },
    );
    const MAX_DIFF_CHARS = 300_000;
    if (patchOut.length > MAX_DIFF_CHARS) {
      diff = patchOut.slice(0, MAX_DIFF_CHARS) + '\n... [diff truncated at 300KB]';
      truncated = true;
    } else {
      diff = patchOut;
    }
  } catch {
    diff = '[Diff too large to display in drawer; inspect in built-in Terminal with `git show`]';
    truncated = true;
  }

  return {
    hash: fullHash.trim(),
    shortHash: shortHash.trim(),
    subject: subject.trim(),
    body: body.trim(),
    author: author.trim(),
    authorEmail: authorEmail.trim(),
    dateIso: dateIso.trim(),
    relativeDate: relativeDate.trim(),
    refs: parseRefs(rawRefs.trim()),
    stat: statOut.trim(),
    diff,
    truncated,
  };
}

export async function browseDirectories(
  dirPath?: string,
  includeHidden = false,
): Promise<{
  current: string;
  parent: string | null;
  directories: { name: string; path: string }[];
}> {
  const current = dirPath?.trim() ? normalizeFsPath(dirPath) : os.homedir();
  const parent = path.dirname(current) !== current ? path.dirname(current) : null;

  const entries = await fs.readdir(current, { withFileTypes: true });
  const directories = entries
    .filter((e) => e.isDirectory() && (includeHidden || !e.name.startsWith('.')))
    .map((e) => ({ name: e.name, path: path.join(current, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { current, parent, directories };
}
