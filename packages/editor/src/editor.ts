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
    __DOOMPILE_ACTIVE__?: boolean;
    __DOOMPILE_READONLY__?: boolean;
    __DOOMPILE_OPTIONS__?: { embedded?: boolean; placeholder?: string; trackCaret?: boolean };
    __DOOMPILE_VISIBLE_VIEWPORT__?: { top: number; height: number } | null;
    ReactNativeWebView?: { postMessage: (value: string) => void };
  }
}

function send(message: unknown) {
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
  else window.parent.postMessage(message, '*');
}

document.documentElement.dataset.theme = window.__DOOMPILE_DARK__ ? 'dark' : 'light';
const readOnly = Boolean(window.__DOOMPILE_READONLY__);
let active = window.__DOOMPILE_ACTIVE__ !== false;
document.documentElement.dataset.readonly = String(readOnly);
const options = window.__DOOMPILE_OPTIONS__ ?? {};
document.documentElement.dataset.embedded = String(Boolean(options.embedded));
let lastHeight = 0;
let caretFrame = 0;
let lastCaret = '';
let pendingCaretReveal = false;
function reportCaret() {
  caretFrame = 0;
  const reveal = pendingCaretReveal;
  pendingCaretReveal = false;
  if (!options.trackCaret) return;
  const menu = document.getElementById('block-menu')!;
  const focused = editor.isFocused || !menu.hidden;
  const rect = editor.view.coordsAtPos(editor.state.selection.from);
  const focusedCommand = document.activeElement?.closest('[role="menuitem"]');
  const activeCommand = focusedCommand && menu.contains(focusedCommand) ? focusedCommand : menu.querySelector('[data-selected="true"]') ?? menu.querySelector('[role="menuitem"]');
  const commandRect = !menu.hidden ? activeCommand?.getBoundingClientRect() : undefined;
  const geometry = {
    focused, top: rect.top, bottom: rect.bottom,
    ...(commandRect ? { menuTop: commandRect.top, menuBottom: commandRect.bottom } : {}),
  };
  const key = JSON.stringify(geometry);
  if (reveal || key !== lastCaret) { lastCaret = key; send({ type: 'caret', ...geometry, reveal }); }
}
function scheduleCaret(reveal = true) {
  if (!options.trackCaret) return;
  pendingCaretReveal ||= reveal;
  if (!caretFrame) caretFrame = requestAnimationFrame(reportCaret);
}
function reportHeight() {
  if (!options.embedded) return;
  const menuOpen = !document.getElementById('block-menu')!.hidden;
  const toolsOpen = !document.getElementById('selection-tools')!.hidden;
  const height = Math.max(Math.ceil(document.querySelector('.editor-stage')!.getBoundingClientRect().height), menuOpen ? 440 : toolsOpen ? 180 : 100);
  if (height !== lastHeight) { lastHeight = height; send({ type: 'height', height }); }
  scheduleCaret(false);
}
let controls: EditorControls | undefined;
const editor = new Editor({
  element: document.getElementById('editor')!,
  content: window.__DOOMPILE_DOCUMENT__ ?? createBlockDocument(),
  extensions: [
    StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false, autolink: true } }),
    TaskList, TaskItem.configure({ nested: true, a11y: { checkboxLabel: node => `Выполнено: ${node.textContent || 'задача'}` } }), BlockDocument,
    Placeholder.configure({
      includeChildren: true,
      // A retained native editor can load while inactive (e.g. theme change).
      // Build decorations then too: setEditable alone does not rebuild the
      // placeholder plugin's cached state. Read-only versions keep them hidden.
      showOnlyWhenEditable: readOnly,
      placeholder: ({ node, pos }) => options.placeholder ?? (node.type.name === 'heading' && node.attrs.level === 1 && pos === 0 ? 'Начни с мысли…' : 'Текст или / для команд'),
    }),
  ],
  autofocus: false,
  editable: !readOnly && active,
  editorProps: {
    attributes: { 'aria-label': readOnly && !options.embedded ? 'Текст версии' : 'Текст заметки', role: 'textbox', 'aria-readonly': String(readOnly), 'aria-multiline': 'true', spellcheck: 'true' },
    handleKeyDown: (_view, event) => controls?.keyDown(event) ?? false,
  },
  onUpdate: ({ editor }) => { send({ type: 'change', content: editor.getJSON(), text: editor.getText() }); controls?.update(); scheduleCaret(); },
  onSelectionUpdate: () => { controls?.update(); scheduleCaret(); },
  onTransaction: () => { controls?.update(); scheduleCaret(); },
  onFocus: () => { controls?.update(); scheduleCaret(); },
  onBlur: () => { controls?.update(); scheduleCaret(); },
});
if (!readOnly) controls = new EditorControls(editor);
function setActive(next: boolean) {
  active = next;
  window.__DOOMPILE_ACTIVE__ = active;
  document.documentElement.dataset.active = String(active);
  document.body.inert = !active;
  if (!active) {
    // Blur only this document. A background pane must never dismiss the
    // keyboard or steal focus from another editor or the daily composer.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    window.dispatchEvent(new Event('blur'));
  }
  // Changing interaction leaves the document, selection and undo history intact.
  editor.setEditable(!readOnly && active, false);
}
window.addEventListener('message', event => {
  if (event.source === window.parent && event.data?.type === 'editor-activity' && typeof event.data.active === 'boolean') setActive(event.data.active);
});
window.addEventListener('doompile-active', () => setActive(window.__DOOMPILE_ACTIVE__ !== false));
setActive(active);
document.addEventListener('click', event => {
  const link = (event.target as Element).closest('a');
  if (link && !window.ReactNativeWebView) event.preventDefault();
});
// A fresh note focuses the document. Reopening notes and history does not summon the keyboard.
if (!readOnly && window.__DOOMPILE_AUTOFOCUS__) requestAnimationFrame(() => {
  if (active && document.activeElement === document.body) editor.view.focus();
});
send({ type: 'ready' });
if (options.embedded) {
  // The parent handles extra effort only at its boundary; default scrolling
  // continues to chain normally through this document.
  window.addEventListener('wheel', event => {
    if (event.ctrlKey || !document.getElementById('block-menu')!.hidden || !document.getElementById('selection-tools')!.hidden) return;
    send({ type: 'scrollAttempt', deltaY: event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1) });
  }, { passive: true });
  new ResizeObserver(reportHeight).observe(document.querySelector('.editor-stage')!);
  // A host WebView clips its DOM. Reserve enough space for the active menu,
  // then return to document height when the user completes the command.
  const overlays = new MutationObserver((changes) => {
    reportHeight();
    if (changes.some(change => change.target === document.getElementById('block-menu') && change.attributeName === 'hidden' && change.oldValue !== (change.target as Element).getAttribute('hidden'))) scheduleCaret();
  });
  overlays.observe(document.getElementById('block-menu')!, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
  overlays.observe(document.getElementById('selection-tools')!, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
  requestAnimationFrame(reportHeight);
  if (options.trackCaret) {
    const menuSelection = new MutationObserver((changes) => {
      if (changes.some(change => change.oldValue !== (change.target as Element).getAttribute('data-selected'))) scheduleCaret();
    });
    menuSelection.observe(document.getElementById('block-options')!, { subtree: true, attributes: true, attributeFilter: ['data-selected'], attributeOldValue: true });
    window.addEventListener('resize', () => scheduleCaret(false));
    window.addEventListener('doompile-viewport', () => { controls?.update(); scheduleCaret(false); });
    document.addEventListener('focusin', () => scheduleCaret());
    document.addEventListener('focusout', () => scheduleCaret());
  }
}
