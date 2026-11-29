import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JSONContent } from '@tiptap/core';
import { applyMediaDelta, applyMediaHistory, hasMediaDelta, mediaDelta } from '../../editor/src/media-patches';

const identifier = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const startedAt = '2026-11-29T12:00:00.000Z';
const audio = (id: number): JSONContent => ({ type: 'audio', attrs: { id: identifier(id), audioId: identifier(id + 100), startedAt, durationMs: 1000 } });
const paragraph = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const before = (): JSONContent => ({ type: 'doc', attrs: { editorVersion: 2 }, content: [{
  type: 'meeting', attrs: { id: identifier(1), title: 'Встреча', audioId: identifier(101), startedAt, durationMs: 1000, status: 'ready' }, content: [paragraph('Повестка.'), audio(2)],
}] });
function attached(document: JSONContent, id: number): JSONContent {
  const next = structuredClone(document);
  const meeting = next.content![0];
  meeting.content!.push({ ...audio(id), attrs: { ...audio(id).attrs, audioId: meeting.attrs!.audioId } });
  meeting.attrs = { ...meeting.attrs, audioId: identifier(id + 100), durationMs: id * 1000 };
  return next;
}

test('queued manual edits retain the new recording and prior clip without restoring a deleted clip', () => {
  const base = before(), next = attached(base, 3);
  const patch = mediaDelta(base, next);
  assert.ok(patch && hasMediaDelta(patch));
  const queued = before();
  queued.content![0].content = [paragraph('Повестка. Последняя мысль.')];
  const merged = applyMediaDelta(queued, patch);
  assert.equal(merged.content![0].attrs?.audioId, identifier(103));
  assert.equal(merged.content![0].content![0].content![0].text, 'Повестка. Последняя мысль.');
  assert.deepEqual(merged.content![0].content!.slice(1).map(node => node.attrs?.audioId), [identifier(101)]);
  assert.equal(JSON.stringify(merged).includes(identifier(102)), false);
  assert.deepEqual(base, before(), 'The merge must not mutate its base snapshot.');
});

test('deleting the whole meeting never resurrects it during a pending attachment', () => {
  const base = before(), patch = mediaDelta(base, attached(base, 3));
  assert.ok(patch);
  const deleted = { type: 'doc', attrs: { editorVersion: 2 }, content: [paragraph('Остальной текст.')] };
  assert.deepEqual(applyMediaDelta(deleted, patch), deleted);
});

test('multiple recording revisions retain every new audio reference exactly once', () => {
  const base = before(), first = attached(base, 3), second = attached(first, 4);
  const a = mediaDelta(base, first), b = mediaDelta(first, second);
  assert.ok(a && b);
  const history = [{ revision: 1, delta: a }, { revision: 2, delta: b }];
  const typed = before(); typed.content![0].content![0] = paragraph('Новые заметки.');
  const merged = applyMediaHistory(typed, history, 0);
  assert.equal(merged.content![0].attrs?.audioId, identifier(104));
  assert.deepEqual(merged.content![0].content!.slice(1).map(node => node.attrs?.audioId), [identifier(102), identifier(101), identifier(103)]);
  assert.deepEqual(applyMediaHistory(merged, history, 0), merged, 'A repeated patch must be idempotent.');
});

test('text changes, title changes and removals are not treated as recording attachments', () => {
  const base = before();
  const changed = before(); changed.content![0].content![0] = paragraph('Другая версия.');
  assert.equal(mediaDelta(base, changed), null);
  const renamed = before(); renamed.content![0].attrs!.title = 'Другая встреча';
  assert.equal(mediaDelta(base, renamed), null);
  const removed = before(); removed.content![0].content!.pop();
  assert.equal(mediaDelta(base, removed), null);
  const detached = before(); detached.content![0].attrs!.audioId = null;
  assert.equal(mediaDelta(base, detached), null);
});

test('appended daily audio survives queued body text without restoring earlier deleted captures', () => {
  const capture = (n: number) => ({ ...audio(n), attrs: { ...audio(n).attrs, captureId: identifier(n), capturedAt: startedAt } });
  const base: JSONContent = { type: 'doc', attrs: { editorVersion: 2, dailyDate: '2026-11-29' }, content: [paragraph('День.'), capture(5)] };
  const next = { ...base, content: [...base.content!, capture(6)] };
  const patch = mediaDelta(base, next);
  assert.ok(patch);
  const live = { ...base, content: [paragraph('День. Новая мысль.')] };
  const merged = applyMediaDelta(live, patch);
  assert.equal(merged.content![0].content![0].text, 'День. Новая мысль.');
  assert.deepEqual(merged.content!.slice(1).map(node => node.attrs?.captureId), [identifier(6)]);
});
