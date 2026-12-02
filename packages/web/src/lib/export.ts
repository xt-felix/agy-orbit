import type { SessionState } from '@agy-client/shared';

export function exportSessionToMarkdown(session: SessionState): string {
  const lines: string[] = [];
  lines.push(`# ${session.title || 'Orbit Conversation'}`);
  lines.push('');
  lines.push(`- **Session ID**: \`${session.sessionId}\``);
  lines.push(`- **Workspace**: \`${session.cwd}\``);
  if (session.updatedAt) {
    lines.push(`- **Updated**: ${session.updatedAt}`);
  }
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const item of session.timeline) {
    if (item.type === 'user') {
      lines.push('## User');
      lines.push('');
      if (item.attachments && item.attachments.length > 0) {
        for (const att of item.attachments) {
          if (att.kind === 'file') {
            lines.push(`- Attached file: \`${att.name}\``);
          } else {
            lines.push(`- Attached image: \`${att.name || att.mimeType}\``);
          }
        }
        lines.push('');
      }
      if (item.text) {
        lines.push(item.text);
        lines.push('');
      }
    } else if (item.type === 'thought') {
      lines.push('<details>');
      lines.push('<summary>Thought Process</summary>');
      lines.push('');
      lines.push(item.text);
      lines.push('');
      lines.push('</details>');
      lines.push('');
    } else if (item.type === 'tool_call') {
      const tc = item.toolCall;
      lines.push(`### Tool: \`${tc.title}\` (${tc.status})`);
      lines.push('');
      if (tc.rawInput !== undefined) {
        lines.push('```json');
        lines.push(
          typeof tc.rawInput === 'string' ? tc.rawInput : JSON.stringify(tc.rawInput, null, 2),
        );
        lines.push('```');
        lines.push('');
      }
      for (const block of tc.content) {
        if (block.type === 'text') {
          lines.push('```text');
          lines.push(block.text);
          lines.push('```');
          lines.push('');
        } else if (block.type === 'diff') {
          lines.push(`Diff: \`${block.path}\``);
          lines.push('```diff');
          if (block.oldText) {
            for (const l of block.oldText.split('\n')) lines.push(`-${l}`);
          }
          for (const l of block.newText.split('\n')) lines.push(`+${l}`);
          lines.push('```');
          lines.push('');
        }
      }
    } else if (item.type === 'assistant') {
      lines.push('## Assistant');
      lines.push('');
      lines.push(item.text);
      lines.push('');
    } else if (item.type === 'system') {
      lines.push(`> [${item.level.toUpperCase()}] ${item.text}`);
      lines.push('');
    }
  }

  return lines.join('\n');
}

export function downloadMarkdownFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
