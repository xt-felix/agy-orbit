import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileCode2, RefreshCw, Search } from 'lucide-react';
import type { ContentSearchMatch, ContentSearchResult } from '@agy-client/shared';
import * as api from '../lib/api';

export function SearchPanel({
  cwd,
  onOpenFileAtLine,
  onToast,
}: {
  cwd: string;
  onOpenFileAtLine: (relPath: string, line: number) => void;
  onToast: (level: 'error' | 'info' | 'success', text: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [glob, setGlob] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ContentSearchResult | null>(null);
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setResult(null);
  }, [cwd]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResult(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      void api
        .grepWorkspaceContent(cwd, q, { caseSensitive, regex, glob: glob.trim() || undefined })
        .then((res) => {
          if (!cancelled) {
            setResult(res);
            setCollapsedFiles({});
          }
        })
        .catch((err) => {
          if (!cancelled) {
            onToast('error', err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cwd, query, caseSensitive, regex, glob, onToast]);

  const grouped = useMemo(() => {
    const map = new Map<string, ContentSearchMatch[]>();
    for (const m of result?.matches || []) {
      const list = map.get(m.relativePath) || [];
      list.push(m);
      map.set(m.relativePath, list);
    }
    return Array.from(map.entries());
  }, [result]);

  function renderHighlightedLine(m: ContentSearchMatch) {
    const start = Math.max(0, Math.min(m.text.length, m.matchStart));
    const end = Math.max(start, Math.min(m.text.length, m.matchEnd));
    if (end <= start) return <span>{m.text}</span>;
    return (
      <>
        <span>{m.text.slice(0, start)}</span>
        <mark className="rounded-sm bg-amber-500/30 text-amber-200 px-0.5">
          {m.text.slice(start, end)}
        </mark>
        <span>{m.text.slice(end)}</span>
      </>
    );
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col text-xs">
      {/* Search Controls */}
      <div className="p-2.5 border-b border-zinc-800 space-y-2 bg-zinc-900/40 shrink-0">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="全局搜索代码内容… (Cmd+Shift+F)"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 pl-8 pr-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
            />
          </div>
          <button
            type="button"
            onClick={() => setCaseSensitive((v) => !v)}
            title="区分大小写 (Match Case)"
            className={`rounded-lg border px-2 py-1.5 font-mono text-[11px] font-semibold cursor-pointer ${
              caseSensitive
                ? 'border-indigo-500/50 bg-indigo-600/25 text-indigo-200'
                : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setRegex((v) => !v)}
            title="正则表达式 (Use Regular Expression)"
            className={`rounded-lg border px-2 py-1.5 font-mono text-[11px] font-semibold cursor-pointer ${
              regex
                ? 'border-indigo-500/50 bg-indigo-600/25 text-indigo-200'
                : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
            }`}
          >
            .*
          </button>
        </div>

        <input
          type="text"
          value={glob}
          onChange={(e) => setGlob(e.target.value)}
          placeholder="可选文件过滤 Glob，如 *.ts, *.tsx, !*.test.ts"
          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
        />

        {result && (
          <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500 px-0.5">
            <span>
              {result.matches.length} 处匹配 · {grouped.length} 个文件
              {result.truncated ? ' (已截断)' : ''}
            </span>
            <span>
              {result.engine} · {result.elapsedMs}ms
            </span>
          </div>
        )}
      </div>

      {/* Results List */}
      <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
        {loading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-zinc-500">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            <span>正在搜索工作区…</span>
          </div>
        ) : !query.trim() ? (
          <div className="py-10 px-4 text-center text-zinc-500 space-y-1">
            <Search className="w-5 h-5 mx-auto text-zinc-600 mb-1" />
            <div>输入关键词跨文件全文搜索</div>
            <div className="text-[11px] text-zinc-600">
              点击任意匹配行可直接打开编辑器并跳转到该行
            </div>
          </div>
        ) : grouped.length === 0 ? (
          <div className="py-10 text-center text-zinc-500">未找到匹配项</div>
        ) : (
          grouped.map(([relPath, matches]) => {
            const collapsed = Boolean(collapsedFiles[relPath]);
            return (
              <div key={relPath} className="rounded-lg border border-zinc-800/70 bg-zinc-900/30 overflow-hidden">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedFiles((prev) => ({ ...prev, [relPath]: !prev[relPath] }))
                  }
                  className="w-full flex items-center gap-1.5 px-2 py-1.5 bg-zinc-900/70 hover:bg-zinc-800/70 text-left cursor-pointer"
                >
                  {collapsed ? (
                    <ChevronRight className="w-3 h-3 text-zinc-500 shrink-0" />
                  ) : (
                    <ChevronDown className="w-3 h-3 text-zinc-500 shrink-0" />
                  )}
                  <FileCode2 className="w-3.5 h-3.5 text-indigo-400/90 shrink-0" />
                  <span className="font-mono text-[11px] text-zinc-200 truncate flex-1">
                    {relPath}
                  </span>
                  <span className="rounded-full bg-zinc-800 px-1.5 py-0.5 text-[10px] font-mono text-zinc-400 shrink-0">
                    {matches.length}
                  </span>
                </button>

                {!collapsed && (
                  <div className="divide-y divide-zinc-800/50">
                    {matches.map((m, idx) => (
                      <button
                        key={`${m.line}_${m.column}_${idx}`}
                        type="button"
                        onClick={() => onOpenFileAtLine(m.relativePath, m.line)}
                        className="w-full flex items-start gap-2 px-2.5 py-1.5 hover:bg-indigo-600/15 text-left font-mono text-[11px] cursor-pointer transition-colors"
                      >
                        <span className="text-zinc-500 shrink-0 w-9 text-right select-none">
                          {m.line}
                        </span>
                        <span className="text-zinc-300 truncate flex-1">
                          {renderHighlightedLine(m)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
