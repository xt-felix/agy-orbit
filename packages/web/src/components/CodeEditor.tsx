import { useEffect, useRef } from 'react';
import { EditorState, type Extension } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { oneDark } from '@codemirror/theme-one-dark';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';

export interface CodeSelectionInfo {
  fromLine: number;
  toLine: number;
  text: string;
}

function languageForFile(filename: string): Extension[] {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.tsx')) return [javascript({ typescript: true, jsx: true })];
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return [javascript({ typescript: true })];
  }
  if (lower.endsWith('.jsx')) return [javascript({ jsx: true })];
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return [javascript()];
  }
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return [json()];
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return [css()];
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.svg')) return [html()];
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return [markdown()];
  if (lower.endsWith('.py')) return [python()];
  return [];
}

function buildEditorTheme(resolvedTheme: 'dark' | 'light', fontSize: number): Extension {
  if (resolvedTheme === 'light') {
    return EditorView.theme({
      '&': {
        height: '100%',
        fontSize: `${fontSize}px`,
        backgroundColor: '#ffffff',
        color: '#18181b',
      },
      '.cm-scroller': {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        lineHeight: '1.55',
        overflow: 'auto',
      },
      '.cm-gutters': {
        backgroundColor: '#fafafa',
        borderRight: '1px solid #e4e4e7',
        color: '#a1a1aa',
      },
      '.cm-activeLineGutter': {
        backgroundColor: '#f4f4f5',
        color: '#52525b',
      },
      '.cm-activeLine': {
        backgroundColor: 'rgba(79, 70, 229, 0.06)',
      },
      '.cm-panels': {
        backgroundColor: '#f4f4f5',
        color: '#18181b',
        borderColor: '#e4e4e7',
      },
    });
  }

  return EditorView.theme({
    '&': {
      height: '100%',
      fontSize: `${fontSize}px`,
      backgroundColor: '#09090b',
    },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      lineHeight: '1.55',
      overflow: 'auto',
    },
    '.cm-gutters': {
      backgroundColor: '#09090b',
      borderRight: '1px solid #27272a',
      color: '#52525b',
    },
    '.cm-activeLineGutter': {
      backgroundColor: '#18181b',
      color: '#a1a1aa',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(99, 102, 241, 0.08)',
    },
    '.cm-panels': {
      backgroundColor: '#18181b',
      color: '#e4e4e7',
      borderColor: '#27272a',
    },
  });
}

export function CodeEditor({
  fileKey,
  filename,
  value,
  readOnly = false,
  targetLine,
  resolvedTheme = 'dark',
  fontSize = 12,
  onChange,
  onSave,
  onSelectionChange,
}: {
  fileKey: string;
  filename: string;
  value: string;
  readOnly?: boolean;
  targetLine?: number | null;
  resolvedTheme?: 'dark' | 'light';
  fontSize?: number;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onSelectionChange?: (sel: CodeSelectionInfo | null, cursorLine: number) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onSelRef = useRef(onSelectionChange);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onSelRef.current = onSelectionChange;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const saveBinding = keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          onSaveRef.current();
          return true;
        },
      },
    ]);

    const themeExtensions: Extension[] =
      resolvedTheme === 'light'
        ? [syntaxHighlighting(defaultHighlightStyle, { fallback: true }), buildEditorTheme('light', fontSize)]
        : [oneDark, buildEditorTheme('dark', fontSize)];

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        foldGutter(),
        indentOnInput(),
        bracketMatching(),
        highlightSelectionMatches(),
        ...themeExtensions,
        ...languageForFile(filename),
        EditorState.readOnly.of(readOnly),
        saveBinding,
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const sel = update.state.selection.main;
            const cursorLine = update.state.doc.lineAt(sel.head).number;
            if (sel.empty) {
              onSelRef.current?.(null, cursorLine);
            } else {
              const fromLine = update.state.doc.lineAt(sel.from).number;
              const toLine = update.state.doc.lineAt(sel.to).number;
              const text = update.state.sliceDoc(sel.from, sel.to);
              onSelRef.current?.({ fromLine, toLine, text }, cursorLine);
            }
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Recreate editor instance when switching file tab, theme, fontSize, or readOnly mode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileKey, filename, readOnly, resolvedTheme, fontSize]);

  // Keep doc synced when reverted externally
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  // Jump to targetLine when requested (e.g. from Search match or ToolCall location)
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !targetLine || targetLine < 1) return;
    const clampedLine = Math.min(targetLine, view.state.doc.lines);
    const lineInfo = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
    });
    view.focus();
  }, [targetLine, fileKey]);

  return <div ref={hostRef} className="w-full h-full min-h-0 overflow-hidden" />;
}
