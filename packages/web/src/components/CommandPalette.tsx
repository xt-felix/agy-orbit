import { useEffect, useMemo, useRef, useState } from 'react';
import { Command, FileCode2, Search, X } from 'lucide-react';
import type { FileEntry } from '@agy-client/shared';
import * as api from '../lib/api';

export interface PaletteCommand {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

export function CommandPalette({
  cwd,
  initialMode,
  commands,
  onOpenFile,
  onClose,
}: {
  cwd: string;
  initialMode: 'files' | 'commands';
  commands: PaletteCommand[];
  onOpenFile: (relPath: string) => void;
  onClose: () => void;
}) {
  const [input, setInput] = useState(initialMode === 'commands' ? '>' : '');
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isCommandMode = input.startsWith('>');
  const query = isCommandMode ? input.slice(1).trim().toLowerCase() : input.trim();

  useEffect(() => {
    inputRef.current?.focus();
    const len = inputRef.current?.value.length || 0;
    inputRef.current?.setSelectionRange(len, len);
  }, []);

  useEffect(() => {
    if (isCommandMode) return;
    let cancelled = false;
    setLoadingFiles(true);
    const timer = window.setTimeout(() => {
      void api
        .searchWorkspaceFiles(cwd, query)
        .then((res) => {
          if (!cancelled) {
            setFiles(res.entries.slice(0, 30));
            setActiveIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) setFiles([]);
        })
        .finally(() => {
          if (!cancelled) setLoadingFiles(false);
        });
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cwd, query, isCommandMode]);

  const filteredCommands = useMemo(() => {
    if (!isCommandMode) return [];
    if (!query) return commands;
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(query) ||
        c.category.toLowerCase().includes(query) ||
        c.id.toLowerCase().includes(query),
    );
  }, [commands, isCommandMode, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [input]);

  const totalCount = isCommandMode ? filteredCommands.length : files.length;

  function executeIndex(idx: number) {
    if (isCommandMode) {
      const cmd = filteredCommands[idx];
      if (!cmd) return;
      onClose();
      cmd.run();
    } else {
      const f = files[idx];
      if (!f) return;
      onClose();
      onOpenFile(f.relativePath);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown' && totalCount > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % totalCount);
      return;
    }
    if (e.key === 'ArrowUp' && totalCount > 0) {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + totalCount) % totalCount);
      return;
    }
    if (e.key === 'Enter' && totalCount > 0) {
      e.preventDefault();
      executeIndex(activeIdx);
    }
  }

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-start justify-center pt-[12vh] px-4"
    >
      <div
        onKeyDown={handleKeyDown}
        className="w-full max-w-xl rounded-2xl border border-zinc-700/90 bg-zinc-950 shadow-2xl overflow-hidden flex flex-col max-h-[68vh]"
      >
        {/* Input Row */}
        <div className="px-3.5 py-2.5 border-b border-zinc-800 flex items-center gap-2.5">
          {isCommandMode ? (
            <Command className="w-4 h-4 text-indigo-400 shrink-0" />
          ) : (
            <Search className="w-4 h-4 text-indigo-400 shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              isCommandMode
                ? '输入命令名称搜索工作台操作…'
                : '输入文件名快速打开，或输入 > 切换命令面板…'
            }
            className="flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none font-mono"
          />
          <button
            type="button"
            onClick={() => setInput(isCommandMode ? '' : '>')}
            className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[10px] font-mono text-zinc-400 hover:text-zinc-100 cursor-pointer shrink-0"
          >
            {isCommandMode ? '切到文件' : '> 命令'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-500 hover:text-zinc-200 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
          {isCommandMode ? (
            filteredCommands.length === 0 ? (
              <div className="py-8 text-center text-xs text-zinc-500">没有匹配的命令</div>
            ) : (
              filteredCommands.map((cmd, idx) => (
                <button
                  key={cmd.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => executeIndex(idx)}
                  className={`w-full flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-xs text-left transition-colors cursor-pointer ${
                    idx === activeIdx
                      ? 'bg-indigo-600/25 text-zinc-100'
                      : 'text-zinc-300 hover:bg-zinc-900'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400 shrink-0">
                      {cmd.category}
                    </span>
                    <span className="truncate font-medium">{cmd.label}</span>
                  </div>
                  {cmd.shortcut && (
                    <kbd className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 shrink-0">
                      {cmd.shortcut}
                    </kbd>
                  )}
                </button>
              ))
            )
          ) : loadingFiles && files.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">正在搜索文件…</div>
          ) : files.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">未找到匹配文件</div>
          ) : (
            files.map((f, idx) => (
              <button
                key={f.path}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => executeIndex(idx)}
                className={`w-full flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-mono text-left transition-colors cursor-pointer ${
                  idx === activeIdx
                    ? 'bg-indigo-600/25 text-indigo-100'
                    : 'text-zinc-300 hover:bg-zinc-900'
                }`}
              >
                <FileCode2 className="w-3.5 h-3.5 text-indigo-400/80 shrink-0" />
                <span className="truncate flex-1">{f.relativePath}</span>
              </button>
            ))
          )}
        </div>

        {/* Footer Hints */}
        <div className="px-3.5 py-1.5 border-t border-zinc-800/80 bg-zinc-900/40 flex items-center justify-between text-[10px] text-zinc-500 font-mono">
          <span>↑↓ 选择 · Enter 打开 · Esc 关闭</span>
          <span>⌘P 文件 · ⌘⇧P 命令 · ⌘⇧F 全局搜索</span>
        </div>
      </div>
    </div>
  );
}
