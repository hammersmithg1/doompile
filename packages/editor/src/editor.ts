import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';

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
let initialized = false;
const editor = new Editor({
  element: document.getElementById('editor')!,
  content: window.__DOOMPILE_DOCUMENT__ ?? { type: 'doc', content: [{ type: 'paragraph' }] },
  extensions: [StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false, autolink: true } }), Placeholder.configure({ placeholder: 'Начни писать…' })],
  // Initialization must not steal focus from the title, which lives outside
  // this document on both web and native. Users choose a field explicitly.
  autofocus: false,
  editable: !readOnly,
  editorProps: { attributes: { 'aria-label': readOnly ? 'Текст версии' : 'Текст заметки', role: 'textbox', 'aria-readonly': String(readOnly), 'aria-multiline': 'true', spellcheck: 'true' } },
  onUpdate: ({ editor }) => { send({ type: 'change', content: editor.getJSON(), text: editor.getText() }); refresh(); },
  onSelectionUpdate: () => refresh(),
  onTransaction: () => refresh(),
});
const commands: Record<string, () => void> = {
  bold: () => { editor.chain().focus().toggleBold().run(); },
  italic: () => { editor.chain().focus().toggleItalic().run(); },
  heading: () => { editor.chain().focus().toggleHeading({ level: 2 }).run(); },
  bulletList: () => { editor.chain().focus().toggleBulletList().run(); },
  orderedList: () => { editor.chain().focus().toggleOrderedList().run(); },
  blockquote: () => { editor.chain().focus().toggleBlockquote().run(); },
  undo: () => { editor.chain().focus().undo().run(); },
  redo: () => { editor.chain().focus().redo().run(); },
};
for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-command]')) {
  button.addEventListener('mousedown', e => e.preventDefault());
  button.addEventListener('click', () => { commands[button.dataset.command!]?.(); refresh(); });
}
function refresh() {
  if (!initialized) return;
  for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-command]')) {
    const command = button.dataset.command!;
    if (command === 'undo' || command === 'redo') {
      button.disabled = command === 'undo' ? !editor.can().undo() : !editor.can().redo();
    } else button.setAttribute('aria-pressed', String(command === 'heading' ? editor.isActive('heading', { level: 2 }) : editor.isActive(command)));
  }
}
document.addEventListener('click', event => {
  if ((event.target as Element).closest('a')) event.preventDefault();
});
initialized = true;
refresh();
send({ type: 'ready' });
