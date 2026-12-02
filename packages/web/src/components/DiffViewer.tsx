import { useMemo, useState } from 'react';
import { ChevronsUpDown, Columns2, FileDiff, Rows2 } from 'lucide-react';

interface DiffLine {
  type: 'context' | 'add' | 'del';
  oldLine?: number;
  newLine?: number;
  text: string;
}

type RenderChunk =
  | { kind: 'line'; line: DiffLine; key: string }
  | { kind: 'fold'; id: string; count: number; lines: DiffLine[] };

const CONTEXT_LINES = 3;

function computeSimpleDiff(oldText: string | null | undefined, newText: string): DiffLine[] {
  const oldLines = oldText ? oldText.split('\n') : [];
  const newLines = newText ? newText.split('\n') : [];

  if (!oldText) {
    return newLines.map((text, idx) => ({
      type: 'add',
      newLine: idx + 1,
      text,
    }));
  }

  if (oldLines.length * newLines.length > 180_000) {
    return [
      ...oldLines.map((text, idx) => ({ type: 'del' as const, oldLine: idx + 1, text })),
      ...newLines.map((text, idx) => ({ type: 'add' as const, newLine: idx + 1, text })),
    ];
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      result.push({ type: 'context', oldLine: i + 1, newLine: j + 1, text: oldLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'del', oldLine: i + 1, text: oldLines[i] });
      i++;
    } else {
      result.push({ type: 'add', newLine: j + 1, text: newLines[j] });
      j++;
    }
  }
  while (i < m) {
    result.push({ type: 'del', oldLine: i + 1, text: oldLines[i] });
    i++;
  }
  while (j < n) {
    result.push({ type: 'add', newLine: j + 1, text: newLines[j] });
    j++;
  }
  return result;
}

function buildFoldedChunks(lines: DiffLine[], showFull: boolean): RenderChunk[] {
  if (showFull || lines.length <= 20) {
    return lines.map((line, idx) => ({ kind: 'line', line, key: `l_${idx}` }));
  }

  const visible = new Uint8Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].type !== 'context') {
      const start = Math.max(0, i - CONTEXT_LINES);
      const end = Math.min(lines.length - 1, i + CONTEXT_LINES);
      for (let k = start; k <= end; k++) visible[k] = 1;
    }
  }

  const chunks: RenderChunk[] = [];
  let i = 0;
  while (i < lines.length) {
    if (visible[i]) {
      chunks.push({ kind: 'line', line: lines[i], key: `l_${i}` });
      i++;
    } else {
      const start = i;
      while (i < lines.length && !visible[i]) i++;
      const hidden = lines.slice(start, i);
      if (hidden.length <= 2) {
        hidden.forEach((line, offset) =>
          chunks.push({ kind: 'line', line, key: `l_${start + offset}` }),
        );
      } else {
        chunks.push({
          kind: 'fold',
          id: `fold_${start}_${i}`,
          count: hidden.length,
          lines: hidden,
        });
      }
    }
  }
  return chunks;
}

interface SplitDiffRow {
  kind: 'header' | 'hunk' | 'pair';
  headerText?: string;
  leftNum?: number;
  leftText?: string;
  leftType?: 'context' | 'del' | 'empty';
  rightNum?: number;
  rightText?: string;
  rightType?: 'context' | 'add' | 'empty';
}

function parseUnifiedToSplit(diff: string): SplitDiffRow[] {
  const lines = diff.split('\n');
  const rows: SplitDiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('new file') ||
      line.startsWith('deleted file') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      if (line.startsWith('diff --git')) {
        rows.push({ kind: 'header', headerText: line.replace(/^diff --git\s+/, '') });
      }
      i++;
      continue;
    }

    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/.exec(line);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      rows.push({ kind: 'hunk', headerText: line });
      i++;
      continue;
    }

    // Collect contiguous del/add block and pair them side-by-side
    if (line.startsWith('-') || line.startsWith('+')) {
      const dels: Array<{ num: number; text: string }> = [];
      const adds: Array<{ num: number; text: string }> = [];
      while (i < lines.length && (lines[i].startsWith('-') || lines[i].startsWith('+'))) {
        if (lines[i].startsWith('--- ') || lines[i].startsWith('+++ ')) break;
        if (lines[i].startsWith('-')) {
          dels.push({ num: oldLine++, text: lines[i].slice(1) });
        } else {
          adds.push({ num: newLine++, text: lines[i].slice(1) });
        }
        i++;
      }
      const maxLen = Math.max(dels.length, adds.length);
      for (let k = 0; k < maxLen; k++) {
        const d = dels[k];
        const a = adds[k];
        rows.push({
          kind: 'pair',
          leftNum: d?.num,
          leftText: d?.text,
          leftType: d ? 'del' : 'empty',
          rightNum: a?.num,
          rightText: a?.text,
          rightType: a ? 'add' : 'empty',
        });
      }
      continue;
    }

    if (line.startsWith(' ') || line === '') {
      const txt = line.startsWith(' ') ? line.slice(1) : '';
      rows.push({
        kind: 'pair',
        leftNum: oldLine > 0 ? oldLine++ : undefined,
        leftText: txt,
        leftType: 'context',
        rightNum: newLine > 0 ? newLine++ : undefined,
        rightText: txt,
        rightType: 'context',
      });
    } else if (line.startsWith('\\ No newline')) {
      rows.push({ kind: 'hunk', headerText: line });
    }
    i++;
  }

  return rows;
}

export function UnifiedDiffText({ diff }: { diff: string }) {
  const [mode, setMode] = useState<'unified' | 'split'>(() => {
    try {
      return localStorage.getItem('agy_diff_view_mode') === 'split' ? 'split' : 'unified';
    } catch {
      return 'unified';
    }
  });

  const lines = useMemo(() => diff.split('\n'), [diff]);
  const splitRows = useMemo(
    () => (mode === 'split' ? parseUnifiedToSplit(diff) : []),
    [diff, mode],
  );

  function switchMode(next: 'unified' | 'split') {
    setMode(next);
    try {
      localStorage.setItem('agy_diff_view_mode', next);
    } catch {
      // ignore
    }
  }

  if (!diff.trim()) {
    return <div className="p-4 text-xs text-zinc-500">No diff changes.</div>;
  }

  return (
    <div className="flex flex-col">
      <div className="px-3 py-1.5 bg-zinc-900/60 border-b border-zinc-800/80 flex items-center justify-between gap-2 text-[11px]">
        <span className="text-zinc-500 font-mono">Diff View</span>
        <div className="inline-flex items-center rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
          <button
            type="button"
            onClick={() => switchMode('unified')}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors cursor-pointer ${
              mode === 'unified'
                ? 'bg-indigo-600/25 text-indigo-200'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Rows2 className="w-3 h-3" />
            <span>Unified</span>
          </button>
          <button
            type="button"
            onClick={() => switchMode('split')}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors cursor-pointer ${
              mode === 'split'
                ? 'bg-indigo-600/25 text-indigo-200'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Columns2 className="w-3 h-3" />
            <span>Split</span>
          </button>
        </div>
      </div>

      {mode === 'unified' ? (
        <div className="overflow-x-auto font-mono text-xs leading-5">
          {lines.map((line, idx) => {
            let cls = 'text-zinc-300';
            if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
              cls = 'bg-zinc-900/90 text-indigo-300 font-semibold';
            } else if (line.startsWith('@@')) {
              cls = 'bg-indigo-950/40 text-indigo-300';
            } else if (line.startsWith('+')) {
              cls = 'bg-emerald-950/45 text-emerald-300';
            } else if (line.startsWith('-')) {
              cls = 'bg-rose-950/45 text-rose-300';
            }
            return (
              <div key={idx} className={`px-3 whitespace-pre ${cls}`}>
                {line || ' '}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-x-auto font-mono text-[11px] leading-5">
          <div className="min-w-[540px]">
            {splitRows.map((row, idx) => {
              if (row.kind === 'header') {
                return (
                  <div
                    key={idx}
                    className="px-3 py-1 bg-zinc-900/90 border-y border-zinc-800/80 text-indigo-300 font-semibold truncate"
                  >
                    {row.headerText}
                  </div>
                );
              }
              if (row.kind === 'hunk') {
                return (
                  <div
                    key={idx}
                    className="px-3 py-0.5 bg-indigo-950/40 text-indigo-300/90 truncate"
                  >
                    {row.headerText}
                  </div>
                );
              }
              const leftCls =
                row.leftType === 'del'
                  ? 'bg-rose-950/45 text-rose-200'
                  : row.leftType === 'empty'
                    ? 'bg-zinc-950/70 text-zinc-700'
                    : 'text-zinc-400';
              const rightCls =
                row.rightType === 'add'
                  ? 'bg-emerald-950/45 text-emerald-200'
                  : row.rightType === 'empty'
                    ? 'bg-zinc-950/70 text-zinc-700'
                    : 'text-zinc-400';
              return (
                <div key={idx} className="grid grid-cols-2 border-b border-zinc-900/40">
                  <div className={`flex min-w-0 border-r border-zinc-800/80 ${leftCls}`}>
                    <span className="w-9 shrink-0 select-none text-right pr-1.5 text-zinc-600 border-r border-zinc-800/60">
                      {row.leftNum ?? ''}
                    </span>
                    <span className="px-2 whitespace-pre overflow-x-hidden text-ellipsis">
                      {row.leftText ?? ' '}
                    </span>
                  </div>
                  <div className={`flex min-w-0 ${rightCls}`}>
                    <span className="w-9 shrink-0 select-none text-right pr-1.5 text-zinc-600 border-r border-zinc-800/60">
                      {row.rightNum ?? ''}
                    </span>
                    <span className="px-2 whitespace-pre overflow-x-hidden text-ellipsis">
                      {row.rightText ?? ' '}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function DiffRow({ line }: { line: DiffLine }) {
  const rowCls =
    line.type === 'add'
      ? 'bg-emerald-950/40 text-emerald-200'
      : line.type === 'del'
        ? 'bg-rose-950/40 text-rose-200'
        : 'text-zinc-400';
  const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
  return (
    <div className={`flex ${rowCls}`}>
      <span className="w-10 shrink-0 select-none text-right pr-2 text-zinc-600 border-r border-zinc-800/70">
        {line.oldLine ?? ''}
      </span>
      <span className="w-10 shrink-0 select-none text-right pr-2 text-zinc-600 border-r border-zinc-800/70">
        {line.newLine ?? ''}
      </span>
      <span className="w-5 shrink-0 select-none text-center opacity-70">{prefix}</span>
      <span className="pr-3 whitespace-pre">{line.text || ' '}</span>
    </div>
  );
}

export function DiffViewer({
  path,
  oldText,
  newText,
}: {
  path: string;
  oldText?: string | null;
  newText: string;
}) {
  const [showFull, setShowFull] = useState(false);
  const [expandedFolds, setExpandedFolds] = useState<Record<string, boolean>>({});
  const lines = useMemo(() => computeSimpleDiff(oldText, newText), [oldText, newText]);
  const added = useMemo(() => lines.filter((l) => l.type === 'add').length, [lines]);
  const removed = useMemo(() => lines.filter((l) => l.type === 'del').length, [lines]);
  const chunks = useMemo(() => buildFoldedChunks(lines, showFull), [lines, showFull]);
  const hasFolds = useMemo(() => chunks.some((c) => c.kind === 'fold'), [chunks]);

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-zinc-900/90 border-b border-zinc-800 text-xs">
        <div className="flex items-center gap-1.5 min-w-0">
          <FileDiff className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span className="font-mono text-zinc-200 truncate">{path}</span>
        </div>
        <div className="flex items-center gap-2.5 shrink-0 font-mono text-[11px]">
          <span className="text-emerald-400">+{added}</span>
          <span className="text-rose-400">-{removed}</span>
          {(hasFolds || showFull) && lines.length > 20 && (
            <button
              type="button"
              onClick={() => setShowFull((v) => !v)}
              className="rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 px-1.5 py-0.5 text-[10px] text-zinc-300 font-sans cursor-pointer"
            >
              {showFull ? 'Compact' : 'Full'}
            </button>
          )}
        </div>
      </div>

      <div className="max-h-96 overflow-auto font-mono text-xs leading-5">
        {chunks.map((chunk) => {
          if (chunk.kind === 'line') {
            return <DiffRow key={chunk.key} line={chunk.line} />;
          }
          if (expandedFolds[chunk.id]) {
            return (
              <div key={chunk.id}>
                {chunk.lines.map((line, idx) => (
                  <DiffRow key={`${chunk.id}_${idx}`} line={line} />
                ))}
              </div>
            );
          }
          return (
            <button
              key={chunk.id}
              type="button"
              onClick={() =>
                setExpandedFolds((prev) => ({ ...prev, [chunk.id]: true }))
              }
              className="w-full flex items-center justify-center gap-1.5 py-1 bg-zinc-900/80 hover:bg-zinc-800/80 border-y border-zinc-800/80 text-[11px] font-sans text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
            >
              <ChevronsUpDown className="w-3 h-3" />
              <span>Expand {chunk.count} unchanged lines</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
