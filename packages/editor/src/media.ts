import { Node, Extension, mergeAttributes, type JSONContent, type NodeViewRenderer } from '@tiptap/core';
import { Fragment, Slice, type Node as DocumentNode } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import { editorIcon } from './icons';
import './bridge';

export type EditorMediaAction =
  | { type: 'meeting-record'; meetingId: string; action: 'start' | 'stop' }
  | { type: 'audio-playback'; audioId: string; action: 'play' | 'pause' }
  | { type: 'note-open'; noteId: string };

export type EditorMediaState = {
  recording?: { meetingId?: string; id: string; status: 'recording' | 'interrupted'; durationMs: number } | null;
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
    ...(media || node.attrs?.captureId ? { attrs: { ...node.attrs, ...(media ? { id: mediaBlockId() } : {}), ...(node.attrs?.captureId ? { captureId: mediaBlockId() } : {}) } } : {}),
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
        const attrs = media || node.attrs.captureId ? { ...node.attrs, ...(media ? { id: mediaBlockId() } : {}), ...(node.attrs.captureId ? { captureId: mediaBlockId() } : {}) } : node.attrs;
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

const mediaView = (meeting: boolean): NodeViewRenderer => ({ node, getPos, editor }) => {
  let current = node;
  let requested = false;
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
  const title = document.createElement(meeting ? 'input' : 'span');
  title.className = 'meeting-title';
  if (title instanceof HTMLInputElement) {
    title.type = 'text'; title.maxLength = 180; title.placeholder = 'Название встречи';
    title.setAttribute('aria-label', 'Название встречи'); title.readOnly = readOnly;
    title.addEventListener('input', () => {
      if (readOnly || !editor.isEditable) return;
      const pos = getPos();
      if (typeof pos === 'number') editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, title: title.value.slice(0, 180) }));
    });
  } else title.textContent = 'Голосовое сообщение';
  const when = document.createElement('span');
  when.className = 'meeting-date';
  header.append(glyph, title, when);
  const controls = document.createElement('div');
  controls.className = 'meeting-controls'; controls.contentEditable = 'false';
  const notesLabel = document.createElement('span');
  notesLabel.className = 'meeting-notes-label';
  notesLabel.innerHTML = `${editorIcon('square-pen')}<span>Заметки</span>`;
  const record = button('Записать встречу', 'mic', 'meeting-record');
  const recordText = document.createElement('span');
  recordText.textContent = 'Записать'; record.append(recordText);
  const timer = document.createElement('span'); timer.className = 'meeting-timer';
  const recordingStatus = document.createElement('span'); recordingStatus.className = 'meeting-recording-status';
  recordingStatus.setAttribute('role', 'status');
  controls.append(notesLabel, timer, record);
  const player = document.createElement('div');
  player.className = 'meeting-player'; player.contentEditable = 'false';
  const play = button('Воспроизвести запись', 'play', 'audio-play');
  const progress = document.createElement('div');
  progress.className = 'audio-progress'; progress.setAttribute('role', 'progressbar');
  progress.setAttribute('aria-label', 'Воспроизведение записи'); progress.setAttribute('aria-valuemin', '0');
  const fill = document.createElement('span'); progress.append(fill);
  const position = document.createElement('span'); position.className = 'audio-duration';
  player.append(play, progress, position);
  const error = document.createElement('p'); error.className = 'media-error'; error.setAttribute('role', 'alert'); error.hidden = true;
  dom.append(header);
  if (meeting) dom.append(controls);
  dom.append(recordingStatus, player, error);
  let contentDOM: HTMLElement | undefined;
  if (meeting) {
    contentDOM = document.createElement('div'); contentDOM.className = 'meeting-notes';
    contentDOM.setAttribute('role', 'textbox'); contentDOM.setAttribute('aria-label', 'Заметки встречи');
    contentDOM.setAttribute('aria-multiline', 'true'); contentDOM.setAttribute('aria-readonly', String(readOnly));
    dom.append(contentDOM);
  } else dom.contentEditable = 'false';

  const render = () => {
    const state = window.__DOOMPILE_MEDIA_STATE__ ?? {};
    const meetingId = identifier(current.attrs.id);
    const audioId = identifier(current.attrs.audioId);
    const recording = meeting && meetingId && state.recording?.meetingId === meetingId ? state.recording : null;
    const playing = audioId && state.playback?.id === audioId ? state.playback : null;
    const isPlaying = playing?.status === 'playing';
    const currentDuration = recording?.durationMs ?? current.attrs.durationMs;
    dom.dataset.id = meetingId ?? '';
    dom.dataset.recording = String(recording?.status === 'recording');
    dom.dataset.interrupted = String(current.attrs.status === 'interrupted');
    if (title instanceof HTMLInputElement && title.value !== String(current.attrs.title ?? 'Встреча')) title.value = String(current.attrs.title ?? 'Встреча');
    when.textContent = dateLabel(current.attrs.startedAt);
    timer.textContent = recordingTime(currentDuration);
    timer.hidden = !recording;
    record.hidden = !meeting || readOnly || Boolean(audioId) && !recording;
    record.disabled = !enabled || !meetingId || Boolean(state.recording && !recording);
    const stop = recording?.status === 'recording';
    const recordIcon = stop ? 'square' : 'mic';
    if (record.dataset.icon !== recordIcon) {
      const temp = document.createElement('span'); temp.innerHTML = editorIcon(recordIcon);
      record.firstElementChild?.replaceWith(...Array.from(temp.childNodes));
      record.dataset.icon = recordIcon;
    }
    recordText.textContent = stop ? 'Завершить' : 'Записать';
    record.setAttribute('aria-label', stop ? 'Завершить запись встречи' : 'Записать встречу');
    record.title = !enabled || !meetingId ? 'Запись недоступна в этом просмотре' : record.disabled ? 'Сначала заверши текущую запись' : record.getAttribute('aria-label')!;
    recordingStatus.textContent = stop ? 'Идёт запись · можно продолжать заметки' : current.attrs.status === 'interrupted' ? 'Запись прервана · сохранена доступная часть' : '';
    recordingStatus.hidden = !recordingStatus.textContent;
    player.hidden = !audioId;
    play.disabled = !enabled || !audioId || Boolean(state.recording);
    const playIcon = isPlaying ? 'pause' : 'play';
    if (play.dataset.icon !== playIcon) { play.innerHTML = editorIcon(playIcon); play.dataset.icon = playIcon; }
    const playLabel = `${isPlaying ? 'Приостановить' : 'Воспроизвести'} ${meeting ? 'запись встречи' : 'голосовое сообщение'}`;
    play.setAttribute('aria-label', playLabel); play.title = state.recording ? 'Сначала заверши запись' : enabled ? playLabel : 'Прослушивание недоступно в этом просмотре';
    const total = Math.max(duration(current.attrs.durationMs), duration(playing?.durationMs));
    const elapsed = Math.min(total, duration(playing?.positionMs));
    fill.style.width = `${total ? elapsed / total * 100 : 0}%`;
    progress.setAttribute('aria-valuemax', String(total)); progress.setAttribute('aria-valuenow', String(elapsed));
    progress.setAttribute('aria-valuetext', `${recordingTime(elapsed)} из ${recordingTime(total)}`);
    position.textContent = playing ? `${recordingTime(elapsed)} / ${recordingTime(total)}` : recordingTime(total);
    if (requested && state.error) { error.textContent = state.error; error.hidden = false; requested = false; }
    else if (!state.error) error.hidden = true;
    if (recording || playing) requested = false;
  };
  record.addEventListener('click', () => {
    const meetingId = identifier(current.attrs.id);
    if (!meetingId || record.disabled || readOnly || !editor.isEditable) return;
    requested = true; error.hidden = true;
    send({ type: 'meeting-record', meetingId, action: window.__DOOMPILE_MEDIA_STATE__?.recording?.meetingId === meetingId ? 'stop' : 'start' });
  });
  play.addEventListener('click', () => {
    const audioId = identifier(current.attrs.audioId);
    if (!audioId || play.disabled) return;
    requested = true; error.hidden = true;
    send({ type: 'audio-playback', audioId, action: window.__DOOMPILE_MEDIA_STATE__?.playback?.id === audioId && window.__DOOMPILE_MEDIA_STATE__.playback.status === 'playing' ? 'pause' : 'play' });
  });
  window.addEventListener('doompile-media-state', render);
  render();
  return {
    dom, contentDOM,
    update(next) { if (next.type !== current.type) return false; current = next; render(); return true; },
    stopEvent(event) { return event.target instanceof globalThis.Node && !contentDOM?.contains(event.target); },
    ignoreMutation(mutation) { return !contentDOM?.contains(mutation.target); },
    destroy() { window.removeEventListener('doompile-media-state', render); },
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
  addAttributes: () => attributes(),
  parseHTML: () => [{ tag: 'section[data-type="audio"]', getAttrs: element => identifier(element.dataset.id) && identifier(element.dataset.audioId) && date(element.dataset.startedAt) ? {} : false }],
  renderHTML: ({ HTMLAttributes, node }) => ['section', mergeAttributes(HTMLAttributes, { 'data-type': 'audio' }), `Голосовое сообщение · ${recordingTime(node.attrs.durationMs)}`],
  addNodeView: () => mediaView(false),
});

export const MeetingLink = Node.create({
  name: 'meetingLink', group: 'block', atom: true,
  addAttributes: () => ({
    noteId: { default: null, parseHTML: (element: HTMLElement) => identifier(element.dataset.noteId), renderHTML: attrs => attrs.noteId ? { 'data-note-id': attrs.noteId } : {} },
    title: { default: 'Встреча', parseHTML: (element: HTMLElement) => (element.dataset.title ?? 'Встреча').slice(0, 180), renderHTML: attrs => ({ 'data-title': String(attrs.title ?? 'Встреча').slice(0, 180) }) },
    startedAt: attributes().startedAt,
    durationMs: attributes().durationMs,
    captureId: { default: null, rendered: false, keepOnSplit: false },
    capturedAt: { default: null, rendered: false, keepOnSplit: false },
  }),
  parseHTML: () => [{ tag: 'section[data-type="meetingLink"]', getAttrs: element => identifier(element.dataset.noteId) && date(element.dataset.startedAt) ? {} : false }],
  renderHTML: ({ HTMLAttributes, node }) => ['section', mergeAttributes(HTMLAttributes, { 'data-type': 'meetingLink' }), String(node.attrs.title || 'Встреча')],
  addNodeView: () => ({ node }) => {
    let current = node;
    const dom = document.createElement('section'); dom.className = 'meeting-link'; dom.contentEditable = 'false'; dom.dataset.type = 'meetingLink';
    const open = button('Открыть заметку встречи', 'calendar', 'meeting-link-open');
    const copy = document.createElement('span'); copy.className = 'meeting-link-copy';
    const title = document.createElement('strong'); const detail = document.createElement('small');
    copy.append(title, detail); open.append(copy); dom.append(open);
    const render = () => {
      const noteId = identifier(current.attrs.noteId);
      const linked = noteId ? window.__DOOMPILE_MEDIA_STATE__?.noteLinks?.[noteId] : undefined;
      dom.dataset.unavailable = String(linked?.available === false);
      title.textContent = linked?.title || String(current.attrs.title ?? 'Встреча');
      detail.textContent = linked?.available === false ? 'Заметка недоступна' : [dateLabel(current.attrs.startedAt), recordingTime(current.attrs.durationMs)].filter(Boolean).join(' · ');
      open.disabled = !noteId || linked?.available === false || !window.__DOOMPILE_OPTIONS__?.mediaEnabled;
    };
    open.addEventListener('click', () => { const noteId = identifier(current.attrs.noteId); if (noteId && !open.disabled) send({ type: 'note-open', noteId }); });
    window.addEventListener('doompile-media-state', render);
    render();
    return { dom, update(next) { if (next.type !== current.type) return false; current = next; render(); return true; }, stopEvent: () => true, ignoreMutation: () => true, destroy() { window.removeEventListener('doompile-media-state', render); } };
  },
});
