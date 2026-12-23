import { useRef, useState } from 'react';
import type { JSONContent } from '@tiptap/core';
import { editorDocument, type EditorOptions } from '../../editor/src/document';
import { noteDocument } from '../../editor/src/content';
import type { Note } from './model';
import { uuid } from './model';
import { editorBody } from './properties';
import { documentKey } from '../../editor/src/document-key';
import { applyMediaHistory, hasMediaDelta, mediaDelta, type DocumentMediaPatch, type EditorChangeVersion } from '../../editor/src/media-patches';

export { documentKey } from '../../editor/src/document-key';
export type EditorDocumentContext = { content: JSONContent; resetKey: number };

// Tiptap emits default attributes that older documents omit; acknowledgements
// with those equivalent forms must not recreate the editor under the caret.
export function useEditorDocument(note: Note, dark: boolean, autoFocus: boolean, onChange: (content: JSONContent) => void, readOnly = false, options: EditorOptions = {}, getCurrentDocument?: () => EditorDocumentContext | undefined) {
  // Both hosts key the editor by note id. A patch or a restore within an
  // open note must never flash the start of the document over the caret.
  const [opened, setOpened] = useState(Boolean(readOnly || options.embedded));
  const state = useRef<{
    id: string; readOnly: boolean; options: string; content: string; html: string; renderRevision: number;
    resetKey: number; documentToken: string; lastSequence: number; mediaRevision: number; raw: JSONContent;
    patches: DocumentMediaPatch['patches']; documentPatch?: DocumentMediaPatch;
  }>({ id: '', readOnly: false, options: '', content: '', html: '', renderRevision: 0,
    resetKey: 0, documentToken: '', lastSequence: 0, mediaRevision: 0, raw: { type: 'doc' }, patches: [] });
  const receive = useRef(onChange);
  receive.current = onChange;
  const currentDocument = useRef(getCurrentDocument);
  currentDocument.current = getCurrentDocument;
  const context = getCurrentDocument?.();
  const document = editorBody(context?.content ?? noteDocument(note));
  const resetKey = context?.resetKey ?? 0;
  const content = documentKey(document);
  // A new HTML document needs its link target before the first paint.
  // Subsequent links use the live bridge, keeping the caret and undo stack.
  const optionsKey = JSON.stringify({ ...options, initialReveal: undefined, initialContext: undefined, initialDesktop: undefined });
  const replace = () => {
    const renderRevision = state.current.renderRevision + 1;
    const documentToken = uuid();
    // Only the first full-page load has an opening layer. Never conceal
    // an embedded editor, a restore or a replacement under the caret.
    const openingPhoto = !state.current.id && !opened && document.content?.[0]?.type === 'photo';
    const html = `${editorDocument(document, dark, autoFocus && state.current.id !== note.id, readOnly, openingPhoto ? { ...options, openingPhoto } : options, documentToken)}\n<!-- doompile-editor-render:${renderRevision} -->`;
    state.current = { id: note.id, readOnly, options: optionsKey, content, html, renderRevision, resetKey, documentToken,
      lastSequence: 0, mediaRevision: 0, raw: document, patches: [] };
  };
  const addMedia = (latest: JSONContent, through: number) => {
    const current = state.current;
    const base = applyMediaHistory(current.raw, current.patches, current.mediaRevision, through);
    const predicted = applyMediaHistory(base, current.patches, through);
    const delta = mediaDelta(predicted, latest);
    if (!delta) return false;
    if (hasMediaDelta(delta)) {
      const revision = (current.patches.at(-1)?.revision ?? 0) + 1;
      current.patches = [...current.patches, { revision, delta }];
      current.documentPatch = { documentToken: current.documentToken, patches: current.patches };
    }
    return true;
  };
  // Later appearance changes travel with live view state. Reloading the HTML
  // would discard selection, composition and the undo stack.
  if (state.current.id !== note.id || state.current.readOnly !== readOnly || state.current.options !== optionsKey || state.current.resetKey !== resetKey) replace();
  else if (state.current.content !== content) {
    if (!addMedia(document, state.current.mediaRevision)) replace();
    else state.current.content = content;
  }
  return {
    openingContent: !opened && !options.embedded && !readOnly ? document : undefined,
    // The inline host measures the document before WebKit has composited
    // its first frame. Keep the backdrop until the first accepted edit.
    openingLine: options.embedded && !state.current.lastSequence ? document : undefined,
    ready: () => setOpened(true),
    html: state.current.html,
    documentToken: state.current.documentToken,
    documentPatch: state.current.documentPatch,
    change(value: JSONContent, version?: Partial<EditorChangeVersion>) {
      const current = state.current;
      if (readOnly || current.id !== note.id || version?.documentToken !== current.documentToken ||
          !Number.isSafeInteger(version.changeSequence) || version.changeSequence! <= current.lastSequence ||
          !Number.isSafeInteger(version.mediaRevision) || version.mediaRevision! < current.mediaRevision ||
          version.mediaRevision! > (current.patches.at(-1)?.revision ?? 0)) return;
      const live = currentDocument.current ? currentDocument.current() : { content: JSON.parse(current.content) as JSONContent, resetKey: current.resetKey };
      // The synchronous resolver also sees a restore/delete that happened
      // before React delivered its next props. Old queued JSON cannot undo it.
      if (!live || live.resetKey !== current.resetKey || !addMedia(editorBody(live.content), version.mediaRevision!)) return;
      value = editorBody(value);
      const merged = applyMediaHistory(value, current.patches, version.mediaRevision!);
      current.raw = value;
      current.mediaRevision = version.mediaRevision!;
      current.lastSequence = version.changeSequence!;
      current.content = documentKey(merged);
      if (current.mediaRevision === (current.patches.at(-1)?.revision ?? 0)) current.documentPatch = undefined;
      receive.current(merged);
    },
  };
}
