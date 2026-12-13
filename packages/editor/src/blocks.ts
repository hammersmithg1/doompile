import type { Node as DocumentNode } from '@tiptap/pm/model';
import { maxDocumentDepth, maxDocumentNodes, metadataFields } from './content';
import { Extension, type Editor } from '@tiptap/core';
import { NodeSelection, TextSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { mediaBlockId } from './media';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export const maxIndent = 6;
export const blockTypes = ['paragraph', 'heading', 'codeBlock', 'blockquote', 'bulletList', 'orderedList', 'taskList', 'meeting', 'audio', 'meetingLink', 'noteLink', 'photo'];
type Preview = { pos: number; offset: number } | null;
const previewKey = new PluginKey<Preview>('blockSwipePreview');

export function previewBlock(editor: Editor, preview: Preview) {
  if (preview) {
    const parent = editor.state.doc.resolve(preview.pos);
    let pos = preview.pos;
    for (let depth = parent.depth; depth > 0; depth--) {
      const type = parent.node(depth).type.name;
      if (type === 'listItem' || type === 'taskItem') { pos = parent.before(depth); break; }
      if (type === 'blockquote') pos = parent.before(depth);
    }
    preview = { ...preview, pos };
  }
  editor.view.dispatch(editor.state.tr.setMeta(previewKey, preview).setMeta('addToHistory', false));
}

/** List indentation changes the tree; ordinary blocks retain a bounded visual indent. */
export function indentBlocks(editor: Editor, direction: 1 | -1): boolean {
  const item = editor.isActive('taskItem') ? 'taskItem' : editor.isActive('listItem') ? 'listItem' : null;
  if (item) return direction === 1 ? editor.commands.sinkListItem(item) : editor.commands.liftListItem(item);
  const { state, view } = editor;
  const tr = state.tr;
  state.doc.nodesBetween(state.selection.from, state.selection.to, (node, pos) => {
    if (!blockTypes.includes(node.type.name)) return;
    const current = Number(node.attrs.indent) || 0;
    const indent = Math.max(0, Math.min(maxIndent, current + direction));
    if (indent !== current) tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent });
    return false;
  });
  if (!tr.docChanged) return false;
  view.dispatch(closeHistory(tr).scrollIntoView());
  return true;
}

export function selectBlock(editor: Editor, pos: number) {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return;
  const selection = node.isBlock && (node.isAtom || node.type.name === 'meeting') ? NodeSelection.create(editor.state.doc, pos) : TextSelection.near(editor.state.doc.resolve(Math.min(pos + 1, editor.state.doc.content.size)));
  editor.view.dispatch(editor.state.tr.setSelection(selection));
}

/** Reject an edit before it can make the account cache unreadable on restart. */
export function fitsDocumentTree(doc: DocumentNode): boolean {
  let count = 0;
  function visit(node: DocumentNode, depth: number): boolean {
    if (++count > maxDocumentNodes || depth > maxDocumentDepth) return false;
    for (let i = 0; i < node.childCount; i++) {
      if (!visit(node.child(i), depth + 1)) return false;
    }
    return true;
  }
  return visit(doc, 0);
}

export const BlockDocument = Extension.create<{ onLimit?: () => void }>({
  name: 'blockDocument',
  priority: 1100,
  addProseMirrorPlugins() {
    return [new Plugin<Preview>({
      key: previewKey,
      appendTransaction(transactions, _previous, state) {
        if (!transactions.some(transaction => transaction.docChanged)) return null;
        const seen = new Set<string>();
        const tr = state.tr;
        state.doc.descendants((node, pos) => {
          if (node.type.name !== 'taskItem') return;
          let id = node.attrs.taskId;
          if (!id || seen.has(id)) {
            id = mediaBlockId();
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, taskId: id });
          }
          seen.add(id);
        });
        return tr.docChanged ? tr.setMeta('addToHistory', false) : null;
      },
      filterTransaction: transaction => {
        if (!transaction.docChanged || fitsDocumentTree(transaction.doc)) return true;
        this.options.onLimit?.();
        return false;
      },
      state: {
        init: () => null,
        apply: (transaction, current) => {
          const preview = transaction.getMeta(previewKey) as Preview | undefined;
          if (preview !== undefined) return preview;
          if (!current) return null;
          const mapped = transaction.mapping.mapResult(current.pos);
          return mapped.deleted ? null : { ...current, pos: mapped.pos };
        },
      },
      props: {
        decorations: state => {
          const preview = previewKey.getState(state);
          const node = preview && state.doc.nodeAt(preview.pos);
          if (!preview || !node) return DecorationSet.empty;
          // Managed decorations survive DOM reconciliation and never enter the
          // saved document. Direct styles on editable nodes would be reset.
          return DecorationSet.create(state.doc, [Decoration.node(preview.pos, preview.pos + node.nodeSize, {
            class: 'swiping', style: `transform:translateX(${preview.offset}px)`,
          })]);
        },
      },
    })];
  },
  addGlobalAttributes() {
    return [
      { types: ['doc'], attributes: {
        editorVersion: { default: 2, rendered: false },
        dailyDate: { default: null, rendered: false },
        parentId: { default: null, rendered: false },
        favorite: { default: false, rendered: false },
        ...Object.fromEntries(metadataFields.map(key => [key, { default: null, rendered: false }])),
      } },
      { types: ['paragraph'], attributes: {
        captureId: { default: null, rendered: false, keepOnSplit: false },
        capturedAt: { default: null, rendered: false, keepOnSplit: false },
      } },
      { types: ['taskItem'], attributes: {
        taskId: { default: null, rendered: false, keepOnSplit: false },
        dueDate: { default: null, rendered: false, keepOnSplit: false },
        priority: { default: false, rendered: false, keepOnSplit: false },
        inProgress: { default: false, rendered: false, keepOnSplit: false },
      } },
      { types: ['taskList'], attributes: {
        dailyTasks: { default: false, rendered: false, keepOnSplit: false },
      } },
      {
        types: blockTypes,
        attributes: {
          indent: {
            default: 0,
            parseHTML: element => Math.max(0, Math.min(maxIndent, Number(element.getAttribute('data-indent')) || 0)),
            renderHTML: attrs => attrs.indent ? { 'data-indent': attrs.indent, style: `--indent:${Math.max(0, Math.min(maxIndent, Number(attrs.indent) || 0))}` } : {},
          },
        },
      },
    ];
  },
  addKeyboardShortcuts() {
    return {
      Backspace: () => {
        const { empty, $from } = this.editor.state.selection;
        return empty && $from.parentOffset === 0 && $from.parent.type.name === 'heading' ? this.editor.commands.setParagraph() : false;
      },
      Tab: () => this.editor.isActive('codeBlock') ? this.editor.commands.insertContent('\t') : indentBlocks(this.editor, 1),
      'Shift-Tab': () => indentBlocks(this.editor, -1),
      'Mod-]': () => indentBlocks(this.editor, 1),
      'Mod-[': () => indentBlocks(this.editor, -1),
    };
  },
});
