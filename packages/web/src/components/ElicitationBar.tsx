import { useEffect, useState } from 'react';
import { Check, ExternalLink, HelpCircle, X } from 'lucide-react';
import type { ElicitationFieldSchema, PendingElicitationRequest } from '@agy-client/shared';

function initFieldValues(fields: ElicitationFieldSchema[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.defaultValue !== undefined) {
      values[f.key] = f.defaultValue;
    } else if (f.type === 'boolean') {
      values[f.key] = false;
    } else if (f.type === 'array') {
      values[f.key] = [];
    } else if (f.options && f.options.length > 0) {
      values[f.key] = f.options[0].value;
    } else {
      values[f.key] = '';
    }
  }
  return values;
}

export function ElicitationBar({
  requests,
  onResolve,
}: {
  requests: PendingElicitationRequest[];
  onResolve: (
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, unknown>,
  ) => Promise<void>;
}) {
  const current = requests[0] || null;
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (current) {
      setValues(initFieldValues(current.fields));
    }
  }, [current?.requestId]);

  if (!current) return null;

  async function handleAction(action: 'accept' | 'decline' | 'cancel') {
    setSubmitting(true);
    try {
      if (action === 'accept') {
        const cleaned: Record<string, unknown> = {};
        for (const f of current.fields) {
          const val = values[f.key];
          if (f.type === 'number' || f.type === 'integer') {
            const num = Number(val);
            if (!Number.isNaN(num)) cleaned[f.key] = f.type === 'integer' ? Math.trunc(num) : num;
          } else if (f.type === 'boolean') {
            cleaned[f.key] = Boolean(val);
          } else if (f.type === 'array') {
            cleaned[f.key] = Array.isArray(val) ? val.map(String) : [];
          } else {
            cleaned[f.key] = String(val ?? '');
          }
        }
        await onResolve(current.requestId, 'accept', cleaned);
      } else {
        await onResolve(current.requestId, action);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 pb-2">
      <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/25 shadow-lg shadow-indigo-950/30 backdrop-blur-sm overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 bg-indigo-500/15 border-b border-indigo-500/25">
          <div className="flex items-center gap-2 min-w-0">
            <HelpCircle className="w-4 h-4 text-indigo-400 shrink-0" />
            <span className="text-xs font-semibold text-indigo-200 truncate">
              {current.title || 'Agent Question'}
            </span>
            {requests.length > 1 && (
              <span className="rounded-full bg-indigo-500/25 px-2 py-0.5 text-[11px] font-medium text-indigo-200">
                1 / {requests.length}
              </span>
            )}
          </div>
          <span className="text-[10px] uppercase tracking-wider font-mono text-indigo-300/80">
            {current.mode}
          </span>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleAction('accept');
          }}
          className="px-4 py-3 space-y-3 text-xs"
        >
          <div className="text-sm text-zinc-100 whitespace-pre-wrap">{current.message}</div>
          {current.description && (
            <div className="text-xs text-zinc-400">{current.description}</div>
          )}

          {current.mode === 'url' && current.url && (
            <a
              href={current.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-600/20 px-3 py-1.5 text-xs text-indigo-200 hover:bg-indigo-600/35"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span className="truncate max-w-md">{current.url}</span>
            </a>
          )}

          {current.fields.length > 0 && (
            <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
              {current.fields.map((field) => {
                const label = field.title || field.key;
                const val = values[field.key];

                if (field.type === 'array' && field.options) {
                  const selected = Array.isArray(val) ? val.map(String) : [];
                  return (
                    <div key={field.key} className="space-y-1.5">
                      <div className="font-medium text-zinc-200">
                        {label}
                        {field.required && <span className="text-rose-400 ml-1">*</span>}
                      </div>
                      {field.description && (
                        <div className="text-[11px] text-zinc-400">{field.description}</div>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {field.options.map((opt) => {
                          const checked = selected.includes(opt.value);
                          return (
                            <label
                              key={opt.value}
                              className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 cursor-pointer transition-colors ${
                                checked
                                  ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-100'
                                  : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  const next = checked
                                    ? selected.filter((v) => v !== opt.value)
                                    : [...selected, opt.value];
                                  setValues((prev) => ({ ...prev, [field.key]: next }));
                                }}
                                className="accent-indigo-500"
                              />
                              <span className="truncate">{opt.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                }

                if (field.type === 'string' && field.options) {
                  return (
                    <div key={field.key} className="space-y-1.5">
                      <div className="font-medium text-zinc-200">
                        {label}
                        {field.required && <span className="text-rose-400 ml-1">*</span>}
                      </div>
                      {field.description && (
                        <div className="text-[11px] text-zinc-400">{field.description}</div>
                      )}
                      <div className="space-y-1.5">
                        {field.options.map((opt) => {
                          const checked = String(val ?? '') === opt.value;
                          return (
                            <label
                              key={opt.value}
                              className={`flex items-center gap-2 rounded-lg border px-3 py-2 cursor-pointer transition-colors ${
                                checked
                                  ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-100'
                                  : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700'
                              }`}
                            >
                              <input
                                type="radio"
                                name={`elicit_${current.requestId}_${field.key}`}
                                checked={checked}
                                onChange={() =>
                                  setValues((prev) => ({ ...prev, [field.key]: opt.value }))
                                }
                                className="accent-indigo-500"
                              />
                              <span>{opt.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                }

                if (field.type === 'boolean') {
                  return (
                    <label
                      key={field.key}
                      className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 cursor-pointer"
                    >
                      <div>
                        <div className="font-medium text-zinc-200">{label}</div>
                        {field.description && (
                          <div className="text-[11px] text-zinc-400">{field.description}</div>
                        )}
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(val)}
                        onChange={(e) =>
                          setValues((prev) => ({ ...prev, [field.key]: e.target.checked }))
                        }
                        className="accent-indigo-500"
                      />
                    </label>
                  );
                }

                return (
                  <div key={field.key} className="space-y-1">
                    <label className="font-medium text-zinc-200 block">
                      {label}
                      {field.required && <span className="text-rose-400 ml-1">*</span>}
                    </label>
                    {field.description && (
                      <div className="text-[11px] text-zinc-400">{field.description}</div>
                    )}
                    <input
                      type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
                      required={field.required}
                      value={String(val ?? '')}
                      onChange={(e) =>
                        setValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                      className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-zinc-100 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Submit</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleAction('decline')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 px-3 py-1.5 text-xs text-zinc-300 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Decline</span>
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleAction('cancel')}
              className="ml-auto rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 px-3 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
