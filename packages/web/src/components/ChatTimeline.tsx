import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowDown,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  Copy,
  Cpu,
  FileText,
  Info,
  ListTodo,
  Loader2,
  Orbit,
  RotateCcw,
  Search,
  User,
  X,
} from 'lucide-react';
import type { PlanEntry, SessionState, SubagentItem, TimelineItem } from '@agy-client/shared';
import { highlightCodeHtml } from '../lib/highlight';
import { ToolCallCard } from './ToolCallCard';

function CodeBlock({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const rawText = String(children ?? '').replace(/\n$/, '');
  const match = /language-([\w-]+)/.exec(className || '');
  const lang = match?.[1] || '';

  const isInline = !className && !rawText.includes('\n');
  const highlightedHtml = useMemo(
    () => (isInline ? '' : highlightCodeHtml(rawText, lang)),
    [isInline, rawText, lang],
  );

  if (isInline) {
    return <code>{children}</code>;
  }

  function handleCopy() {
    void navigator.clipboard.writeText(rawText).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div className="my-2.5 rounded-lg border border-zinc-800 bg-zinc-950 overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 bg-zinc-900/90 border-b border-zinc-800 text-[11px] text-zinc-400">
        <span className="font-mono">{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 hover:text-zinc-200 transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-3 overflow-x-auto text-xs font-mono leading-5 text-zinc-200">
        <code
          className="hljs"
          dangerouslySetInnerHTML={{ __html: highlightedHtml }}
        />
      </pre>
    </div>
  );
}

function ThoughtBlock({ text, streaming }: { text: string; streaming: boolean }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="my-1.5 rounded-xl border border-zinc-800/70 bg-zinc-900/40 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/30 transition-colors cursor-pointer"
      >
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
        )}
        <Brain
          className={`w-3.5 h-3.5 shrink-0 ${streaming ? 'text-indigo-400 animate-pulse' : 'text-zinc-500'}`}
        />
        <span className="font-medium">
          {streaming ? 'Thinking...' : 'Thought process'}
        </span>
        <span className="ml-auto text-[11px] text-zinc-500 font-mono">
          {text.length} chars
        </span>
      </button>
      {open && (
        <div className="border-t border-zinc-800/60 px-3.5 py-2.5 text-xs text-zinc-400 whitespace-pre-wrap leading-relaxed max-h-80 overflow-y-auto font-mono">
          {text}
        </div>
      )}
    </div>
  );
}

function PlanBanner({ plan }: { plan: PlanEntry[] }) {
  const [open, setOpen] = useState(true);
  if (plan.length === 0) return null;

  const doneCount = plan.filter((p) => p.status === 'completed').length;

  return (
    <div className="sticky top-2 z-10 mb-4 rounded-xl border border-indigo-500/25 bg-zinc-900/95 backdrop-blur-md shadow-lg">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2 text-xs font-medium text-indigo-200 hover:bg-indigo-500/5 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <ListTodo className="w-3.5 h-3.5 text-indigo-400" />
          <span>Agent Plan</span>
          <span className="rounded-full bg-indigo-500/20 px-2 py-0.5 text-[11px] font-mono text-indigo-300">
            {doneCount}/{plan.length}
          </span>
        </div>
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
      </button>
      {open && (
        <div className="border-t border-zinc-800/80 px-3.5 py-2 space-y-1.5">
          {plan.map((entry, idx) => (
            <div key={idx} className="flex items-start gap-2 text-xs">
              {entry.status === 'completed' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              ) : entry.status === 'in_progress' ? (
                <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0 mt-0.5" />
              ) : (
                <Circle className="w-3.5 h-3.5 text-zinc-600 shrink-0 mt-0.5" />
              )}
              <span
                className={
                  entry.status === 'completed'
                    ? 'text-zinc-500 line-through'
                    : entry.status === 'in_progress'
                      ? 'text-zinc-100 font-medium'
                      : 'text-zinc-300'
                }
              >
                {entry.content}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SubagentsBanner({ subagents }: { subagents: SubagentItem[] }) {
  const [open, setOpen] = useState(true);
  if (!subagents || subagents.length === 0) return null;

  return (
    <div className="mb-3 rounded-xl border border-cyan-500/25 bg-zinc-900/90 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2 text-xs font-medium text-cyan-200 hover:bg-cyan-500/5 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <Cpu className="w-3.5 h-3.5 text-cyan-400" />
          <span>Subagents</span>
          <span className="rounded-full bg-cyan-500/20 px-2 py-0.5 text-[11px] font-mono text-cyan-300">
            {subagents.length}
          </span>
        </div>
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
      </button>
      {open && (
        <div className="border-t border-zinc-800/80 px-3.5 py-2 space-y-2">
          {subagents.map((sa) => {
            const isActive = /running|active|working|in_progress/i.test(sa.status);
            return (
              <div key={sa.sessionId} className="flex items-start justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {isActive ? (
                      <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    )}
                    <span className="font-medium text-zinc-200 truncate">{sa.title}</span>
                  </div>
                  {(sa.description || sa.detail) && (
                    <div className="text-[11px] text-zinc-400 pl-5 mt-0.5 truncate">
                      {sa.detail || sa.description}
                    </div>
                  )}
                </div>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-mono text-zinc-400 shrink-0">
                  {sa.status}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AssistantMessageRow({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  function handleCopy() {
    void navigator.clipboard.writeText(text).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div className="group my-3 flex items-start gap-3">
      <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0 mt-0.5">
        <Bot className="w-4 h-4 text-indigo-400" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="markdown-body">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              code({ className, children }) {
                return <CodeBlock className={className}>{children}</CodeBlock>;
              },
            }}
          >
            {text}
          </ReactMarkdown>
        </div>
        <div className="mt-1.5 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-zinc-500 hover:text-zinc-200 hover:bg-zinc-900 transition-colors cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" />
                <span className="text-emerald-400">已复制 Markdown</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>复制 Markdown</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

function extractSearchableText(item: TimelineItem): string {
  if (item.type === 'user' || item.type === 'assistant' || item.type === 'thought' || item.type === 'system') {
    return item.text || '';
  }
  const tc = item.toolCall;
  const parts = [tc.title || '', tc.kind || ''];
  if (tc.rawInput !== undefined) {
    parts.push(typeof tc.rawInput === 'string' ? tc.rawInput : JSON.stringify(tc.rawInput));
  }
  for (const b of tc.content) {
    if (b.type === 'text') parts.push(b.text);
    else if (b.type === 'diff') parts.push(b.path, b.newText);
  }
  if (tc.rawOutput !== undefined) {
    parts.push(typeof tc.rawOutput === 'string' ? tc.rawOutput : JSON.stringify(tc.rawOutput));
  }
  return parts.join('\n');
}

function TimelineRow({
  item,
  isLastStreaming,
  onOpenFile,
  onRestoreCheckpoint,
}: {
  item: TimelineItem;
  isLastStreaming: boolean;
  onOpenFile?: (path: string, line?: number | null) => void;
  onRestoreCheckpoint?: (checkpointId: string) => Promise<void>;
}) {
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);

  if (item.type === 'user') {
    return (
      <div className="group flex justify-end my-4">
        <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-indigo-600/20 border border-indigo-500/30 px-4 py-3 text-sm text-zinc-100">
          <div className="flex items-center justify-between gap-3 text-[11px] font-medium text-indigo-300 mb-1.5">
            <div className="flex items-center gap-1.5">
              <User className="w-3 h-3" />
              <span>You</span>
            </div>

            {item.checkpointId && onRestoreCheckpoint && (
              <div className="flex items-center gap-1">
                {confirmRollback ? (
                  <>
                    <button
                      type="button"
                      disabled={rollingBack}
                      onClick={() => {
                        setRollingBack(true);
                        void onRestoreCheckpoint(item.checkpointId!)
                          .finally(() => {
                            setRollingBack(false);
                            setConfirmRollback(false);
                          });
                      }}
                      className="rounded bg-amber-600 hover:bg-amber-500 px-1.5 py-0.5 text-[10px] text-white cursor-pointer"
                    >
                      {rollingBack ? '回滚中…' : '确认回滚代码'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRollback(false)}
                      className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300 cursor-pointer"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmRollback(true)}
                    title="将工作区代码回滚到此轮对话之前（自动保留回滚前备份）"
                    className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-indigo-300/80 hover:text-amber-300 hover:bg-zinc-900/60 transition-all cursor-pointer"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    <span>回滚代码</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {item.attachments && item.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-2">
              {item.attachments.map((att, idx) =>
                att.kind === 'image' ? (
                  <img
                    key={idx}
                    src={`data:${att.mimeType};base64,${att.data}`}
                    alt={att.name || 'attachment'}
                    className="h-24 w-auto rounded-lg border border-indigo-400/30 object-cover"
                  />
                ) : (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onOpenFile?.(att.path)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-950/60 border border-indigo-500/30 px-2 py-1 text-xs font-mono text-indigo-200 hover:bg-indigo-900/60"
                  >
                    <FileText className="w-3 h-3" />
                    <span>{att.name}</span>
                  </button>
                ),
              )}
            </div>
          )}

          {item.text && <div className="whitespace-pre-wrap leading-relaxed">{item.text}</div>}
        </div>
      </div>
    );
  }

  if (item.type === 'thought') {
    return <ThoughtBlock text={item.text} streaming={isLastStreaming} />;
  }

  if (item.type === 'tool_call') {
    return <ToolCallCard toolCall={item.toolCall} onOpenFile={onOpenFile} />;
  }

  if (item.type === 'system') {
    const cls =
      item.level === 'error'
        ? 'border-rose-500/30 bg-rose-950/30 text-rose-200'
        : item.level === 'warning'
          ? 'border-amber-500/30 bg-amber-950/30 text-amber-200'
          : 'border-zinc-800 bg-zinc-900/60 text-zinc-300';
    return (
      <div className={`my-2 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${cls}`}>
        {item.level === 'error' || item.level === 'warning' ? (
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        ) : (
          <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        )}
        <span className="whitespace-pre-wrap break-words">{item.text}</span>
      </div>
    );
  }

  return <AssistantMessageRow text={item.text} />;
}

const STARTER_PROMPTS = [
  '分析当前工作区的项目结构与核心技术栈',
  '查看当前 Git 状态与最近的改动摘要',
  '帮我检查代码里有没有潜在的性能或安全隐患',
  '/plan 帮我规划一个新功能的实现方案',
];

export function ChatTimeline({
  session,
  searchOpen = false,
  onCloseSearch,
  onQuickPrompt,
  onOpenFile,
  onRestoreCheckpoint,
}: {
  session: SessionState;
  searchOpen?: boolean;
  onCloseSearch?: () => void;
  onQuickPrompt: (prompt: string) => void;
  onOpenFile?: (path: string, line?: number | null) => void;
  onRestoreCheckpoint?: (checkpointId: string) => Promise<void>;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [atBottom, setAtBottom] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  const matchedItemIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!searchOpen || !q) return [];
    return session.timeline
      .filter((item) => extractSearchableText(item).toLowerCase().includes(q))
      .map((item) => item.id);
  }, [session.timeline, searchOpen, searchQuery]);

  const matchedSet = useMemo(() => new Set(matchedItemIds), [matchedItemIds]);
  const activeMatchId = matchedItemIds.length > 0
    ? matchedItemIds[activeMatchIdx % matchedItemIds.length]
    : null;

  useEffect(() => {
    if (searchOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 20);
    } else {
      setSearchQuery('');
      setActiveMatchIdx(0);
    }
  }, [searchOpen]);

  useEffect(() => {
    setActiveMatchIdx(0);
  }, [searchQuery, session.sessionId]);

  useEffect(() => {
    if (!activeMatchId) return;
    const node = rowRefs.current.get(activeMatchId);
    if (node) {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeMatchId, activeMatchIdx]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAtBottom(distance < 80);
  }

  useEffect(() => {
    setAtBottom(true);
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [session.sessionId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !atBottom || searchOpen) return;
    el.scrollTop = el.scrollHeight;
  }, [session.timeline, session.isRunning, atBottom, searchOpen]);

  function scrollToBottom() {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setAtBottom(true);
  }

  return (
    <div className="relative flex-1 min-h-0">
      {/* Floating In-Conversation Search Bar (Cmd+F) */}
      {searchOpen && (
        <div className="absolute top-2.5 right-5 z-20 flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900/95 backdrop-blur-md px-2.5 py-1.5 shadow-xl text-xs">
          <Search className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onCloseSearch?.();
              } else if (e.key === 'Enter' && matchedItemIds.length > 0) {
                e.preventDefault();
                setActiveMatchIdx((i) =>
                  e.shiftKey
                    ? (i - 1 + matchedItemIds.length) % matchedItemIds.length
                    : (i + 1) % matchedItemIds.length,
                );
              }
            }}
            placeholder="在当前会话中搜索消息…"
            className="w-48 bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <span className="font-mono text-[10px] text-zinc-500 min-w-10 text-center">
            {searchQuery.trim()
              ? matchedItemIds.length > 0
                ? `${(activeMatchIdx % matchedItemIds.length) + 1}/${matchedItemIds.length}`
                : '0/0'
              : ''}
          </span>
          <button
            type="button"
            disabled={matchedItemIds.length === 0}
            onClick={() =>
              setActiveMatchIdx((i) => (i - 1 + matchedItemIds.length) % matchedItemIds.length)
            }
            className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-30 cursor-pointer"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={matchedItemIds.length === 0}
            onClick={() => setActiveMatchIdx((i) => (i + 1) % matchedItemIds.length)}
            className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-30 cursor-pointer"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onCloseSearch?.()}
            className="rounded p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="h-full overflow-y-auto px-4 py-4"
      >
        <div className="mx-auto w-full max-w-4xl pb-6">
          <PlanBanner plan={session.plan} />
          <SubagentsBanner subagents={session.subagents} />

          {session.timeline.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <div className="w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center mb-4">
                <Orbit className="w-6 h-6 text-indigo-400" />
              </div>
              <h2 className="text-lg font-semibold text-zinc-100">
                Orbit Session Ready
              </h2>
              <p className="w-full text-xs text-zinc-400 mt-1.5 max-w-md font-mono truncate">
                Workspace: {session.cwd}
              </p>
              <p className="text-xs text-zinc-500 mt-1">
                支持 <span className="text-zinc-300 font-mono">/</span> 快捷命令与技能、
                <span className="text-zinc-300 font-mono">@</span> 引用项目文件、直接粘贴图片截图
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-7 w-full max-w-2xl">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => onQuickPrompt(prompt)}
                    className="rounded-xl border border-zinc-800 bg-zinc-900/60 hover:bg-zinc-800/70 hover:border-zinc-700 px-3.5 py-2.5 text-left text-xs text-zinc-300 transition-colors cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            session.timeline.map((item, idx) => {
              const isMatched = matchedSet.has(item.id);
              const isActiveMatch = activeMatchId === item.id;
              return (
                <div
                  key={item.id}
                  ref={(el) => {
                    if (el) rowRefs.current.set(item.id, el);
                    else rowRefs.current.delete(item.id);
                  }}
                  className={
                    isActiveMatch
                      ? 'rounded-xl ring-2 ring-amber-400/80 bg-amber-500/5 px-1.5 -mx-1.5 transition-all'
                      : isMatched
                        ? 'rounded-xl ring-1 ring-indigo-500/40 px-1.5 -mx-1.5'
                        : undefined
                  }
                >
                  <TimelineRow
                    item={item}
                    isLastStreaming={session.isRunning && idx === session.timeline.length - 1}
                    onOpenFile={onOpenFile}
                    onRestoreCheckpoint={onRestoreCheckpoint}
                  />
                </div>
              );
            })
          )}

          {session.isRunning && (
            <div className="mt-3 flex items-center gap-2 text-xs text-indigo-300/90">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Agent is working… (you can send a steering message or click Stop)</span>
            </div>
          )}

          {!session.isRunning &&
            session.promptSuggestions &&
            session.promptSuggestions.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {session.promptSuggestions.map((sug, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onQuickPrompt(sug)}
                    className="rounded-full border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 px-3 py-1 text-xs text-indigo-200 transition-colors cursor-pointer"
                  >
                    {sug}
                  </button>
                ))}
              </div>
            )}
        </div>
      </div>

      {!atBottom && (
        <button
          type="button"
          onClick={scrollToBottom}
          className="absolute bottom-4 right-6 inline-flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900/95 hover:bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 shadow-lg cursor-pointer"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          <span>Latest</span>
        </button>
      )}
    </div>
  );
}
