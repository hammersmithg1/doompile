import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { checklistItem, editorChecklist } from './task-items';
import { attachmentBlock, fileInput } from './file-block';
import { taskLists } from './task-board';
import type { NoteAction } from './note-context';
import Placeholder from '@tiptap/extension-placeholder';
import { BlockDocument, inboxHint } from './blocks';
import { TextSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { blocksFromText, createBlockDocument } from './content';
import { installLinks, PlainLinks } from './link-preview';
import { installMentions } from './mention';
import { installEndTap } from './end-tap';
import { installSourceNavigation } from './source-navigation';
import { noteView } from './note-view';
import { EditorControls } from './controls';
import { webShortcut } from './workspace-shortcuts';
import { Meeting, Audio, MeetingLink, NoteLink, Photo, MediaClipboard } from './media';
import './bridge';
import type { DocumentMediaPatch } from './media-patches';

function send(message: unknown) {
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
  else window.parent.postMessage(message, '*');
}
const documentToken = window.__DOOMPILE_DOCUMENT_TOKEN__ ?? '';
let changeSequence = 0;
let mediaRevision = 0;
function reportChange(current: Editor) {
  send({ type: 'change', content: current.getJSON(), text: current.getText(), documentToken, changeSequence: ++changeSequence, mediaRevision });
}

function applyAppearance() {
  const dark = window.__DOOMPILE_MEDIA_STATE__?.dark ?? window.__DOOMPILE_DARK__;
  const desktop = window.__DOOMPILE_MEDIA_STATE__?.desktop ?? window.__DOOMPILE_OPTIONS__?.initialDesktop;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.desktop = String(Boolean(desktop));
  const preview = window.__DOOMPILE_MEDIA_STATE__?.previewHeight;
  if (preview) document.documentElement.style.setProperty('--preview-height', preview + 'px');
  else document.documentElement.style.removeProperty('--preview-height');
}
applyAppearance();
window.addEventListener('doompile-media-state', applyAppearance);
const readOnly = Boolean(window.__DOOMPILE_READONLY__);
let active = window.__DOOMPILE_ACTIVE__ !== false;
document.documentElement.dataset.readonly = String(readOnly);
const options = window.__DOOMPILE_OPTIONS__ ?? {};
document.documentElement.dataset.embedded = String(Boolean(options.embedded));
let lastHeight = 0;
let caretFrame = 0;
let lastCaret = '';
let pendingCaretReveal = false;
// In a short embedded view the active item may fit while every other row
// is clipped. Ask the feed to reveal the first few rows with the caret.
// The feed caps the movement at the space available above the keyboard.
function menuReveal(menu: HTMLElement, caret: { top: number; bottom: number }) {
  if (menu.hidden) return;
  const focusedCommand = document.activeElement?.closest('[role="menuitem"]');
  const activeCommand = focusedCommand && menu.contains(focusedCommand) ? focusedCommand :
    menu.querySelector('[data-selected="true"]') ?? menu.querySelector('[role="menuitem"]');
  if (!activeCommand) return;
  const command = activeCommand.getBoundingClientRect();
  const bounds = menu.getBoundingClientRect();
  const options = document.getElementById('block-options')!;
  const preferred = Math.min(options.scrollHeight, 5 * command.height);
  // Before the host grows, even the first button can exceed the clip. Revealing
  // it scrolls the list a few pixels, which is not a user scroll to later items.
  const first = activeCommand === options.firstElementChild;
  const atStart = options.scrollTop < 1 || (first && options.clientHeight < command.height);
  if (atStart && (first || preferred > options.clientHeight + 1)) {
    // Match place(): leave space both between caret and menu and at its far edge.
    const room = preferred + bounds.height - options.clientHeight + 2 * 8;
    if (caret.top < room || bounds.top >= caret.bottom)
      return { menuTop: caret.top, menuBottom: caret.bottom + room };
    return { menuTop: caret.top - room, menuBottom: caret.bottom };
  }
  return { menuTop: command.top, menuBottom: command.bottom };
}

function reportCaret() {
  caretFrame = 0;
  const reveal = pendingCaretReveal;
  pendingCaretReveal = false;
  if (!options.trackCaret) return;
  const menu = document.getElementById('block-menu')!;
  const field = document.activeElement;
  const focused = active && !readOnly && document.hasFocus() && (editor.isFocused || !menu.hidden ||
    !!field?.closest('.tiptap, .selection-tools, .block-handle, .block-menu'));
  const rect = field?.matches('.tiptap textarea, .tiptap input') ? field.getBoundingClientRect() :
    editor.view.coordsAtPos(editor.state.selection.head);
  // A soft wrap can pan the old, shorter WebView until the host applies the
  // new document height. The feed measures from the document origin, so the
  // first reveal must already include that temporary scroll.
  const offset = window.scrollY;
  const command = focused ? menuReveal(menu, rect) : undefined;
  const geometry = {
    focused, top: rect.top + offset, bottom: rect.bottom + offset,
    ...(command && { menuTop: command.menuTop + offset, menuBottom: command.menuBottom + offset }),
  };
  const key = JSON.stringify(geometry);
  if (reveal || key !== lastCaret) { lastCaret = key; send({ type: 'caret', documentToken, ...geometry, reveal: reveal && focused }); }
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
  const body = Math.max(44, Math.ceil(document.querySelector('.editor-stage')!.getBoundingClientRect().height));
  // A one-result slash query should not push the entire inbox off screen.
  const menuHeight = menuOpen ? document.getElementById('block-options')!.scrollHeight +
    (matchMedia('(max-width:600px)').matches ? 20 : 88) : 0;
  const height = Math.max(body, menuOpen ? Math.min(440, body + menuHeight) : toolsOpen ? 180 : 44);
  if (height !== lastHeight) { lastHeight = height; send({ type: 'height', documentToken, height }); }
  scheduleCaret(false);
}
let warningTimer = 0;
function explainLimit() {
  let warning = document.querySelector<HTMLElement>('.editor-limit');
  if (!warning) {
    warning = document.createElement('div');
    warning.className = 'editor-limit';
    warning.setAttribute('role', 'alert');
    warning.textContent = 'Слишком много блоков или уровней вложенности. Раздели текст на несколько заметок.';
    document.body.append(warning);
  }
  window.clearTimeout(warningTimer);
  warningTimer = window.setTimeout(() => warning.remove(), 6500);
}
const noteCommand = (action: NoteAction) => {
  if (active && !readOnly && !options.embedded) send({ type: 'note-action', documentToken, ...action });
};
let controls: EditorControls | undefined;
const editor = new Editor({
  element: document.getElementById('editor')!,
  content: editorChecklist(window.__DOOMPILE_DOCUMENT__ ?? createBlockDocument()),
  extensions: [
    StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false, autolink: true } }),
    taskLists(noteCommand), checklistItem(noteCommand),
    BlockDocument.configure({
      onLimit: explainLimit,
      onProtect: () => { document.getElementById('indent-feedback')!.textContent = inboxHint; },
    }),
    Meeting, Audio, MeetingLink, NoteLink, Photo, MediaClipboard, PlainLinks,
    attachmentBlock(noteCommand),
    ...(!options.embedded ? [noteView(noteCommand)] : []),
    ...(!options.embedded && !readOnly && !options.collapseDraft ? [fileInput(noteCommand)] : []),
    Placeholder.configure({
      includeChildren: false,
      showOnlyCurrent: false,
      // A retained native editor can load while inactive (e.g. a background tab).
      // Build decorations then too: setEditable alone does not rebuild the
      // placeholder plugin's cached state. Read-only versions keep them hidden.
      showOnlyWhenEditable: readOnly,
      placeholder: ({ editor, node, pos }) => {
        const { doc } = editor.state;
        const title = doc.firstChild?.type.name === 'heading' && doc.firstChild.attrs.level === 1;
        if (title && editor.isEmpty) return pos === 0 ? options.placeholder ?? 'Начни с мысли…' : '';
        // Inbox messages form a separate section after the Daily body. Its
        // final writing line still gets one hint when that line is focused.
        if (node.attrs.captureId) return '';
        const end = pos + node.nodeSize;
        const last = end === doc.content.size || (doc.attrs.dailyDate &&
          doc.content.content.slice(doc.resolve(end).index(0)).every(block => block.attrs.captureId));
        return last ? options.placeholder ?? 'Текст или / для команд' : '';
      },
    }),
  ],
  autofocus: false,
  editable: !readOnly && active,
  editorProps: {
    attributes: { 'aria-label': readOnly && !options.embedded ? 'Текст версии' : 'Текст заметки', role: 'textbox', 'aria-readonly': String(readOnly), 'aria-multiline': 'true', spellcheck: 'true' },
    handlePaste(view, event) {
      // Preserve rich paste, internal links, and all edits to existing documents.
      const data = event.clipboardData;
      const { state } = view;
      const { doc } = state;
      const first = doc.firstChild;
      if (!data || !view.editable || options.embedded || doc.attrs.dailyDate || data.files.length ||
          first?.type.name !== 'heading' || first.attrs.level !== 1 || first.attrs.indent || first.content.size ||
          doc.childCount > 2 || (doc.childCount === 2 && (doc.lastChild?.type.name !== 'paragraph' || doc.lastChild.content.size)) ||
          data.getData('text/html')) return false;
      const text = data.getData('text/plain');
      if (!text) return false;
      const blocks = blocksFromText(text);
      if (blocks.length === 1 && blocks[0].type === 'heading') return false;
      const tr = state.tr.replaceWith(0, doc.content.size, blocks.map(block => state.schema.nodeFromJSON(block)));
      tr.setSelection(TextSelection.atEnd(tr.doc));
      // Keep the first typed character after a paste in its own undo group
      // even when the OS delivers both edits within a single history delay.
      view.dispatch(closeHistory(tr).setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView());
      view.dispatch(closeHistory(view.state.tr));
      return true;
    },
    handleKeyDown: (_view, event) => controls?.keyDown(event) || handleEscape(event),
  },
  onUpdate: ({ editor }) => { reportChange(editor); controls?.update(true); scheduleCaret(); },
  onSelectionUpdate: () => { controls?.update(); scheduleCaret(); },
  onTransaction: () => { controls?.update(); scheduleCaret(); },
  onFocus: () => { controls?.update(); scheduleCaret(); },
  onBlur: () => { controls?.update(); scheduleCaret(); },
});
if (!readOnly) controls = new EditorControls(editor);
function applyDocumentPatch(payload: DocumentMediaPatch | undefined) {
  if (!payload || payload.documentToken !== documentToken || !Array.isArray(payload.patches)) return;
  const tr = editor.state.tr;
  let acknowledged = false;
  for (const patch of payload.patches) {
    if (!Number.isSafeInteger(patch.revision) || patch.revision <= mediaRevision) continue;
    if (patch.revision !== mediaRevision + 1 || !Array.isArray(patch.delta?.meetings) || !Array.isArray(patch.delta?.captures)) return;
    for (const meeting of patch.delta.meetings) {
      const positions: number[] = [];
      tr.doc.descendants((node, pos) => { if (node.type.name === 'meeting' && node.attrs.id === meeting.id) positions.push(pos); });
      for (const pos of positions.reverse()) {
        const node = tr.doc.nodeAt(pos)!;
        if (meeting.attrs) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...meeting.attrs });
        const ids = new Set<string>();
        node.forEach(child => { if (child.type.name === 'audio' && child.attrs.id) ids.add(child.attrs.id); });
        const append = meeting.append.filter(audio => typeof audio.attrs?.id === 'string' && !ids.has(audio.attrs.id));
        if (append.length) tr.insert(pos + node.nodeSize - 1, append.map(audio => editor.schema.nodeFromJSON(audio)));
      }
    }
    const ids = new Set<string>();
    tr.doc.forEach(node => { if (node.attrs.captureId) ids.add(node.attrs.captureId); });
    const append = patch.delta.captures.filter(node => typeof node.attrs?.captureId === 'string' && !ids.has(node.attrs.captureId));
    if (append.length) tr.insert(tr.doc.content.size, append.map(node => editor.schema.nodeFromJSON(node)));
    mediaRevision = patch.revision;
    acknowledged = true;
  }
  if (!acknowledged) return;
  // Metadata is independent of the text undo stack. The mapped transaction
  // preserves the current notes, composition and caret, including queued input.
  if (tr.docChanged) editor.view.dispatch(tr.setMeta('addToHistory', false));
  else reportChange(editor); // A removed target stays removed, but still ACKs.
}
// A tab can become inert (and lose focus) before its activity message.
// Keep track of the last control used inside each full document. Returning
// to text restores ProseMirror's selection without another click.
let editingText = false;
if (!readOnly && !options.embedded && !options.collapseDraft) {
  document.addEventListener('focusin', event => {
    if (active && event.target !== document.body) editingText = event.target === editor.view.dom;
  });
}
function setActive(next: boolean) {
  const resume = !active && next && editingText && document.documentElement.dataset.desktop === 'true';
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
  if (active && !readOnly) window.dispatchEvent(new Event('doompile-editor-resumed'));
  if (resume && document.activeElement === document.body) editor.view.focus();
}
window.addEventListener('message', event => {
  if (event.source !== window.parent) return;
  if (event.data?.type === 'editor-viewport' && options.embedded && options.trackCaret &&
      documentToken && event.data.documentToken === documentToken) {
    const viewport = event.data.viewport;
    if (viewport !== null && !(Number.isFinite(viewport?.top) && viewport.top >= 0 && viewport.top < 100000 &&
        Number.isFinite(viewport.height) && viewport.height > 0 && viewport.height < 100000)) return;
    window.__DOOMPILE_VISIBLE_VIEWPORT__ = viewport;
    reportHeight();
    window.dispatchEvent(new Event('doompile-viewport'));
    return;
  }
  if (event.data?.type === 'editor-activity' && typeof event.data.active === 'boolean') setActive(event.data.active);
  if (event.data?.type === 'media-state') {
    window.__DOOMPILE_MEDIA_STATE__ = event.data;
    window.dispatchEvent(new Event('doompile-media-state'));
  }
  if (event.data?.type === 'editor-document-patch') applyDocumentPatch(event.data.patch);
});
window.addEventListener('doompile-active', () => setActive(window.__DOOMPILE_ACTIVE__ !== false));
window.addEventListener('doompile-document-patch', event => applyDocumentPatch((event as CustomEvent<DocumentMediaPatch>).detail ?? window.__DOOMPILE_DOCUMENT_PATCH__));
setActive(active);
const resumeDraft = Boolean(window.__DOOMPILE_AUTOFOCUS__ && editor.state.doc.attrs.inboxOriginId);
if (!readOnly && !options.embedded) {
  installEndTap(editor, resumeDraft);
  installSourceNavigation(editor, () => active, () => {
    // Following an explicit search hit or task takes priority over a tab's
    // old caret. Typing there could edit text far outside the viewport.
    if (!editingText || document.documentElement.dataset.desktop !== 'true') return;
    editingText = false;
    if (editor.view.hasFocus()) editor.view.dom.blur();
  });
}
const dismissMention = !readOnly && !options.embedded
  ? installMentions(editor, action => { if (active) send({ type: 'note-action', documentToken, ...action }); })
  : undefined;
const dismissLink = installLinks(() => active, href => send({ type: 'url-open', documentToken, href }),
  dismissMention ? id => send({ type: 'note-action', documentToken, action: 'open', id }) : undefined);
if (!window.ReactNativeWebView && window.parent !== window) {
  document.addEventListener('keydown', event => {
    if (!active || !documentToken || editor.view.composing ||
        document.documentElement.dataset.desktop !== 'true') return;
    const action = webShortcut(event, true);
    // Only the two commands which preserve and fold a private draft should
    // intercept key presses while the rest of the workspace is hidden.
    if (!action || (options.collapseDraft && action !== 'capture' && action !== 'search')) return;
    event.preventDefault();
    event.stopPropagation();
    send({ type: 'workspace-shortcut', documentToken, action });
  }, true);
}
// ProseMirror consumes every Escape before a key can bubble. Handle it in
// the view, and also at document level for standalone controls and menus.
function handleEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || !active || event.repeat ||
      event.isComposing || event.keyCode === 229 || editor.view.composing ||
      event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  if (dismissMention?.() || dismissLink() || controls?.dismissLayer()) return true;
  if (!options.collapseDraft || options.embedded || !editor.isEditable || !documentToken) return false;
  send({ type: 'collapse-draft', documentToken });
  return true;
}
document.addEventListener('keydown', event => {
  if (handleEscape(event)) event.preventDefault();
});
// Only a new document requests focus. Daily keeps an empty editing line
// after the captured text, so resume at the last character before it.
// A photo needs the empty line, while a blank document begins at its title.
if (!readOnly && window.__DOOMPILE_AUTOFOCUS__) requestAnimationFrame(() => {
  if (!active || document.activeElement !== document.body) return;
  const { state, view } = editor;
  const { doc } = state;
  if (resumeDraft) {
    const last = doc.lastChild;
    const previous = doc.maybeChild(doc.childCount - 2);
    const selection = last?.type.name === 'paragraph' && !last.content.size && previous?.isTextblock
      ? TextSelection.create(doc, doc.content.size - last.nodeSize - 1)
      : TextSelection.atEnd(doc);
    view.dispatch(state.tr.setSelection(selection).setMeta('addToHistory', false));
    const scroller = view.dom.closest<HTMLElement>('.editor-scroll');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }
  view.focus();
});
applyDocumentPatch(window.__DOOMPILE_DOCUMENT_PATCH__);
// An editor can become interactive before it has received the local
// image from the host. Keep the existing picture visible until the first
// media update and decode. Network downloads never block the document.
function presentOpeningPhoto() {
  const root = document.documentElement;
  if (!root.hasAttribute('data-opening-photo')) return false;
  const image = editor.view.dom.querySelector<HTMLImageElement>('.photo-block img');
  if (!image) {
    root.removeAttribute('data-opening-photo');
    return false;
  }
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const show = () => {
    if (listeners.signal.aborted) return;
    listeners.abort();
    root.removeAttribute('data-opening-photo');
    if (!window.ReactNativeWebView) send({ type: 'photo-ready', documentToken });
  };
  let decoding = false;
  const present = () => {
    // An absent local file must not block editing while it downloads.
    if (!image.isConnected || image.hidden) return show();
    // WebKit can paint the caption and reserve the image's full area
    // before it has decoded a pixel, even after load and complete.
    if (decoding) return;
    decoding = true;
    void image.decode().then(show, show);
  };
  window.addEventListener('doompile-media-state', present, options);
  image.addEventListener('load', present, options);
  image.addEventListener('error', show, options);
  for (const type of ['pointerdown', 'keydown', 'beforeinput', 'wheel'])
    window.addEventListener(type, show, { ...options, capture: true });
  return true;
}
send({ type: 'ready', documentToken, waitingForPhoto: presentOpeningPhoto() });
if (options.embedded) {
  // The parent handles extra effort only at its boundary; default scrolling
  // continues to chain normally through this document.
  window.addEventListener('wheel', event => {
    if (event.ctrlKey || !document.getElementById('block-menu')!.hidden || !document.getElementById('selection-tools')!.hidden) return;
    send({ type: 'scrollAttempt', deltaY: event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1) });
  }, { passive: true });
  // A sandboxed frame on WebKit can defer its first animation frame
  // (and ResizeObserver) until the first tap. Size the note on first paint,
  // then again on host resizes and when an initially hidden frame becomes live.
  reportHeight();
  window.addEventListener('resize', reportHeight);
  window.addEventListener('pageshow', reportHeight);
  window.addEventListener('doompile-active', reportHeight);
  new ResizeObserver(reportHeight).observe(document.querySelector('.editor-stage')!);
  // A host WebView clips its DOM. Reserve enough space for the active menu,
  // then return to document height when the user completes the command.
  const overlays = new MutationObserver((changes) => {
    reportHeight();
    if (changes.some(change => change.target === document.getElementById('block-menu') && change.attributeName === 'hidden' && change.oldValue !== (change.target as Element).getAttribute('hidden'))) scheduleCaret();
  });
  overlays.observe(document.getElementById('block-menu')!, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
  overlays.observe(document.getElementById('block-options')!, { childList: true });
  overlays.observe(document.getElementById('selection-tools')!, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
  requestAnimationFrame(reportHeight);
  if (options.trackCaret) {
    const menuSelection = new MutationObserver((changes) => {
      if (changes.some(change => change.oldValue !== (change.target as Element).getAttribute('data-selected'))) scheduleCaret();
    });
    menuSelection.observe(document.getElementById('block-options')!, { subtree: true, attributes: true, attributeFilter: ['data-selected'], attributeOldValue: true });
    window.addEventListener('resize', () => scheduleCaret(false));
    window.addEventListener('focus', () => scheduleCaret());
    window.addEventListener('blur', () => scheduleCaret(false));
    window.addEventListener('doompile-viewport', () => { controls?.update(true); scheduleCaret(false); });
    document.addEventListener('focusin', () => scheduleCaret());
    document.addEventListener('focusout', () => scheduleCaret());
  }
}
