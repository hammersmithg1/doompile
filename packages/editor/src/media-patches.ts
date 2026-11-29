import type { JSONContent } from '@tiptap/core';
import { documentKey } from './document-key';

export type MeetingMediaPatch = {
  id: string;
  attrs?: { audioId: string; startedAt: string; durationMs: number; status: string };
  append: JSONContent[];
};
export type MediaDelta = { meetings: MeetingMediaPatch[]; captures: JSONContent[] };
export type DocumentMediaPatch = { documentToken: string; patches: Array<{ revision: number; delta: MediaDelta }> };
export type EditorChangeVersion = { documentToken: string; changeSequence: number; mediaRevision: number };
const mediaAttributes = ['audioId', 'startedAt', 'durationMs', 'status'];
const id = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const same = (left: JSONContent, right: JSONContent) => documentKey(left) === documentKey(right);
const shallow = (node: JSONContent, omitMedia = false) => {
  const value = { ...node }; delete value.content;
  if (omitMedia) value.attrs = Object.fromEntries(Object.entries(node.attrs ?? {}).filter(([key]) => !mediaAttributes.includes(key)));
  return value;
};
const isAudio = (node: JSONContent) => node.type === 'audio' && id(node.attrs?.id) && id(node.attrs?.audioId);
const isCapture = (node: JSONContent) => id(node.attrs?.captureId) && (isAudio(node) || node.type === 'meetingLink' && id(node.attrs?.noteId));

/** Recognize recording attachment/appends only; text edits and removals are resets. */
export function mediaDelta(before: JSONContent, after: JSONContent): MediaDelta | null {
  const result: MediaDelta = { meetings: [], captures: [] };
  const visit = (left: JSONContent, right: JSONContent): boolean => {
    const meeting = left.type === 'meeting' && right.type === 'meeting' && id(left.attrs?.id) && left.attrs?.id === right.attrs?.id;
    if (!same(shallow(left, meeting), shallow(right, meeting))) return false;
    let patch: MeetingMediaPatch | undefined;
    if (meeting && !same(shallow(left), shallow(right))) {
      if (!id(right.attrs?.audioId) || typeof right.attrs?.startedAt !== 'string' || !Number.isFinite(Date.parse(right.attrs.startedAt)) || !Number.isSafeInteger(right.attrs?.durationMs) || right.attrs.durationMs < 0 || !['ready', 'interrupted'].includes(right.attrs?.status ?? 'ready')) return false;
      patch = { id: left.attrs!.id, attrs: { audioId: right.attrs.audioId, startedAt: right.attrs.startedAt, durationMs: right.attrs.durationMs, status: right.attrs.status ?? 'ready' }, append: [] };
    }
    const a = left.content ?? [], b = right.content ?? [];
    if (b.length < a.length) return false;
    for (let index = 0; index < a.length; index++) if (!visit(a[index], b[index])) return false;
    const added = b.slice(a.length);
    if (added.length) {
      if (meeting && added.every(isAudio)) {
        patch ??= { id: left.attrs!.id, append: [] };
        patch.append = added;
      } else if (left.type === 'doc' && added.every(isCapture)) result.captures.push(...added);
      else return false;
    }
    if (patch) result.meetings.push(patch);
    return true;
  };
  return visit(before, after) ? result : null;
}

export const hasMediaDelta = (delta: MediaDelta) => delta.meetings.length > 0 || delta.captures.length > 0;
const audioKey = (node: JSONContent) => node.type === 'audio' && id(node.attrs?.id) ? node.attrs.id : null;

/** Patch matching nodes only: an intentional deletion never resurrects a block. */
export function applyMediaDelta(document: JSONContent, delta: MediaDelta): JSONContent {
  const patches = new Map(delta.meetings.map(patch => [patch.id, patch]));
  const visit = (node: JSONContent): JSONContent => {
    const patch = node.type === 'meeting' ? patches.get(node.attrs?.id) : undefined;
    let content = node.content?.map(visit);
    if (patch) {
      content ??= [];
      const keys = new Set(content.map(audioKey).filter(Boolean));
      for (const audio of patch.append) {
        const key = audioKey(audio);
        if (key && !keys.has(key)) { content.push(audio); keys.add(key); }
      }
    }
    return { ...node, ...(patch?.attrs ? { attrs: { ...node.attrs, ...patch.attrs } } : {}), ...(content ? { content } : {}) };
  };
  const next = visit(document);
  if (next.type === 'doc' && delta.captures.length) {
    const content = [...(next.content ?? [])];
    const keys = new Set(content.map(node => node.attrs?.captureId).filter(Boolean));
    for (const capture of delta.captures) if (!keys.has(capture.attrs?.captureId)) { content.push(capture); keys.add(capture.attrs?.captureId); }
    next.content = content;
  }
  return next;
}

export function applyMediaHistory(document: JSONContent, patches: DocumentMediaPatch['patches'], from: number, through = Infinity): JSONContent {
  return patches.filter(patch => patch.revision > from && patch.revision <= through).reduce((value, patch) => applyMediaDelta(value, patch.delta), document);
}
