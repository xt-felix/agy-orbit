import { useState } from 'react';
import { ShieldAlert, Check, X, ShieldCheck } from 'lucide-react';
import type { PendingPermissionRequest } from '@agy-client/shared';
import { DiffViewer } from './DiffViewer';

export function PermissionBar({
  requests,
  onResolve,
}: {
  requests: PendingPermissionRequest[];
  onResolve: (requestId: string, optionId: string | null) => Promise<void>;
}) {
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  if (requests.length === 0) return null;

  const current = requests[0];

  async function handleChoose(optionId: string | null) {
    setSubmittingId(current.requestId);
    try {
      await onResolve(current.requestId, optionId);
    } finally {
      setSubmittingId(null);
    }
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 pb-2">
      <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 shadow-lg shadow-amber-950/30 backdrop-blur-sm overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 bg-amber-500/10 border-b border-amber-500/20">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-xs font-semibold text-amber-200">
              Permission Required
            </span>
            {requests.length > 1 && (
              <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                1 / {requests.length}
              </span>
            )}
          </div>
          {current.toolCall.kind && (
            <span className="text-[11px] uppercase tracking-wider font-mono text-amber-300/80">
              {current.toolCall.kind}
            </span>
          )}
        </div>

        <div className="px-4 py-3 space-y-2.5">
          <div className="text-sm font-medium text-zinc-100 font-mono break-all">
            {current.toolCall.title || 'Agent requested tool execution'}
          </div>

          {current.toolCall.locations && current.toolCall.locations.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {current.toolCall.locations.map((loc, idx) => (
                <span
                  key={idx}
                  className="rounded bg-zinc-900/90 border border-zinc-800 px-2 py-0.5 text-xs font-mono text-indigo-300"
                >
                  {loc.path}
                  {loc.line != null ? `:${loc.line}` : ''}
                </span>
              ))}
            </div>
          )}

          {current.toolCall.rawInput !== undefined && (
            <pre className="max-h-36 overflow-auto rounded-lg bg-zinc-950/90 border border-zinc-800/90 p-2.5 text-xs font-mono text-zinc-300 whitespace-pre-wrap break-all">
              {typeof current.toolCall.rawInput === 'string'
                ? current.toolCall.rawInput
                : JSON.stringify(current.toolCall.rawInput, null, 2)}
            </pre>
          )}

          {current.toolCall.content?.map((block, idx) =>
            block.type === 'diff' ? (
              <DiffViewer
                key={idx}
                path={block.path}
                oldText={block.oldText}
                newText={block.newText}
              />
            ) : null,
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {current.options.map((opt) => {
              const isAllowAlways = opt.kind === 'allow_always';
              const isAllow = opt.kind === 'allow_once' || opt.kind.startsWith('allow');
              const isReject = opt.kind.startsWith('reject') || opt.optionId === 'deny';

              const btnCls = isAllowAlways
                ? 'bg-indigo-600 hover:bg-indigo-500 text-white border-indigo-500'
                : isAllow
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500'
                  : isReject
                    ? 'bg-rose-600/20 hover:bg-rose-600/35 text-rose-200 border-rose-500/40'
                    : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border-zinc-700';

              return (
                <button
                  key={opt.optionId}
                  type="button"
                  disabled={submittingId === current.requestId}
                  onClick={() => void handleChoose(opt.optionId)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer ${btnCls}`}
                >
                  {isAllowAlways ? (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  ) : isAllow ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <X className="w-3.5 h-3.5" />
                  )}
                  {opt.name}
                </button>
              );
            })}

            <button
              type="button"
              disabled={submittingId === current.requestId}
              onClick={() => void handleChoose(null)}
              className="ml-auto rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 px-3 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
            >
              Cancel Turn
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
