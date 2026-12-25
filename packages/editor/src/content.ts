import type { JSONContent } from '@tiptap/core';

// The same structural limits apply in the editor, local cache and sync API.
export const maxDocumentNodes = 20_000;
export const maxDocumentDepth = 40;
export const maxIndent = 6;
export const blockIndent = (value: unknown) => Math.max(0, Math.min(maxIndent, Number(value) || 0));

// The editor must round-trip properties even when only the body is edited.
export const pageFields = [
  "inboxOriginId", "taskStatus", "taskDeadline", "taskPinned", "taskUrl",
  "taskSourceId", "taskSourceItem", "taskOnly",
] as const;
export const metadataFields = [
  "eventDate", "eventTime", "eventMinutes", "repeat", "repeatDays", "repeatUntil", "exceptDates",
  "seriesId", "occurrence", "importKey", "sourceDate", ...pageFields,
] as const;

export const isBlockDocument = (content: JSONContent): boolean => content.attrs?.editorVersion === 2;

export const createBlockDocument = (): JSONContent => ({
  type: 'doc', attrs: { editorVersion: 2 }, content: [{ type: 'heading', attrs: { level: 1 } }],
});

/** Plain text starts the same way whether it arrives from Daily or the clipboard.
 * A long first paragraph still supplies a list title without becoming a giant H1. */
export function blocksFromText(text: string): JSONContent[] {
  return text.split(/\r\n?|\n/).map((line, index) => {
    const title = index === 0 && line.length <= 120 && (!text || Boolean(line.trim()));
    return {
      type: title ? 'heading' : 'paragraph',
      ...(title ? { attrs: { level: 1 } } : {}),
      ...(line ? { content: [{ type: 'text', text: line }] } : {}),
    };
  });
}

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

export function documentText(node: JSONContent): string {
  if (node.type === 'hardBreak') return '\n';
  if (typeof node.text === 'string') return node.text;
  if (node.type === 'audio') return 'Голосовое сообщение';
  if (node.type === 'attachment') return String(node.attrs?.name || 'Вложение');
  if (node.type === 'photo') return String(node.attrs?.caption || 'Фотография');
  if (node.type === 'noteLink') return String(node.attrs?.title || 'Заметка');
  if (node.type === 'meetingLink') return String(node.attrs?.title || 'Встреча');
  const value = (node.content ?? []).map(documentText).join(['doc', 'listItem', 'taskItem', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'meeting'].includes(node.type ?? '') ? '\n' : '');
  return node.type === 'meeting' ? [String(node.attrs?.title || 'Встреча'), value].filter(Boolean).join('\n') : value;
}

export function documentTitle(content: JSONContent): string {
  return documentText(content).split('\n').map(line => line.trim()).find(Boolean)?.slice(0, 500) ?? '';
}

export function documentPreview(content: JSONContent): string {
  const lines = documentText(content).split('\n');
  const first = lines.findIndex(line => line.trim());
  return lines.slice(first + 1).join(' ').replace(/\s+/g, ' ').trim().slice(0, 280);
}
