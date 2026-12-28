import { Node, Extension, mergeAttributes, type Editor, type JSONContent, type NodeViewRenderer } from '@tiptap/core';
import { Fragment, Slice, type Node as DocumentNode } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import { blockIndent } from './content';
import { editorIcon } from './icons';
import './bridge';

export type EditorMediaAction =
  | { type: 'meeting-record'; meetingId: string; action: 'start' | 'stop' }
  | { type: 'audio-playback'; audioId: string; action: 'play' | 'pause' }
  | { type: 'audio-playback'; audioId: string; action: 'seek'; positionMs: number }
  | { type: 'note-open'; noteId: string };

export type EditorMediaState = {
  annotation?: { text: string; from?: number; to?: number };
  agents?: boolean;
  shortcuts?: import('./workspace-shortcuts').Shortcuts;
  attachments?: import('./attachments').AttachmentPlacement[];
  mentionOrigin?: string;
  mention?: import('./note-context').MentionResult;
  noteContext?: import('./note-context').NoteContext;
  dark?: boolean;
  desktop?: boolean;
  previewHeight?: number;
  recordingStartFailed?: boolean;
  reveal?: { key: string; path: number[] };
  photos?: Record<string, string | null>;
  recording?: { meetingId?: string; id: string; status: 'recording' | 'interrupted'; paused?: boolean; externalControls?: boolean; durationMs: number } | null;
  playback?: { id: string; status: 'playing' | 'paused' | 'stopped'; durationMs: number; positionMs: number } | null;
  error?: string | null;
  noteLinks?: Record<string, { title: string; available: boolean }>;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const mediaIdentifier = (value: unknown): string | null => typeof value === 'string' && uuidPattern.test(value) ? value.toLowerCase() : null;
const identifier = mediaIdentifier;
const date = (value: unknown): string | null => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null;
const duration = (value: unknown): number => Math.max(0, Math.min(7 * 24 * 60 * 60 * 1000, Math.round(Number(value) || 0)));
export const recordingTime = (value: number): string => {
  const seconds = Math.floor(duration(value) / 1000);
  const hours = Math.floor(seconds / 3600);
  return hours ? `${hours}:${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

export function mediaBlockId(): string {
  return typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, part => {
    const random = Math.floor(Math.random() * 16);
    return (part === 'x' ? random : (random & 3) | 8).toString(16);
  });
}

export function createMeetingBlock(now = new Date().toISOString()): JSONContent {
  return { type: 'meeting', attrs: { id: mediaBlockId(), title: 'Встреча', startedAt: now, audioId: null, durationMs: 0, status: 'ready' }, content: [{ type: 'paragraph' }] };
}

/** A duplicate shares an immutable recording, but is a distinct editable meeting. */
export function duplicateBlock(node: JSONContent): JSONContent {
  const media = node.type === 'meeting' || node.type === 'audio';
  return {
    ...node,
    ...(media || node.attrs?.captureId || node.attrs?.taskId ? { attrs: { ...node.attrs, ...(node.attrs?.taskId ? { taskId: mediaBlockId() } : {}), ...(media ? { id: mediaBlockId() } : {}), ...(node.attrs?.captureId ? { captureId: mediaBlockId() } : {}) } } : {}),
    ...(node.content ? { content: node.content.map(duplicateBlock) } : {}),
  };
}

/** Pasted blocks get fresh identities; recordings and linked notes stay shared. */
export const MediaClipboard = Extension.create({
  name: 'mediaClipboard',
  addProseMirrorPlugins() {
    return [new Plugin({ props: { transformPasted(slice) {
      const copy = (node: DocumentNode): DocumentNode => {
        if (node.isText) return node;
        const media = node.type.name === 'meeting' || node.type.name === 'audio';
        const attrs = media || node.attrs.captureId || node.attrs.taskId ? { ...node.attrs, ...(node.attrs.taskId ? { taskId: mediaBlockId() } : {}), ...(media ? { id: mediaBlockId() } : {}), ...(node.attrs.captureId ? { captureId: mediaBlockId() } : {}) } : node.attrs;
        return node.type.create(attrs, Fragment.fromArray(node.content.content.map(copy)), node.marks);
      };
      return new Slice(Fragment.fromArray(slice.content.content.map(copy)), slice.openStart, slice.openEnd);
    } } })];
  },
});

const attributes = (meeting = false) => ({
  id: { default: null, parseHTML: (element: HTMLElement) => identifier(element.dataset.id), renderHTML: (attrs: Record<string, unknown>) => attrs.id ? { 'data-id': attrs.id } : {} },
  audioId: { default: null, parseHTML: (element: HTMLElement) => identifier(element.dataset.audioId), renderHTML: (attrs: Record<string, unknown>) => attrs.audioId ? { 'data-audio-id': attrs.audioId } : {} },
  startedAt: { default: null, parseHTML: (element: HTMLElement) => date(element.dataset.startedAt), renderHTML: (attrs: Record<string, unknown>) => attrs.startedAt ? { 'data-started-at': attrs.startedAt } : {} },
  durationMs: { default: 0, parseHTML: (element: HTMLElement) => duration(element.dataset.durationMs), renderHTML: (attrs: Record<string, unknown>) => ({ 'data-duration-ms': duration(attrs.durationMs) }) },
  captureId: { default: null, rendered: false, keepOnSplit: false },
  capturedAt: { default: null, rendered: false, keepOnSplit: false },
  ...(meeting ? {
    title: { default: 'Встреча', parseHTML: (element: HTMLElement) => (element.dataset.title ?? 'Встреча').slice(0, 180), renderHTML: (attrs: Record<string, unknown>) => ({ 'data-title': String(attrs.title ?? 'Встреча').slice(0, 180) }) },
    status: { default: 'ready', parseHTML: (element: HTMLElement) => element.dataset.status === 'interrupted' ? 'interrupted' : 'ready', renderHTML: (attrs: Record<string, unknown>) => ({ 'data-status': attrs.status === 'interrupted' ? 'interrupted' : 'ready' }) },
  } : {}),
});

const button = (label: string, icon: Parameters<typeof editorIcon>[0], className = '') => {
  const value = document.createElement('button');
  value.type = 'button';
  value.className = className;
  value.setAttribute('aria-label', label);
  value.title = label;
  value.innerHTML = editorIcon(icon);
  // Playback and stop buttons preserve the caret in the user's meeting notes.
  value.addEventListener('pointerdown', event => event.preventDefault());
  return value;
};
const send = (message: EditorMediaAction) => {
  if (window.__DOOMPILE_ACTIVE__ === false) return;
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
  else window.parent.postMessage(message, '*');
};
const dateLabel = (value: unknown) => {
  const valid = date(value);
  return valid ? new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(valid)) : '';
};

// A keyboard or rotation can shrink the editor before the next keystroke.
// Reveal only a caret covered by the new bottom edge. Leave an offscreen
// caret alone when the user has scrolled away to read the meeting.
function watchMeetingCaret(editor: Editor, notes: HTMLElement) {
  const scroller = document.querySelector<HTMLElement>('.editor-scroll')!;
  let height = 0;
  const focusedCaret = () => {
    const selection = document.getSelection();
    if (!editor.view.hasFocus() || !selection?.isCollapsed || !notes.contains(selection.focusNode)) return;
    return editor.view.coordsAtPos(editor.state.selection.head);
  };
  // A wider layout can reflow many lines before ResizeObserver runs.
  // Remember when the user scrolled away from this insertion point.
  let readingAwayFrom: typeof editor.state.selection | undefined;
  const rememberScroll = () => {
    if (scroller.clientHeight !== Math.round(height)) return;
    const caret = focusedCaret();
    const bounds = scroller.getBoundingClientRect();
    readingAwayFrom = caret && (caret.top >= bounds.bottom || caret.bottom <= bounds.top)
      ? editor.state.selection : undefined;
  };
  const observer = new ResizeObserver(([entry]) => {
    const previous = height;
    height = entry.contentRect.height;
    if (!height || height >= previous || readingAwayFrom === editor.state.selection) return;
    const caret = focusedCaret();
    if (!caret) return;
    const bounds = scroller.getBoundingClientRect();
    if (caret.bottom <= bounds.bottom || caret.top >= bounds.top + previous) return;
    // Allow the same room as typing would, so the first character after a
    // rotation doesn't scroll again. Keep context above a short viewport.
    const padding = parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0;
    const margin = Math.min(padding, height / 3, Math.max(0, height - (caret.bottom - caret.top)));
    scroller.scrollTop += Math.ceil(caret.bottom - bounds.bottom + margin);
  });
  observer.observe(scroller);
  scroller.addEventListener('scroll', rememberScroll, {passive: true});
  return () => {
    observer.disconnect();
    scroller.removeEventListener('scroll', rememberScroll);
  };
}

// Custom node views own their DOM. Tiptap's renderHTML attributes only
// cover serialization, so carry the same indentation into the live view.
function showIndent(element: HTMLElement, node: DocumentNode) {
  const steps = blockIndent(node.attrs.indent);
  if (steps === Number(element.dataset.indent ?? 0)) return;
  if (steps) {
    element.dataset.indent = String(steps);
    element.style.setProperty('--indent', String(steps));
  } else {
    delete element.dataset.indent;
    element.style.removeProperty('--indent');
  }
}

const mediaView = (meeting: boolean): NodeViewRenderer => ({ node, getPos, editor }) => {
  let current = node;
  let requested: 'recording' | 'playback' | null = null;
  const readOnly = Boolean(window.__DOOMPILE_READONLY__);
  const enabled = Boolean(window.__DOOMPILE_OPTIONS__?.mediaEnabled);
  const dom = document.createElement('section');
  dom.className = meeting ? 'meeting-card' : 'audio-card';
  dom.dataset.type = meeting ? 'meeting' : 'audio';
  dom.setAttribute('role', 'group');
  dom.setAttribute('aria-label', meeting ? 'Встреча' : 'Голосовое сообщение');
  const header = document.createElement('div');
  header.className = 'meeting-header';
  header.contentEditable = 'false';
  const glyph = document.createElement('span');
  glyph.className = 'meeting-glyph';
  glyph.innerHTML = editorIcon(meeting ? 'calendar' : 'mic');
  const title = document.createElement(meeting ? 'textarea' : 'span');
  title.className = 'meeting-title';
  if (title instanceof HTMLTextAreaElement) {
    title.rows = 1; title.enterKeyHint = 'next'; title.maxLength = 180; title.placeholder = 'Название встречи';
    title.setAttribute('aria-label', 'Название встречи'); title.readOnly = readOnly;
    title.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || readOnly || !editor.isEditable) return;
      event.preventDefault();
      const pos = getPos();
      if (typeof pos === 'number') editor.commands.focus(pos + 2);
    });
    title.addEventListener('input', () => {
      if (readOnly || !editor.isEditable) return;
      if (/[\r\n]/.test(title.value)) title.value = title.value.replace(/[\r\n]+/g, ' ');
      const pos = getPos();
      if (typeof pos === 'number') editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, title: title.value.slice(0, 180) }));
    });
  } else title.textContent = 'Голосовое сообщение';
  const when = document.createElement('span');
  when.className = 'meeting-date';
  header.append(glyph, title, when);
  const controls = document.createElement('div');
  controls.className = 'meeting-controls'; controls.contentEditable = 'false';
  const record = button('Записать встречу', 'mic', 'meeting-record');
  const recordText = document.createElement('span');
  recordText.textContent = 'Записать'; record.append(recordText);
  const timer = document.createElement('span'); timer.className = 'meeting-timer';
  const recordingStatus = document.createElement('span'); recordingStatus.className = 'meeting-recording-status';
  recordingStatus.setAttribute('role', 'status');
  controls.append(recordingStatus, timer, record);
  const interruption = document.createElement('div');
  interruption.className = 'recording-interrupted';
  interruption.contentEditable = 'false';
  interruption.setAttribute('role', 'status');
  interruption.textContent = 'Запись прервана · сохранена доступная часть';
  const player = document.createElement('div');
  player.className = 'meeting-player'; player.contentEditable = 'false';
  const play = button('Воспроизвести запись', 'play', 'audio-play');
  const progress = document.createElement('div');
  progress.className = 'audio-progress'; progress.setAttribute('role', 'progressbar');
  progress.setAttribute('aria-label', 'Воспроизведение записи'); progress.setAttribute('aria-valuemin', '0');
  const fill = document.createElement('span'); progress.append(fill);
  let seekDuration = 0, dragId: number | null = null, dragTarget = 0;
  const seek = (ms: number) => {
    const audioId = identifier(current.attrs.audioId);
    if (!audioId || !seekDuration || !Number.isFinite(ms)) return;
    requested = 'playback';
    send({ type: 'audio-playback', action: 'seek', audioId, positionMs: Math.max(0, Math.min(seekDuration, Math.round(ms))) });
  };
  const drag = (event: PointerEvent) => {
    if (event.pointerId !== dragId || !seekDuration) return;
    const rect = progress.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.x) / Math.max(1, rect.width)));
    dragTarget = fraction * seekDuration;
    fill.style.width = (fraction * 100) + '%';
    position.textContent = recordingTime(dragTarget) + ' / ' + recordingTime(seekDuration);
  };
  progress.addEventListener('pointerdown', event => {
    if (!seekDuration || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    dragId = event.pointerId;
    progress.setPointerCapture(dragId);
    drag(event);
  });
  progress.addEventListener('pointermove', drag);
  progress.addEventListener('pointerup', event => {
    if (event.pointerId !== dragId) return;
    drag(event);
    dragId = null;
    seek(dragTarget);
  });
  progress.addEventListener('lostpointercapture', () => {
    if (dragId !== null) { dragId = null; render(); }
  });
  progress.addEventListener('keydown', event => {
    const from = Number(progress.getAttribute('aria-valuenow'));
    const times: Record<string, number> = {
      ArrowLeft: from - 5000, ArrowDown: from - 5000, ArrowUp: from + 5000, ArrowRight: from + 5000, Home: 0, End: seekDuration,
    };
    if (!Object.prototype.hasOwnProperty.call(times, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    seek(times[event.key]);
  });
  const position = document.createElement('span'); position.className = 'audio-duration';
  player.append(play, progress, position);
  const error = document.createElement('p'); error.className = 'media-error'; error.setAttribute('role', 'alert'); error.hidden = true;
  dom.append(header);
  if (meeting) header.append(controls);
  dom.append(interruption, player, error);
  let contentDOM: HTMLElement | undefined;
  let stopWatchingCaret: (() => void) | undefined;
  if (meeting) {
    contentDOM = document.createElement('div'); contentDOM.className = 'meeting-notes';
    contentDOM.setAttribute('role', 'textbox'); contentDOM.setAttribute('aria-label', 'Заметки встречи');
    contentDOM.setAttribute('aria-multiline', 'true'); contentDOM.setAttribute('aria-readonly', String(readOnly));
    dom.append(contentDOM);
  } else dom.contentEditable = 'false';

  const render = () => {
    showIndent(dom, current);
    const state = window.__DOOMPILE_MEDIA_STATE__ ?? {};
    const meetingId = identifier(current.attrs.id);
    const audioId = identifier(current.attrs.audioId);
    const recording = meeting && meetingId && state.recording?.meetingId === meetingId ? state.recording : null;
    const playing = audioId && state.playback?.id === audioId ? state.playback : null;
    const isPlaying = playing?.status === 'playing';
    const currentDuration = recording?.durationMs ?? current.attrs.durationMs;
    dom.dataset.id = meetingId ?? '';
    const external = recording?.externalControls && recording.status === 'recording';
    if (external && contentDOM && !readOnly && !window.__DOOMPILE_OPTIONS__?.embedded) {
      stopWatchingCaret ??= watchMeetingCaret(editor, contentDOM);
    } else if (stopWatchingCaret) {
      stopWatchingCaret();
      stopWatchingCaret = undefined;
    }
    dom.dataset.recording = String(recording?.status === 'recording' && !external);
    dom.dataset.paused = String(!!recording?.paused);
    dom.dataset.audio = String(!!audioId);
    dom.dataset.interrupted = String(current.attrs.status === 'interrupted');
    if (title instanceof HTMLTextAreaElement) {
      // The hidden grid cell sizes the textarea on resize and when the timer
      // changes width. A timer tick never resets the selection or measures layout.
      const name = String(current.attrs.title ?? 'Встреча');
      if (title.value !== name) title.value = name;
      if (header.dataset.title !== name) header.dataset.title = name;
    }
    when.textContent = dateLabel(current.attrs.startedAt);
    interruption.hidden = current.attrs.status !== 'interrupted' || !!recording;
    timer.textContent = recordingTime(currentDuration);
    timer.hidden = !recording;
    record.hidden = !meeting || readOnly;
    record.disabled = !enabled || !meetingId || Boolean(state.recording && !recording);
    const stop = recording?.status === 'recording';
    const recordIcon = stop ? 'square' : 'mic';
    if (record.dataset.icon !== recordIcon) {
      const temp = document.createElement('span'); temp.innerHTML = editorIcon(recordIcon);
      record.firstElementChild?.replaceWith(...Array.from(temp.childNodes));
      record.dataset.icon = recordIcon;
    }
    recordText.textContent = stop ? 'Завершить' : audioId ? 'Дополнить' : 'Записать';
    recordText.hidden = stop || !!audioId;
    record.setAttribute('aria-label', stop ? 'Завершить запись встречи' : 'Записать встречу');
    record.title = !enabled || !meetingId ? 'Запись недоступна в этом просмотре' : record.disabled ? 'Сначала заверши текущую запись' : record.getAttribute('aria-label')!;
    recordingStatus.textContent = stop ? recording?.paused ? 'Пауза' : 'Запись' : '';
    recordingStatus.hidden = !stop;
    // The global transport remains in reach when this card scrolls away.
    // Standalone editor hosts without a transport still need these controls.
    controls.hidden = !!external || (!recording && readOnly);
    player.hidden = !audioId;
    play.disabled = !enabled || !audioId || Boolean(state.recording);
    const playIcon = isPlaying ? 'pause' : 'play';
    if (play.dataset.icon !== playIcon) { play.innerHTML = editorIcon(playIcon); play.dataset.icon = playIcon; }
    const playLabel = `${isPlaying ? 'Приостановить' : 'Воспроизвести'} ${meeting ? 'запись встречи' : 'голосовое сообщение'}`;
    play.setAttribute('aria-label', playLabel); play.title = state.recording ? 'Сначала заверши запись' : enabled ? playLabel : 'Прослушивание недоступно в этом просмотре';
    const total = Math.max(duration(current.attrs.durationMs), duration(playing?.durationMs));
    const elapsed = Math.min(total, duration(playing?.positionMs));
    seekDuration = playing && !play.disabled ? total : 0;
    progress.tabIndex = seekDuration ? 0 : -1;
    progress.setAttribute('role', seekDuration ? 'slider' : 'progressbar');
    progress.setAttribute('aria-label', seekDuration ? 'Позиция в записи' : 'Воспроизведение записи');
    if (!seekDuration) dragId = null;
    if (dragId === null) fill.style.width = total ? (elapsed / total * 100) + '%' : '0%';
    progress.setAttribute('aria-valuemax', String(total)); progress.setAttribute('aria-valuenow', String(elapsed));
    progress.setAttribute('aria-valuetext', `${recordingTime(elapsed)} из ${recordingTime(total)}`);
    if (dragId === null) position.textContent = playing ? `${recordingTime(elapsed)} / ${recordingTime(total)}` : recordingTime(total);
    // The host showed the start failure. A later playback failure belongs
    // to the player that requested it, even if both cards are in this note.
    if (state.recordingStartFailed && requested === 'recording') requested = null;
    if (requested && state.error) { error.textContent = state.error; error.hidden = false; requested = null; }
    else if (!state.error) error.hidden = true;
    if (recording || playing) requested = null;
  };
  record.addEventListener('click', () => {
    const meetingId = identifier(current.attrs.id);
    if (!meetingId || record.disabled || readOnly || !editor.isEditable) return;
    requested = 'recording'; error.hidden = true;
    send({ type: 'meeting-record', meetingId, action: window.__DOOMPILE_MEDIA_STATE__?.recording?.meetingId === meetingId ? 'stop' : 'start' });
  });
  play.addEventListener('click', () => {
    const audioId = identifier(current.attrs.audioId);
    if (!audioId || play.disabled) return;
    requested = 'playback'; error.hidden = true;
    send({ type: 'audio-playback', audioId, action: window.__DOOMPILE_MEDIA_STATE__?.playback?.id === audioId && window.__DOOMPILE_MEDIA_STATE__.playback.status === 'playing' ? 'pause' : 'play' });
  });
  window.addEventListener('doompile-media-state', render);
  render();
  return {
    dom, contentDOM,
    update(next) { if (next.type !== current.type) return false; current = next; render(); return true; },
    stopEvent(event) { return event.target instanceof globalThis.Node && !contentDOM?.contains(event.target); },
    ignoreMutation(mutation) { return !contentDOM?.contains(mutation.target); },
    destroy() {
      stopWatchingCaret?.();
      window.removeEventListener('doompile-media-state', render);
    },
  };
};

export const Meeting = Node.create({
  name: 'meeting', group: 'block', content: 'block+', defining: true, isolating: true,
  addAttributes: () => attributes(true),
  parseHTML: () => [{ tag: 'section[data-type="meeting"]', contentElement: '.meeting-notes', getAttrs: element => identifier(element.dataset.id) && date(element.dataset.startedAt) && (!element.dataset.audioId || identifier(element.dataset.audioId)) ? {} : false }],
  renderHTML: ({ HTMLAttributes, node }) => ['section', mergeAttributes(HTMLAttributes, { 'data-type': 'meeting' }), ['header', { contenteditable: 'false' }, String(node.attrs.title || 'Встреча')], ['div', { class: 'meeting-notes' }, 0]],
  addNodeView: () => mediaView(true),
});

export const Audio = Node.create({
  name: 'audio', group: 'block', atom: true,
  addAttributes: () => ({ ...attributes(), waveform: { default: null, rendered: false } }),
  parseHTML: () => [{ tag: 'section[data-type="audio"]', getAttrs: element => identifier(element.dataset.id) && identifier(element.dataset.audioId) && date(element.dataset.startedAt) ? {} : false }],
  renderHTML: ({ HTMLAttributes, node }) => ['section', mergeAttributes(HTMLAttributes, { 'data-type': 'audio' }), `Голосовое сообщение · ${recordingTime(node.attrs.durationMs)}`],
  addNodeView: () => mediaView(false),
});

const linkedNote = (name: 'meetingLink' | 'noteLink') => Node.create({
  name, group: 'block', atom: true,
  addAttributes: () => ({
    noteId: { default: null, parseHTML: (element: HTMLElement) => identifier(element.dataset.noteId), renderHTML: attrs => attrs.noteId ? { 'data-note-id': attrs.noteId } : {} },
    title: { default: 'Встреча', parseHTML: (element: HTMLElement) => (element.dataset.title ?? 'Встреча').slice(0, 180), renderHTML: attrs => ({ 'data-title': String(attrs.title ?? 'Встреча').slice(0, 180) }) },
    startedAt: attributes().startedAt,
    durationMs: attributes().durationMs,
    captureId: { default: null, rendered: false, keepOnSplit: false },
    capturedAt: { default: null, rendered: false, keepOnSplit: false },
  }),
  parseHTML: () => [{ tag: 'section[data-type="' + name + '"]', getAttrs: element => identifier(element.dataset.noteId) && date(element.dataset.startedAt) ? {} : false }],
  renderHTML: ({ HTMLAttributes, node }) => ['section', mergeAttributes(HTMLAttributes, { 'data-type': name }), String(node.attrs.title || 'Встреча')],
  addNodeView: () => ({ node }) => {
    let current = node;
    const dom = document.createElement('section'); dom.className = 'meeting-link'; dom.contentEditable = 'false'; dom.dataset.type = name;
    const open = button(name === 'noteLink' ? 'Открыть заметку' : 'Открыть заметку встречи', name === 'noteLink' ? 'file' : 'calendar', 'meeting-link-open');
    const copy = document.createElement('span'); copy.className = 'meeting-link-copy';
    const title = document.createElement('strong'); const detail = document.createElement('small');
    copy.append(title, detail); open.append(copy); dom.append(open);
    const render = () => {
      showIndent(dom, current);
      const noteId = identifier(current.attrs.noteId);
      const linked = noteId ? window.__DOOMPILE_MEDIA_STATE__?.noteLinks?.[noteId] : undefined;
      dom.dataset.unavailable = String(linked?.available === false);
      title.textContent = linked?.title || String(current.attrs.title ?? 'Встреча');
      detail.textContent = linked?.available === false ? 'Заметка недоступна' : [dateLabel(current.attrs.startedAt), name === 'noteLink' ? '' : recordingTime(current.attrs.durationMs)].filter(Boolean).join(' · ');
      open.disabled = !noteId || linked?.available === false || !window.__DOOMPILE_OPTIONS__?.mediaEnabled;
    };
    open.addEventListener('click', () => { const noteId = identifier(current.attrs.noteId); if (noteId && !open.disabled) send({ type: 'note-open', noteId }); });
    window.addEventListener('doompile-media-state', render);
    render();
    return { dom, update(next) { if (next.type !== current.type) return false; current = next; render(); return true; }, stopEvent: () => true, ignoreMutation: () => true, destroy() { window.removeEventListener('doompile-media-state', render); } };
  },
});

export const MeetingLink = linkedNote('meetingLink');
export const NoteLink = linkedNote('noteLink');

/** Only an account-scoped ID and caption enter ProseMirror. The host resolves
 * the bytes, so neither file URLs nor credentials are exposed to pasted HTML. */
export const Photo = Node.create({
  name: "photo", group: "block", atom: true,
  addAttributes: () => ({
    photoId: { default: null, rendered: false },
    caption: { default: "", rendered: false },
    captureId: { default: null, rendered: false, keepOnSplit: false },
    capturedAt: { default: null, rendered: false, keepOnSplit: false },
  }),
  renderHTML: ({ node }) => ["figure", { "data-type": "photo" }, String(node.attrs.caption || "Фотография")],
  addNodeView: () => ({ node, getPos, editor }) => {
    let current = node;
    const figure = document.createElement("figure");
    figure.className = "photo-block";
    figure.contentEditable = "false";
    const image = document.createElement("img");
    const status = document.createElement("span");
    const caption = document.createElement("textarea");
    caption.setAttribute("aria-label", "Подпись к фото");
    caption.maxLength = 8192;
    caption.rows = 1;
    caption.readOnly = Boolean(window.__DOOMPILE_READONLY__);
    caption.placeholder = caption.readOnly ? "" : "Добавить подпись";
    const fit = () => {
      caption.style.height = "auto";
      caption.style.height = Math.min(230, Math.max(34, caption.scrollHeight)) + "px";
    };
    caption.addEventListener("input", () => {
      if (!editor.isEditable || caption.readOnly) return;
      const pos = getPos();
      if (typeof pos === "number") editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, caption: caption.value }));
      fit();
    });
    const render = () => {
      showIndent(figure, current);
      const id = identifier(current.attrs.photoId);
      const data = id && window.__DOOMPILE_MEDIA_STATE__?.photos?.[id];
      const available = Boolean(data && /^data:image\/(png|jpeg);base64,/.test(data));
      if (available && image.getAttribute("src") !== data) image.src = data!;
      if (!available) image.removeAttribute("src");
      image.alt = current.attrs.caption || "Фотография";
      image.hidden = !available;
      status.hidden = available;
      status.textContent = data === null ? "Фотография пока недоступна" : "Загружаем фото…";
      if (caption.value !== current.attrs.caption) caption.value = current.attrs.caption || "";
      caption.hidden = caption.readOnly && !caption.value;
      requestAnimationFrame(fit);
    };
    figure.append(image, status, caption);
    window.addEventListener("doompile-media-state", render);
    render();
    return { dom: figure,
      update(next) { if (next.type !== current.type) return false; current = next; render(); return true; },
      stopEvent(event) { return event.target === caption; }, ignoreMutation: () => true,
      destroy() { window.removeEventListener("doompile-media-state", render); },
    };
  },
});
