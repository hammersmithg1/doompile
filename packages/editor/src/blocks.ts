import type { Node as DocumentNode } from '@tiptap/pm/model';
import { blockIndent, maxDocumentDepth, maxDocumentNodes, metadataFields } from './content';
import { Extension, type Editor } from '@tiptap/core';
import { NodeSelection, TextSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { mediaBlockId } from './media';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export { maxIndent } from './content';
export const blockTypes = ['paragraph', 'heading', 'codeBlock', 'blockquote', 'bulletList', 'orderedList', 'taskList', 'meeting', 'audio', 'meetingLink', 'noteLink', 'photo', 'attachment'];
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

/** Match the nearest actual item, including in mixed lists. A quote or meeting
 * around an outer list does not make that list nested. */
export function selectedListItem(editor: Editor) {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const type = $from.node(depth).type.name;
    if (type === 'taskItem' || type === 'listItem') return type;
  }
  return null;
}

/** The gesture preview, menu and keyboard share the same boundaries. */
export function indentBlocks(editor: Editor, direction: 1 | -1, apply = true): boolean {
  const { state, view } = editor;
  const item = selectedListItem(editor);
  if (item) {
    if (direction < 0) {
      const { $from, $to } = state.selection;
      const list = $from.blockRange($to, node => node.firstChild?.type.name === item);
      // ProseMirror otherwise unwraps the item into text, dropping the
      // checkbox, task identity, deadline and status.
      if (!list || list.depth < 1 || $from.node(list.depth - 1).type.name !== item) return false;
    }
    const commands = apply ? editor.commands : editor.can();
    return direction > 0 ? commands.sinkListItem(item) : commands.liftListItem(item);
  }
  const tr = state.tr;
  let changed = false;
  state.doc.nodesBetween(state.selection.from, state.selection.to, (node, pos) => {
    if (!blockTypes.includes(node.type.name)) return;
    const current = blockIndent(node.attrs.indent);
    const indent = blockIndent(current + direction);
    if (indent !== current) {
      changed = true;
      if (apply) tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent });
    }
    return false;
  });
  if (apply && changed) view.dispatch(closeHistory(tr).scrollIntoView());
  return changed;
}

export function selectBlock(editor: Editor, pos: number) {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return;
  const selection = node.isBlock && (node.isAtom || node.type.name === 'meeting') ? NodeSelection.create(editor.state.doc, pos) : TextSelection.near(editor.state.doc.resolve(Math.min(pos + 1, editor.state.doc.content.size)));
  editor.view.dispatch(editor.state.tr.setSelection(selection));
}

/** Reorder siblings, keeping the complete list item (including nested lists)
 * and its identity. Moving between unrelated parents is deliberately separate
 * from the horizontal gesture that changes list depth. */
export function movableBlock(doc: DocumentNode, pos: number) {
  const resolved = doc.resolve(pos);
  for (let depth = resolved.depth; depth > 0; depth--) {
    const type = resolved.node(depth).type.name;
    if (type === 'listItem' || type === 'taskItem' || type === 'blockquote' && resolved.node(depth).childCount === 1) {
      pos = resolved.before(depth);
      break;
    }
  }
  const at = doc.resolve(pos);
  const siblings: number[] = [];
  at.parent.forEach((_child, offset) => siblings.push(at.start() + offset));
  return { siblings, index: at.index() };
}

export function moveBlock(editor: Editor, pos: number, index: number) {
  const { state, view } = editor;
  const group = movableBlock(state.doc, pos);
  if (index < 0 || index >= group.siblings.length || index === group.index) return false;
  const from = group.siblings[group.index];
  const node = state.doc.nodeAt(from)!;
  const target = group.siblings[index];
  const to = index < group.index ? target : target + state.doc.nodeAt(target)!.nodeSize - node.nodeSize;
  const tr = state.tr.delete(from, from + node.nodeSize).insert(to, node);
  const at = to + pos - from;
  const moved = tr.doc.nodeAt(at)!;
  tr.setSelection(moved.isAtom || moved.type.name === 'meeting'
    ? NodeSelection.create(tr.doc, at)
    : TextSelection.near(tr.doc.resolve(at + 1)));
  view.dispatch(closeHistory(tr).scrollIntoView());
  view.dispatch(closeHistory(view.state.tr));
  return true;
}

/** The full Daily editor includes the inbox. Deleting a neighbouring line
 * must not eat a message or silently detach its ID. Empty legacy paragraphs
 * are retained and remain repairable. Explicit removal lives in the inbox. */
export function preservesInbox(before: DocumentNode, after: DocumentNode) {
  if (!before.attrs.dailyDate) return true;
  const next = new Map<string, DocumentNode>();
  after.forEach(node => { if (node.attrs.captureId) next.set(node.attrs.captureId, node); });
  let valid = true;
  before.forEach(node => {
    if (!node.attrs.captureId) return;
    const changed = next.get(node.attrs.captureId);
    if (!changed || changed.type !== node.type ||
        ['audioId', 'photoId', 'noteId'].some(id => node.attrs[id] && changed.attrs[id] !== node.attrs[id]) ||
        (node.type.name === 'paragraph' && node.textContent.trim() && !changed.textContent.trim())) valid = false;
  });
  return valid;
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

// Use the very document being decorated. During a split editor.state may
// still be one transaction behind. Inbox messages follow the Daily body.
function writingHint(doc: DocumentNode, label?: string | false): Decoration | undefined {
  if (label === false) return;
  let end = doc.content.size;
  for (let i = doc.childCount - 1; i >= 0; i--) {
    const node = doc.child(i);
    const start = end - node.nodeSize;
    if (doc.attrs.dailyDate && node.attrs.captureId) {
      end = start;
      continue;
    }
    if (!node.isTextblock || node.content.size || node.attrs.captureId) return;
    const title = i === 0 && node.type.name === 'heading' && node.attrs.level === 1;
    return Decoration.node(start, end, {
      class: 'is-empty', 'data-placeholder': label ?? (title ? 'Начни с мысли…' : 'Текст или / для команд'),
    });
  }
}

export const inboxHint = 'Удалить сообщение можно в инбоксе дня.';
export const BlockDocument = Extension.create<{ writingHint?: string | false; onLimit?: () => void; onProtect?: () => void }>({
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
          if (node.attrs.checkOnly && !id) return;
          if (!id || seen.has(id)) {
            id = mediaBlockId();
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, taskId: id });
          }
          seen.add(id);
        });
        return tr.docChanged ? tr.setMeta('addToHistory', false) : null;
      },
      filterTransaction: (transaction, state) => {
        if (!transaction.docChanged) return true;
        if (!preservesInbox(state.doc, transaction.doc)) {
          this.options.onProtect?.();
          return false;
        }
        // Some soft keyboards perform joins via beforeinput instead of
        // Backspace. Never let a join place the caret *inside* the message.
        const { $from, empty } = state.selection;
        if (state.doc.attrs.dailyDate && empty && !$from.parentOffset && $from.depth === 1 && $from.index(0)) {
          const previous = state.doc.child($from.index(0) - 1).attrs.captureId;
          if (previous && transaction.selection.$from.parent.attrs.captureId === previous &&
              transaction.doc.childCount < state.doc.childCount) {
            this.options.onProtect?.();
            return false;
          }
        }
        if (fitsDocumentTree(transaction.doc)) return true;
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
          const decorations: Decoration[] = [];
          const hint = writingHint(state.doc, this.options.writingHint);
          if (hint) decorations.push(hint);
          if (state.doc.attrs.dailyDate) state.doc.forEach((block, pos) => {
            if (block.type.name === 'paragraph' && block.attrs.captureId)
              decorations.push(Decoration.node(pos, pos + block.nodeSize, {
                class: 'inbox-message', title: inboxHint, 'aria-description': inboxHint,
              }));
          });
          // Managed decorations survive DOM reconciliation and never enter the
          // saved document. Direct styles on editable nodes would be reset.
          if (preview && node) decorations.push(Decoration.node(preview.pos, preview.pos + node.nodeSize, {
            class: 'swiping', style: `transform:translateX(${preview.offset}px)`,
          }));
          return DecorationSet.create(state.doc, decorations);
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
        // Existing JSON is normalized on entry. New checkboxes from the
        // toolbar, typed [] or a pasted list are local by default. Enter
        // inherits only the kind, never the ID, state, deadline or priority.
        checkOnly: { default: true, rendered: false, keepOnSplit: true, parseHTML: () => true },
        taskId: { default: null, rendered: false, keepOnSplit: false },
        dueDate: { default: null, rendered: false, keepOnSplit: false },
        priority: { default: false, rendered: false, keepOnSplit: false },
        inProgress: { default: false, rendered: false, keepOnSplit: false },
      } },
      { types: ['taskList'], attributes: {
        board: { default: null, rendered: false, keepOnSplit: false },
        dailyTasks: { default: false, rendered: false, keepOnSplit: false },
      } },
      {
        types: blockTypes,
        attributes: {
          indent: {
            default: 0,
            parseHTML: element => blockIndent(element.getAttribute('data-indent')),
            renderHTML: attrs => attrs.indent ? { 'data-indent': attrs.indent, style: `--indent:${blockIndent(attrs.indent)}` } : {},
          },
        },
      },
    ];
  },
  addKeyboardShortcuts() {
    return {
      Delete: () => {
        const { empty, $from } = this.editor.state.selection;
        if (!empty || !$from.doc.attrs.dailyDate || $from.depth !== 1 || $from.parentOffset < $from.parent.content.size) return false;
        const protectedRow = Boolean($from.parent.attrs.captureId || $from.doc.maybeChild($from.index(0) + 1)?.attrs.captureId);
        if (protectedRow) this.options.onProtect?.();
        return protectedRow;
      },
      Backspace: () => {
        const { empty, $from } = this.editor.state.selection;
        if (!empty || $from.parentOffset) return false;
        // A heading after a capture can turn back into a paragraph without
        // joining that paragraph to the message on the left.
        if ($from.parent.type.name === 'heading' && !$from.parent.attrs.captureId)
          return this.editor.commands.setParagraph();
        if ($from.depth === 1 && $from.doc.attrs.dailyDate &&
            ($from.parent.attrs.captureId || $from.index(0) && $from.doc.child($from.index(0) - 1).attrs.captureId)) {
          this.options.onProtect?.();
          return true;
        }
        return false;
      },
      Tab: () => this.editor.isActive('codeBlock') ? this.editor.commands.insertContent('\t') : indentBlocks(this.editor, 1),
      // Consume a blocked outdent in a list. A lower priority Shift-Tab
      // handler would otherwise lift the outer item out of its list.
      'Shift-Tab': () => indentBlocks(this.editor, -1) || !!selectedListItem(this.editor),
      'Mod-]': () => indentBlocks(this.editor, 1),
      'Mod-[': () => indentBlocks(this.editor, -1) || !!selectedListItem(this.editor),
    };
  },
});
