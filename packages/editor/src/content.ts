import type { JSONContent } from '@tiptap/core';

export const isBlockDocument = (content: JSONContent): boolean => content.attrs?.editorVersion === 2;

export const createBlockDocument = (): JSONContent => ({
  type: 'doc', attrs: { editorVersion: 2 }, content: [{ type: 'heading', attrs: { level: 1 } }],
});

/** Adapt legacy notes at the editor boundary; opening a note never writes a migration. */
export function noteDocument(note: { title: string; content: JSONContent }): JSONContent {
  if (isBlockDocument(note.content)) return note.content;
  const content = note.content.content ?? [];
  if (!note.title && (!content.length || (content.length === 1 && content[0].type === 'paragraph' && !content[0].content?.length))) {
    const empty = createBlockDocument();
    return { ...empty, attrs: { ...note.content.attrs, ...empty.attrs } };
  }
  const title: JSONContent[] = note.title ? [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: note.title }] }] : [];
  return {
    ...note.content, attrs: { ...note.content.attrs, editorVersion: 2 },
    content: title.length ? [...title, ...content] : content.length ? content : createBlockDocument().content,
  };
}

function text(node: JSONContent): string {
  if (node.type === 'hardBreak') return '\n';
  if (typeof node.text === 'string') return node.text;
  if (node.type === 'audio') return 'Голосовое сообщение';
  if (node.type === 'meetingLink') return String(node.attrs?.title || 'Встреча');
  const value = (node.content ?? []).map(text).join(['doc', 'listItem', 'taskItem', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'meeting'].includes(node.type ?? '') ? '\n' : '');
  return node.type === 'meeting' ? `${String(node.attrs?.title || 'Встреча')}\n${value}` : value;
}

export function documentTitle(content: JSONContent): string {
  return text(content).split('\n').map(line => line.trim()).find(Boolean)?.slice(0, 500) ?? '';
}

export function documentPreview(content: JSONContent): string {
  const lines = text(content).split('\n');
  const first = lines.findIndex(line => line.trim());
  return lines.slice(first + 1).join(' ').replace(/\s+/g, ' ').trim().slice(0, 280);
}
