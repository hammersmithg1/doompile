import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import Placeholder from '@tiptap/extension-placeholder';
import { BlockDocument } from './blocks';
import { createBlockDocument } from './content';
import { EditorControls } from './controls';

declare global {
  interface Window {
    __DOOMPILE_DOCUMENT__?: import('@tiptap/core').JSONContent;
    __DOOMPILE_DARK__?: boolean;
    __DOOMPILE_AUTOFOCUS__?: boolean;
    __DOOMPILE_READONLY__?: boolean;
    ReactNativeWebView?: { postMessage: (value: string) => void };
  }
}

function send(message: unknown) {
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
  else window.parent.postMessage(message, '*');
}

document.documentElement.dataset.theme = window.__DOOMPILE_DARK__ ? 'dark' : 'light';
const readOnly = Boolean(window.__DOOMPILE_READONLY__);
document.documentElement.dataset.readonly = String(readOnly);
let controls: EditorControls | undefined;
const editor = new Editor({
  element: document.getElementById('editor')!,
  content: window.__DOOMPILE_DOCUMENT__ ?? createBlockDocument(),
  extensions: [
    StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false, autolink: true } }),
    TaskList, TaskItem.configure({ nested: true, a11y: { checkboxLabel: node => `Выполнено: ${node.textContent || 'задача'}` } }), BlockDocument,
    Placeholder.configure({
      includeChildren: true,
      placeholder: ({ node, pos }) => node.type.name === 'heading' && node.attrs.level === 1 && pos === 0 ? 'Начни с мысли…' : 'Текст или / для команд',
    }),
  ],
  autofocus: false,
  editable: !readOnly,
  editorProps: {
    attributes: { 'aria-label': readOnly ? 'Текст версии' : 'Текст заметки', role: 'textbox', 'aria-readonly': String(readOnly), 'aria-multiline': 'true', spellcheck: 'true' },
    handleKeyDown: (_view, event) => controls?.keyDown(event) ?? false,
  },
  onUpdate: ({ editor }) => { send({ type: 'change', content: editor.getJSON(), text: editor.getText() }); controls?.update(); },
  onSelectionUpdate: () => controls?.update(),
  onTransaction: () => controls?.update(),
  onFocus: () => controls?.update(),
  onBlur: () => controls?.update(),
});
if (!readOnly) controls = new EditorControls(editor);
document.addEventListener('click', event => {
  const link = (event.target as Element).closest('a');
  if (link && !window.ReactNativeWebView) event.preventDefault();
});
// A fresh note focuses the document. Reopening notes and history does not summon the keyboard.
if (!readOnly && window.__DOOMPILE_AUTOFOCUS__) requestAnimationFrame(() => {
  if (document.activeElement === document.body) editor.view.focus();
});
send({ type: 'ready' });
