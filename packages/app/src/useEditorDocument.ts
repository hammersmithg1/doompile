import { useRef } from 'react';
import type { JSONContent } from '@tiptap/core';
import { editorDocument, type EditorOptions } from '../../editor/src/document';
import { noteDocument } from '../../editor/src/content';
import type { Note } from './model';

// Tiptap emits default attributes that older documents omit; acknowledgements
// with those equivalent forms must not recreate the editor under the caret.
export function documentKey(content: JSONContent): string {
  const canonical = (node: JSONContent): JSONContent => {
    const result = { ...node };
    const attrs = Object.fromEntries(Object.entries(node.attrs ?? {}).filter(([key, value]) => {
      if (['dailyDate', 'parentId', 'captureId', 'capturedAt'].includes(key) && value === null) return false;
      if (['favorite', 'dailyTasks'].includes(key) && value === false || key === 'indent' && value === 0) return false;
      return true;
    }));
    if (Object.keys(attrs).length) result.attrs = attrs;
    else delete result.attrs;
    if (result.content) result.content = result.content.map(canonical);
    return result;
  };
  return JSON.stringify(canonical(content), (_key, value) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

export function useEditorDocument(note: Note, dark: boolean, autoFocus: boolean, onChange: (content: JSONContent) => void, readOnly = false, options: EditorOptions = {}) {
  const state = useRef({ id: '', dark: false, readOnly: false, options: '', content: '', html: '', renderRevision: 0 });
  const receive = useRef(onChange);
  receive.current = onChange;
  const document = noteDocument(note);
  const content = documentKey(document);
  const optionsKey = JSON.stringify(options);
  if (state.current.id !== note.id || state.current.dark !== dark || state.current.readOnly !== readOnly || state.current.options !== optionsKey || state.current.content !== content) {
    const renderRevision = state.current.renderRevision + 1;
    // Local edits advance content without replacing the host's initial HTML.
    // An external restore can return to that exact initial document, so its
    // replacement must still produce a changed iframe/WKWebView HTML prop.
    const html = `${editorDocument(document, dark, autoFocus, readOnly, options)}\n<!-- doompile-editor-render:${renderRevision} -->`;
    state.current = { id: note.id, dark, readOnly, options: optionsKey, content, html, renderRevision };
  }
  return {
    html: state.current.html,
    change(value: JSONContent) {
      // A delayed callback from a replaced document must not write through the
      // next document's receiver if a host ever reuses this component.
      if (readOnly || state.current.id !== note.id) return;
      // A local transaction already lives in the editor. Its disk/network
      // acknowledgement must not recreate that editor or reset its selection.
      state.current.content = documentKey(value);
      receive.current(value);
    },
  };
}
