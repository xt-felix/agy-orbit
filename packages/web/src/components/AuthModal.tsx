import { useEffect, useState } from 'react';
import { KeyRound, Loader2, X } from 'lucide-react';
import type { AuthMethodInfo } from '@agy-client/shared';

export function AuthModal({
  methods,
  required,
  onAuthenticate,
  onClose,
}: {
  methods: AuthMethodInfo[];
  required: boolean;
  onAuthenticate: (methodId: string, apiKey?: string) => Promise<void>;
  onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState(methods[0]?.id || 'oauth-personal');
  const [apiKey, setApiKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (methods.length > 0 && !methods.some((m) => m.id === selectedId)) {
      setSelectedId(methods[0].id);
    }
  }, [methods, selectedId]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await onAuthenticate(
        selectedId,
        selectedId === 'gemini-api-key' ? apiKey.trim() || undefined : undefined,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Orbit Authentication</h2>
          </div>
          {!required && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3">
          <p className="text-xs text-zinc-400">
            选择一种认证方式登录 <code className="text-zinc-200">agy acp</code>（也可以直接在终端运行{' '}
            <code className="text-zinc-200">agy acp --login</code> 后重试）。
          </p>

          <div className="space-y-2">
            {methods.map((m) => (
              <label
                key={m.id}
                className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition-colors ${
                  selectedId === m.id
                    ? 'border-indigo-500/60 bg-indigo-500/10'
                    : 'border-zinc-800 bg-zinc-900/50 hover:border-zinc-700'
                }`}
              >
                <input
                  type="radio"
                  name="authMethod"
                  value={m.id}
                  checked={selectedId === m.id}
                  onChange={() => setSelectedId(m.id)}
                  className="mt-0.5 accent-indigo-500"
                />
                <div>
                  <div className="text-xs font-medium text-zinc-100">{m.name}</div>
                  {m.description && (
                    <div className="text-[11px] text-zinc-400 mt-0.5">{m.description}</div>
                  )}
                </div>
              </label>
            ))}
          </div>

          {selectedId === 'gemini-api-key' && (
            <div className="space-y-1">
              <label className="text-xs text-zinc-300 block">
                GEMINI_API_KEY（留空则使用当前环境变量）
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="AIza... (仅保存在当前子进程内存中，不落盘)"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-indigo-500"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            {!required && (
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-900 cursor-pointer"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white cursor-pointer"
            >
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Authenticate</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
