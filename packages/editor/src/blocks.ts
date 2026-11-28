import { Extension, type Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';

export const maxIndent = 6;
export const blockTypes = ['paragraph', 'heading', 'codeBlock', 'blockquote', 'bulletList', 'orderedList', 'taskList'];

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
  const selection = node.isAtom && node.isBlock ? NodeSelection.create(editor.state.doc, pos) : TextSelection.near(editor.state.doc.resolve(Math.min(pos + 1, editor.state.doc.content.size)));
  editor.view.dispatch(editor.state.tr.setSelection(selection));
}

export const BlockDocument = Extension.create({
  name: 'blockDocument',
  priority: 1100,
  addGlobalAttributes() {
    return [
      { types: ['doc'], attributes: { editorVersion: { default: 2, rendered: false } } },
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
