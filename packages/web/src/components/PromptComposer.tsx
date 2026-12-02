import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileText,
  ImagePlus,
  SendHorizontal,
  Slash,
  Square,
  X,
  AtSign,
} from 'lucide-react';
import type { AttachmentItem, AvailableCommand, FileEntry, SessionState } from '@agy-client/shared';
import { searchWorkspaceFiles } from '../lib/api';

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function PromptComposer({
  session,
  text,
  onChangeText,
  attachments,
  onChangeAttachments,
  onSend,
  onCancel,
  onError,
}: {
  session: SessionState;
  text: string;
  onChangeText: (next: string) => void;
  attachments: AttachmentItem[];
  onChangeAttachments: (next: AttachmentItem[]) => void;
  onSend: (text: string, attachments: AttachmentItem[]) => Promise<void>;
  onCancel: () => Promise<void>;
  onError?: (msg: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [fileMatches, setFileMatches] = useState<FileEntry[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Detect active `/` command prefix (at start of input without space yet)
  const slashQuery = useMemo(() => {
    const m = /^\/([^\s]*)$/.exec(text);
    return m ? m[1].toLowerCase() : null;
  }, [text]);

  const matchedCommands: AvailableCommand[] = useMemo(() => {
    if (slashQuery === null) return [];
    const list = session.availableCommands || [];
    return list
      .filter(
        (c) =>
          c.name.toLowerCase().includes(slashQuery) ||
          c.description.toLowerCase().includes(slashQuery),
      )
      .slice(0, 12);
  }, [slashQuery, session.availableCommands]);

  // Detect active `@query` at end of input
  const atMatch = useMemo(() => {
    if (slashQuery !== null) return null;
    const m = /(?:^|\s)@([^\s@]*)$/.exec(text);
    return m ? { full: m[0], query: m[1] } : null;
  }, [text, slashQuery]);

  useEffect(() => {
    if (!atMatch) {
      setFileMatches([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchWorkspaceFiles(session.cwd, atMatch.query)
        .then((res) => {
          if (!cancelled) {
            setFileMatches(res.entries.slice(0, 12));
            setHighlightIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) setFileMatches([]);
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [atMatch, session.cwd]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [slashQuery]);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const showSlashMenu = slashQuery !== null && matchedCommands.length > 0;
  const showAtMenu = atMatch !== null && fileMatches.length > 0;

  function applyCommand(cmd: AvailableCommand) {
    onChangeText(`/${cmd.name} `);
    textareaRef.current?.focus();
  }

  function applyFileMention(entry: FileEntry) {
    if (!atMatch) return;
    const nextText = text.replace(/@[^\s@]*$/, '').trimEnd();
    onChangeText(nextText ? `${nextText} ` : '');
    const exists = attachments.some((a) => a.kind === 'file' && a.path === entry.path);
    if (!exists) {
      onChangeAttachments([
        ...attachments,
        {
          kind: 'file',
          path: entry.path,
          uri: `file://${encodeURI(entry.path)}`,
          name: entry.relativePath || entry.name,
        },
      ]);
    }
    setFileMatches([]);
    textareaRef.current?.focus();
  }

  async function addImageFiles(files: FileList | File[]) {
    const next: AttachmentItem[] = [...attachments];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue;
      if (file.size > 15 * 1024 * 1024) {
        onError?.(`图片 "${file.name}" 超过 15MB 限制，已跳过`);
        continue;
      }
      try {
        const base64 = await readFileAsBase64(file);
        next.push({
          kind: 'image',
          mimeType: file.type,
          data: base64,
          name: file.name || 'image.png',
        });
      } catch (err) {
        onError?.(`读取图片失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    onChangeAttachments(next);
  }

  async function handleSubmit() {
    if (sending) return;
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;

    const payloadText = text;
    const payloadAtts = [...attachments];
    onChangeText('');
    onChangeAttachments([]);
    setSending(true);
    try {
      await onSend(payloadText, payloadAtts);
    } catch {
      // Restore draft if submission fails
      onChangeText(payloadText);
      onChangeAttachments(payloadAtts);
    } finally {
      setSending(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (showSlashMenu) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIdx((i) => (i + 1) % matchedCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIdx((i) => (i - 1 + matchedCommands.length) % matchedCommands.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        applyCommand(matchedCommands[highlightIdx] || matchedCommands[0]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onChangeText('');
        return;
      }
    }

    if (showAtMenu) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIdx((i) => (i + 1) % fileMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIdx((i) => (i - 1 + fileMatches.length) % fileMatches.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        applyFileMention(fileMatches[highlightIdx] || fileMatches[0]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setFileMatches([]);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSubmit();
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void addImageFiles(imageFiles);
    }
  }

  function removeAttachment(idx: number) {
    onChangeAttachments(attachments.filter((_, i) => i !== idx));
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 pb-4 pt-1">
      <div className="relative">
        {/* Slash Commands Popover */}
        {showSlashMenu && (
          <div className="absolute bottom-full left-0 right-0 mb-2 max-h-72 overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl z-30">
            <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-zinc-800 text-[11px] font-medium text-zinc-400">
              <Slash className="w-3 h-3 text-indigo-400" />
              <span>Commands & Skills ({matchedCommands.length})</span>
            </div>
            {matchedCommands.map((cmd, idx) => (
              <button
                key={cmd.name}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyCommand(cmd);
                }}
                className={`w-full flex flex-col gap-0.5 px-3 py-2 text-left transition-colors cursor-pointer ${
                  idx === highlightIdx ? 'bg-indigo-600/25 text-zinc-100' : 'hover:bg-zinc-800/70'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-indigo-300">
                    /{cmd.name}
                  </span>
                  {cmd.inputHint && (
                    <span className="font-mono text-[11px] text-zinc-500">{cmd.inputHint}</span>
                  )}
                </div>
                {cmd.description && (
                  <span className="text-[11px] text-zinc-400 line-clamp-1">{cmd.description}</span>
                )}
              </button>
            ))}
          </div>
        )}

        {/* @File Context Popover */}
        {showAtMenu && (
          <div className="absolute bottom-full left-0 right-0 mb-2 max-h-64 overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 shadow-2xl z-30">
            <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-zinc-800 text-[11px] font-medium text-zinc-400">
              <AtSign className="w-3 h-3 text-indigo-400" />
              <span>Attach workspace file</span>
            </div>
            {fileMatches.map((entry, idx) => (
              <button
                key={entry.path}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyFileMention(entry);
                }}
                className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs font-mono transition-colors cursor-pointer ${
                  idx === highlightIdx
                    ? 'bg-indigo-600/25 text-indigo-200'
                    : 'text-zinc-300 hover:bg-zinc-800/70'
                }`}
              >
                <FileText className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                <span className="truncate">{entry.relativePath}</span>
              </button>
            ))}
          </div>
        )}

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer?.files?.length) {
              void addImageFiles(e.dataTransfer.files);
            }
          }}
          className={`rounded-2xl border bg-zinc-900/90 shadow-xl transition-colors ${
            isDragging
              ? 'border-indigo-400 bg-indigo-950/20'
              : 'border-zinc-800 focus-within:border-indigo-500/60'
          }`}
        >
          {/* Attachment Chips */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 px-3 pt-2.5">
              {attachments.map((att, idx) =>
                att.kind === 'image' ? (
                  <div
                    key={idx}
                    className="relative group rounded-lg overflow-hidden border border-zinc-700 bg-zinc-950"
                  >
                    <img
                      src={`data:${att.mimeType};base64,${att.data}`}
                      alt={att.name || 'pasted'}
                      className="h-14 w-14 object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => removeAttachment(idx)}
                      className="absolute top-0.5 right-0.5 rounded-full bg-zinc-950/90 p-0.5 text-zinc-300 hover:text-white cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ) : (
                  <div
                    key={idx}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-950/40 px-2.5 py-1 text-xs font-mono text-indigo-200"
                  >
                    <FileText className="w-3.5 h-3.5 text-indigo-400" />
                    <span className="max-w-48 truncate">{att.name}</span>
                    <button
                      type="button"
                      onClick={() => removeAttachment(idx)}
                      className="text-indigo-300/70 hover:text-white cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ),
              )}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={(e) => onChangeText(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              session.isRunning
                ? 'Agent 运行中：输入内容可实时插话引导（Steer），或点击右侧停止…'
                : '向 Orbit 发送指令… (/ 唤起命令，@ 引用文件，Cmd+V 粘贴截图)'
            }
            className="w-full resize-none bg-transparent px-4 pt-3 pb-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none max-h-52"
          />

          <div className="@container flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
            <div className="flex items-center gap-1 min-w-0">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void addImageFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="上传图片"
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                <ImagePlus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onChangeText(text ? `${text} @` : '@');
                  textareaRef.current?.focus();
                }}
                title="引用工作区文件 (@)"
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                <AtSign className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onChangeText('/');
                  textareaRef.current?.focus();
                }}
                title="浏览 Slash Commands & Skills (/)"
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                <Slash className="w-4 h-4" />
              </button>
              <span className="hidden @[440px]:inline text-[11px] text-zinc-600 ml-1 whitespace-nowrap">
                Enter 发送 · Shift+Enter 换行
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {session.isRunning && (
                <button
                  type="button"
                  onClick={() => void onCancel()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 px-2.5 py-1.5 text-xs font-medium text-rose-200 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop</span>
                </button>
              )}

              <button
                type="button"
                disabled={sending || (!text.trim() && attachments.length === 0)}
                onClick={() => void handleSubmit()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:hover:bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                <SendHorizontal className="w-3.5 h-3.5" />
                <span>{session.isRunning ? 'Steer' : 'Send'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
