import { useRef } from 'react';
import type { JSONContent } from '@tiptap/core';
import { editorDocument } from '../../editor/src/document';
import type { Note } from './model';

// Server validation can reorder object keys without changing a document.
export const documentKey = (content: JSONContent): string => JSON.stringify(content, (_key, value) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);

export function useEditorDocument(note: Note, dark: boolean, autoFocus: boolean, onChange: (content: JSONContent) => void) {
  const state = useRef({ id: '', dark: false, content: '', html: '' });
  const receive = useRef(onChange);
  receive.current = onChange;
  const content = documentKey(note.content);
  if (state.current.id !== note.id || state.current.dark !== dark || state.current.content !== content) {
    state.current = { id: note.id, dark, content, html: editorDocument(note.content, dark, autoFocus) };
  }
  return {
    html: state.current.html,
    change(value: JSONContent) {
      // A local transaction already lives in the editor. Its disk/network
      // acknowledgement must not recreate that editor or reset its selection.
      state.current.content = documentKey(value);
      receive.current(value);
    },
  };
}
