import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm, type ILink, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  MessageSquarePlus,
  Minus,
  Play,
  Plus,
  RotateCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { WorkspaceScriptsResult } from '@agy-client/shared';
import * as api from '../lib/api';

interface TerminalTabItem {
  id: string;
  cwd: string;
  title: string;
  reconnectKey: number;
}

const DARK_XTERM_THEME: ITheme = {
  background: '#09090b',
  foreground: '#e4e4e7',
  cursor: '#818cf8',
  selectionBackground: 'rgba(99, 102, 241, 0.35)',
  black: '#18181b',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#e4e4e7',
  brightBlack: '#52525b',
  brightRed: '#fca5a5',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#fafafa',
};

const LIGHT_XTERM_THEME: ITheme = {
  background: '#fafafa',
  foreground: '#18181b',
  cursor: '#4f46e5',
  selectionBackground: 'rgba(79, 70, 229, 0.22)',
  black: '#18181b',
  red: '#dc2626',
  green: '#16a34a',
  yellow: '#ca8a04',
  blue: '#2563eb',
  magenta: '#9333ea',
  cyan: '#0891b2',
  white: '#e4e4e7',
  brightBlack: '#71717a',
  brightRed: '#ef4444',
  brightGreen: '#22c55e',
  brightYellow: '#eab308',
  brightBlue: '#3b82f6',
  brightMagenta: '#a855f7',
  brightCyan: '#06b6d4',
  brightWhite: '#ffffff',
};

// Matches `src/App.tsx:42:10`, `./foo/bar.ts:12`, `/abs/file.py:8`, `src/foo.ts(18,5)`
const FILE_LINK_RE =
  /(?:^|[\s"'(`[])((?:\.{0,2}\/)?[a-zA-Z0-9_@.\-\/]+\.[a-zA-Z0-9]{1,10})(?::(\d+)(?::\d+)?|\((\d+),\s*\d+\))/g;

function basename(p: string): string {
  const clean = p.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) || '/' : clean || '.';
}

function XTermInstance({
  tab,
  active,
  visible,
  resolvedTheme,
  fontSize,
  onOpenFileAtLine,
  onRegisterHandle,
}: {
  tab: TerminalTabItem;
  active: boolean;
  visible: boolean;
  resolvedTheme: 'dark' | 'light';
  fontSize: number;
  onOpenFileAtLine?: (path: string, line: number) => void;
  onRegisterHandle: (id: string, handle: { term: XTerm; sendInput: (data: string) => void } | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const onOpenFileRef = useRef(onOpenFileAtLine);
  onOpenFileRef.current = onOpenFileAtLine;
  const [exitedCode, setExitedCode] = useState<number | null>(null);
  const [disconnected, setDisconnected] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    setExitedCode(null);
    setDisconnected(false);

    const term = new XTerm({
      cursorBlink: true,
      fontSize,
      lineHeight: 1.35,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      theme: resolvedTheme === 'light' ? LIGHT_XTERM_THEME : DARK_XTERM_THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);

    // Allow global workbench shortcuts even when focused inside xterm
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.ctrlKey && ev.key === '`') return false;
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'p') return false;
      if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.key.toLowerCase() === 'f') return false;
      return true;
    });

    // Clickable file:line links inside terminal output (e.g. tsc / vite / vitest stack traces)
    const linkDisp = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const line = term.buffer.active.getLine(bufferLineNumber - 1);
        if (!line) {
          callback(undefined);
          return;
        }
        const text = line.translateToString(true);
        if (!text) {
          callback(undefined);
          return;
        }
        const links: ILink[] = [];
        FILE_LINK_RE.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = FILE_LINK_RE.exec(text)) !== null) {
          const filePath = m[1];
          const lineNum = Number(m[2] || m[3] || 1);
          if (!filePath || filePath.startsWith('http://') || filePath.startsWith('https://')) {
            continue;
          }
          const matchText = m[0];
          const pathOffset = matchText.indexOf(filePath);
          const startCol = m.index + pathOffset + 1;
          const endCol = m.index + matchText.length;
          const cleanPath = filePath.replace(/^\.\//, '');
          links.push({
            range: {
              start: { x: startCol, y: bufferLineNumber },
              end: { x: endCol, y: bufferLineNumber },
            },
            text: `${cleanPath}:${lineNum}`,
            activate: () => {
              onOpenFileRef.current?.(cleanPath, lineNum);
            },
          });
        }
        callback(links.length > 0 ? links : undefined);
      },
    });

    termRef.current = term;
    fitRef.current = fit;

    try {
      fit.fit();
    } catch {
      // container may start hidden
    }

    const token = api.getAuthToken();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams({
      token,
      cwd: tab.cwd,
      cols: String(term.cols || 100),
      rows: String(term.rows || 20),
    });
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/terminal?${params.toString()}`);
    wsRef.current = ws;

    const sendInput = (data: string) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    };

    onRegisterHandle(tab.id, { term, sendInput });

    const sendResize = () => {
      if (ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };

    ws.onopen = () => {
      try {
        fit.fit();
      } catch {
        // ignore
      }
      sendResize();
    };

    let exitedNormally = false;
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          data?: string;
          code?: number;
        };
        if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
        } else if (msg.type === 'exit') {
          exitedNormally = true;
          setExitedCode(msg.code ?? 0);
          term.writeln(`\r\n\x1b[90m[Process exited with code ${msg.code ?? 0}]\x1b[0m`);
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
        if (!exitedNormally) {
          setDisconnected(true);
          term.writeln('\r\n\x1b[33m[Terminal disconnected — click ↻ on tab to reconnect]\x1b[0m');
        }
      }
    };

    const dataSub = term.onData((data) => {
      sendInput(data);
    });

    const resizeObserver = new ResizeObserver(() => {
      if (container.clientWidth > 0 && container.clientHeight > 0) {
        try {
          fit.fit();
          sendResize();
        } catch {
          // ignore
        }
      }
    });
    resizeObserver.observe(container);

    return () => {
      onRegisterHandle(tab.id, null);
      linkDisp.dispose();
      resizeObserver.disconnect();
      dataSub.dispose();
      ws.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      wsRef.current = null;
    };
    // Theme & fontSize are updated dynamically in the effect below without killing running shells
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id, tab.cwd, tab.reconnectKey, onRegisterHandle]);

  // Dynamically apply theme & fontSize without restarting the PTY process
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = resolvedTheme === 'light' ? LIGHT_XTERM_THEME : DARK_XTERM_THEME;
    term.options.fontSize = fontSize;
    try {
      fitRef.current?.fit();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    } catch {
      // ignore
    }
  }, [resolvedTheme, fontSize]);

  useEffect(() => {
    if (active && visible && fitRef.current && termRef.current) {
      const timer = window.setTimeout(() => {
        try {
          fitRef.current?.fit();
          if (wsRef.current?.readyState === WebSocket.OPEN && termRef.current) {
            wsRef.current.send(
              JSON.stringify({
                type: 'resize',
                cols: termRef.current.cols,
                rows: termRef.current.rows,
              }),
            );
          }
          termRef.current?.focus();
        } catch {
          // ignore
        }
      }, 40);
      return () => clearTimeout(timer);
    }
  }, [active, visible]);

  return (
    <div
      className={`relative w-full h-full ${active ? 'block' : 'hidden'}`}
      data-terminal-exited={exitedCode !== null ? '1' : '0'}
      data-terminal-disconnected={disconnected ? '1' : '0'}
    >
      <div ref={containerRef} className="w-full h-full px-2 py-1.5" />
    </div>
  );
}

export function TerminalPanel({
  cwd,
  open,
  resolvedTheme,
  fontSize,
  onClose,
  onSendToChat,
  onOpenFileAtLine,
}: {
  cwd: string;
  open: boolean;
  resolvedTheme: 'dark' | 'light';
  fontSize: number;
  onClose: () => void;
  onSendToChat?: (snippet: string) => void;
  onOpenFileAtLine?: (path: string, line: number) => void;
}) {
  const [tabs, setTabs] = useState<TerminalTabItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [scriptsInfo, setScriptsInfo] = useState<WorkspaceScriptsResult | null>(null);

  const handleRegistryRef = useRef<
    Map<string, { term: XTerm; sendInput: (data: string) => void }>
  >(new Map());

  const registerHandle = useRef(
    (id: string, handle: { term: XTerm; sendInput: (data: string) => void } | null) => {
      if (handle) handleRegistryRef.current.set(id, handle);
      else handleRegistryRef.current.delete(id);
    },
  ).current;

  const [height, setHeight] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('agy_terminal_height'));
      if (saved >= 160 && saved <= 560) return saved;
    } catch {
      // ignore
    }
    return 260;
  });

  // Lazily spawn the first terminal tab the first time the panel opens
  useEffect(() => {
    if (open && tabs.length === 0) {
      const id = `term_${Date.now()}`;
      setTabs([{ id, cwd, title: basename(cwd), reconnectKey: 0 }]);
      setActiveId(id);
    }
  }, [open, tabs.length, cwd]);

  // Load package.json scripts whenever panel is open or workspace changes
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void api
      .getWorkspaceScripts(cwd)
      .then((res) => {
        if (!cancelled) setScriptsInfo(res);
      })
      .catch(() => {
        if (!cancelled) setScriptsInfo(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, cwd]);

  function addTab() {
    const id = `term_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    setTabs((prev) => [...prev, { id, cwd, title: basename(cwd), reconnectKey: 0 }]);
    setActiveId(id);
  }

  function closeTab(id: string) {
    const next = tabs.filter((t) => t.id !== id);
    setTabs(next);
    if (activeId === id) {
      setActiveId(next[next.length - 1]?.id || null);
    }
    if (next.length === 0) {
      onClose();
    }
  }

  function restartTab(id: string) {
    setTabs((prev) =>
      prev.map((t) =>
        t.id === id ? { ...t, cwd, title: basename(cwd), reconnectKey: t.reconnectKey + 1 } : t,
      ),
    );
  }

  function runPackageScript(scriptName: string) {
    if (!scriptsInfo || !activeId) return;
    const handle = handleRegistryRef.current.get(activeId);
    if (!handle) return;
    const pm = scriptsInfo.packageManager;
    const cmd = pm === 'yarn' ? `yarn ${scriptName}\n` : `${pm} run ${scriptName}\n`;
    handle.sendInput(cmd);
    handle.term.focus();
  }

  function handleSendTerminalToChat() {
    if (!onSendToChat || !activeId) return;
    const handle = handleRegistryRef.current.get(activeId);
    if (!handle) return;
    const { term } = handle;

    let text = term.getSelection().trim();
    let label = '终端选中内容';
    if (!text) {
      const buf = term.buffer.active;
      const lines: string[] = [];
      const total = buf.length;
      for (let i = Math.max(0, total - 35); i < total; i++) {
        const line = buf.getLine(i);
        if (line) lines.push(line.translateToString(true));
      }
      text = lines.join('\n').trim();
      label = '终端最近输出';
    }
    if (!text) return;
    onSendToChat(`${label}：\n\`\`\`sh\n${text}\n\`\`\`\n请帮我分析或修复上述输出中的问题。`);
  }

  function startResize(e: React.MouseEvent) {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    let latestH = startH;

    function onMove(ev: MouseEvent) {
      latestH = Math.max(160, Math.min(560, startH + (startY - ev.clientY)));
      setHeight(latestH);
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try {
        localStorage.setItem('agy_terminal_height', String(latestH));
      } catch {
        // ignore
      }
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  if (tabs.length === 0 && !open) return null;

  return (
    <section
      style={{ height: open ? `${height}px` : '0px' }}
      className={`relative shrink-0 border-t border-zinc-800/90 bg-zinc-950 flex flex-col overflow-hidden ${
        open ? '' : 'hidden'
      }`}
    >
      {/* Top drag handle */}
      <div
        onMouseDown={startResize}
        title="拖拽调整终端高度"
        className="absolute left-0 right-0 top-0 h-1.5 -translate-y-1/2 cursor-row-resize hover:bg-indigo-500/40 active:bg-indigo-500/60 transition-colors z-20"
      />

      {/* Tab Header */}
      <div className="h-9 shrink-0 px-2.5 border-b border-zinc-800/80 bg-zinc-900/60 flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1 overflow-x-auto min-w-0">
          <Terminal className="w-3.5 h-3.5 text-indigo-400 shrink-0 mr-1" />
          {tabs.map((tab, idx) => {
            const isActive = tab.id === activeId;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveId(tab.id)}
                className={`group inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-mono cursor-pointer transition-colors shrink-0 ${
                  isActive
                    ? 'bg-zinc-800 text-zinc-100 border border-zinc-700'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50 border border-transparent'
                }`}
              >
                <span>
                  zsh #{idx + 1} · {tab.title}
                </span>
                <button
                  type="button"
                  title="在当前目录重开此终端"
                  onClick={(e) => {
                    e.stopPropagation();
                    restartTab(tab.id);
                  }}
                  className="opacity-60 hover:opacity-100 text-zinc-400 hover:text-indigo-300 cursor-pointer"
                >
                  <RotateCw className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  title="关闭终端标签"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  className="opacity-60 hover:opacity-100 text-zinc-400 hover:text-rose-400 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={addTab}
            title="新建终端标签（当前工作区目录）"
            className="rounded-md p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onSendToChat && (
            <button
              type="button"
              onClick={handleSendTerminalToChat}
              title="将终端选中文本（或最近输出）一键发送到对话上下文"
              className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-600/15 hover:bg-indigo-600/25 px-2 py-0.5 text-[11px] text-indigo-200 transition-colors cursor-pointer mr-1"
            >
              <MessageSquarePlus className="w-3 h-3" />
              <span className="hidden sm:inline">发给 Agent</span>
            </button>
          )}
          <span className="hidden md:inline text-[10px] text-zinc-500 font-mono mr-1">
            Ctrl+` 隐藏
          </span>
          <button
            type="button"
            onClick={onClose}
            title="隐藏终端面板（后台保持运行）"
            className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setTabs([]);
              setActiveId(null);
              onClose();
            }}
            title="关闭并终止全部终端进程"
            className="rounded p-1 text-zinc-400 hover:text-rose-400 hover:bg-zinc-800 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Quick package.json Scripts Strip */}
      {scriptsInfo?.hasPackageJson && scriptsInfo.scripts.length > 0 && (
        <div className="px-2.5 py-1 border-b border-zinc-800/70 bg-zinc-900/30 flex items-center gap-1.5 overflow-x-auto shrink-0 text-[11px]">
          <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500 shrink-0">
            {scriptsInfo.packageManager} scripts:
          </span>
          {scriptsInfo.scripts.slice(0, 12).map((sc) => (
            <button
              key={sc.name}
              type="button"
              onClick={() => runPackageScript(sc.name)}
              title={`${scriptsInfo.packageManager} run ${sc.name}\n$ ${sc.command}`}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 hover:border-indigo-500/40 px-2 py-0.5 font-mono text-[10.5px] text-zinc-300 hover:text-indigo-200 transition-colors cursor-pointer shrink-0"
            >
              <Play className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
              <span>{sc.name}</span>
            </button>
          ))}
        </div>
      )}

      {/* Live XTerm panes */}
      <div className="flex-1 min-h-0 bg-zinc-950 overflow-hidden">
        {tabs.map((tab) => (
          <XTermInstance
            key={`${tab.id}_${tab.reconnectKey}`}
            tab={tab}
            active={tab.id === activeId}
            visible={open}
            resolvedTheme={resolvedTheme}
            fontSize={fontSize}
            onOpenFileAtLine={onOpenFileAtLine}
            onRegisterHandle={registerHandle}
          />
        ))}
      </div>
    </section>
  );
}
