import { useState } from 'react';
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileDiff,
  FileText,
  Globe,
  Loader2,
  Search,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { ToolCallItem } from '@agy-client/shared';
import { DiffViewer } from './DiffViewer';

function ToolKindIcon({ kind }: { kind?: string }) {
  const cls = 'w-3.5 h-3.5 shrink-0 text-zinc-400';
  switch (kind) {
    case 'execute':
      return <Terminal className={cls} />;
    case 'read':
      return <FileText className={cls} />;
    case 'edit':
    case 'delete':
    case 'move':
      return <FileDiff className={cls} />;
    case 'search':
      return <Search className={cls} />;
    case 'fetch':
      return <Globe className={cls} />;
    case 'think':
      return <Brain className={cls} />;
    default:
      return <Wrench className={cls} />;
  }
}

function StatusBadge({ status }: { status: ToolCallItem['status'] }) {
  switch (status) {
    case 'pending':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 border border-amber-500/30">
          <Clock className="w-3 h-3" />
          Waiting
        </span>
      );
    case 'in_progress':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-300 border border-indigo-500/30">
          <Loader2 className="w-3 h-3 animate-spin" />
          Running
        </span>
      );
    case 'completed':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 border border-emerald-500/30">
          <CheckCircle2 className="w-3 h-3" />
          Done
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-300 border border-rose-500/30">
          <XCircle className="w-3 h-3" />
          Failed
        </span>
      );
  }
}

function formatJsonPreview(val: unknown): string {
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

export function ToolCallCard({
  toolCall,
  onOpenFile,
}: {
  toolCall: ToolCallItem;
  onOpenFile?: (path: string, line?: number | null) => void;
}) {
  const hasDiff = toolCall.content.some((b) => b.type === 'diff');
  const [expanded, setExpanded] = useState(
    hasDiff || toolCall.status === 'pending' || toolCall.status === 'failed',
  );

  const hasDetails =
    toolCall.rawInput !== undefined ||
    toolCall.rawOutput !== undefined ||
    toolCall.content.length > 0;

  return (
    <div className="my-2 rounded-xl border border-zinc-800/90 bg-zinc-900/60 overflow-hidden transition-colors hover:border-zinc-700/90">
      <button
        type="button"
        onClick={() => hasDetails && setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left hover:bg-zinc-800/40 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {hasDetails ? (
            expanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            )
          ) : (
            <span className="w-3.5 shrink-0" />
          )}
          <ToolKindIcon kind={toolCall.kind} />
          <span className="text-xs font-medium text-zinc-200 truncate font-mono">
            {toolCall.title}
          </span>
          {toolCall.kind && (
            <span className="text-[10px] uppercase tracking-wider text-zinc-500 bg-zinc-800/80 px-1.5 py-0.5 rounded shrink-0">
              {toolCall.kind}
            </span>
          )}
        </div>
        <StatusBadge status={toolCall.status} />
      </button>

      {toolCall.locations.length > 0 && (
        <div className="px-3 pb-2 flex flex-wrap gap-1.5">
          {toolCall.locations.map((loc, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => onOpenFile?.(loc.path, loc.line)}
              className="inline-flex items-center gap-1 rounded-md bg-zinc-800/70 hover:bg-zinc-700/70 px-2 py-0.5 text-[11px] font-mono text-indigo-300 transition-colors"
            >
              <span>{loc.path}</span>
              {loc.line != null && <span className="text-zinc-500">:{loc.line}</span>}
            </button>
          ))}
        </div>
      )}

      {expanded && hasDetails && (
        <div className="border-t border-zinc-800/80 px-3 py-2.5 space-y-2.5 bg-zinc-950/60">
          {toolCall.rawInput !== undefined && (
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1">
                Input
              </div>
              <pre className="max-h-52 overflow-auto rounded-lg bg-zinc-950 border border-zinc-800/80 p-2.5 text-xs font-mono text-zinc-300 whitespace-pre-wrap break-all">
                {formatJsonPreview(toolCall.rawInput)}
              </pre>
            </div>
          )}

          {toolCall.content.length > 0 && (
            <div className="space-y-2">
              {toolCall.content.map((block, idx) => {
                if (block.type === 'diff') {
                  return (
                    <DiffViewer
                      key={idx}
                      path={block.path}
                      oldText={block.oldText}
                      newText={block.newText}
                    />
                  );
                }
                if (block.type === 'text') {
                  return (
                    <div key={idx}>
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1">
                        Output
                      </div>
                      <pre className="max-h-72 overflow-auto rounded-lg bg-zinc-950 border border-zinc-800/80 p-2.5 text-xs font-mono text-zinc-300 whitespace-pre-wrap break-words">
                        {block.text}
                      </pre>
                    </div>
                  );
                }
                if (block.type === 'image') {
                  return (
                    <img
                      key={idx}
                      src={`data:${block.mimeType};base64,${block.data}`}
                      alt="Tool output"
                      className="max-h-64 rounded-lg border border-zinc-800"
                    />
                  );
                }
                return (
                  <div key={idx} className="text-xs font-mono text-zinc-400">
                    Terminal: {block.terminalId}
                  </div>
                );
              })}
            </div>
          )}

          {toolCall.content.length === 0 && toolCall.rawOutput !== undefined && (
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mb-1">
                Result
              </div>
              <pre className="max-h-72 overflow-auto rounded-lg bg-zinc-950 border border-zinc-800/80 p-2.5 text-xs font-mono text-zinc-300 whitespace-pre-wrap break-words">
                {formatJsonPreview(toolCall.rawOutput)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
