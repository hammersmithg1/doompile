import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { Meeting, Audio, MeetingLink, createMeetingBlock, duplicateBlock, recordingTime, mediaIdentifier } from '../../editor/src/media';
import { BlockDocument } from '../../editor/src/blocks';
import { documentPreview, documentTitle } from '../../editor/src/content';
import { documentKey } from '../src/useEditorDocument';
import { dailyNoteId } from '../src/daily';

const startedAt = '2026-11-29T12:30:00.000Z';
const audioId = '00000000-0000-4000-8000-000000000004';
const schema = getSchema([StarterKit, TaskList, TaskItem, BlockDocument, Meeting, Audio, MeetingLink]);

test('media references accept the project deterministic daily UUID and reject URLs', () => {
  const daily = dailyNoteId('2026-11-29');
  assert.equal(mediaIdentifier(daily), daily);
  assert.equal(mediaIdentifier(daily.toUpperCase()), daily);
  assert.equal(mediaIdentifier(`https://example.invalid/${daily}`), null);
  assert.equal(mediaIdentifier(`${daily}?token=invalid`), null);
  assert.equal(mediaIdentifier('../media/recording'), null);
});

test('meeting notes retain rich content and immutable audio through editor round trips', () => {
  const meeting = createMeetingBlock(startedAt);
  meeting.attrs = { ...meeting.attrs, title: 'План релиза', audioId, durationMs: 64000, status: 'interrupted' };
  meeting.content = [
    { type: 'paragraph', content: [{ type: 'text', text: 'Решение', marks: [{ type: 'bold' }] }] },
    { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Проверить звук' }] }] }] },
  ];
  const input = { type: 'doc', attrs: { editorVersion: 2 }, content: [meeting] };
  const document = schema.nodeFromJSON(input);
  document.check();
  const saved = document.toJSON();
  assert.equal(documentTitle(saved), 'План релиза');
  assert.equal(documentPreview(saved), 'Решение Проверить звук');
  assert.equal(saved.content[0].attrs.audioId, audioId);
  assert.equal(saved.content[0].attrs.status, 'interrupted');
  assert.deepEqual(schema.nodeFromJSON(saved).toJSON(), saved);
  assert.equal(schema.nodes.meeting.spec.atom, undefined);
  assert.equal(schema.nodes.meeting.validContent(schema.nodes.paragraph.create().content), false);
});

test('voice and meeting links survive serialization as noneditable references', () => {
  const document = schema.nodeFromJSON({ type: 'doc', attrs: { editorVersion: 2 }, content: [
    { type: 'audio', attrs: { id: audioId, audioId, startedAt, durationMs: 1234, captureId: audioId, capturedAt: startedAt } },
    { type: 'meetingLink', attrs: { noteId: audioId, title: 'Созвон', startedAt, durationMs: 65000, captureId: audioId, capturedAt: startedAt } },
  ] });
  document.check();
  const output = document.toJSON();
  assert.equal(documentTitle(output), 'Голосовое сообщение');
  assert.equal(documentPreview(output), 'Созвон');
  assert.equal(schema.nodes.audio.spec.atom, true);
  assert.equal(schema.nodes.meetingLink.spec.atom, true);
  assert.equal(output.content[0].attrs.audioId, audioId);
  assert.equal(output.content[1].attrs.noteId, audioId);
  assert.equal(JSON.stringify(output).includes('file:'), false);
});

test('duplicating a recorded meeting creates its own block identity and retains audio', () => {
  const original = createMeetingBlock(startedAt);
  original.attrs = { ...original.attrs, audioId, durationMs: 64000 };
  const snapshot = JSON.stringify(original);
  const copy = duplicateBlock(original);
  assert.notEqual(copy.attrs?.id, original.attrs.id);
  assert.equal(copy.attrs?.audioId, original.attrs.audioId);
  assert.deepEqual(copy.content, original.content);
  assert.equal(JSON.stringify(original), snapshot);
  const voice = { type: 'audio', attrs: { id: audioId, audioId, captureId: audioId, capturedAt: startedAt, startedAt, durationMs: 64000 } };
  const voiceCopy = duplicateBlock(voice);
  assert.notEqual(voiceCopy.attrs?.id, voice.attrs.id);
  assert.notEqual(voiceCopy.attrs?.captureId, voice.attrs.captureId);
  assert.equal(voiceCopy.attrs?.audioId, audioId);
  assert.equal(voiceCopy.attrs?.capturedAt, startedAt);
});

test('media defaults in save acknowledgements preserve the active editor', () => {
  const meeting = createMeetingBlock(startedAt);
  const input = { type: 'doc', attrs: { editorVersion: 2 }, content: [meeting] };
  const normalized = schema.nodeFromJSON(input).toJSON();
  assert.equal(documentKey(input), documentKey(normalized));
  const noDefaults = { ...meeting, attrs: { id: meeting.attrs!.id, startedAt } };
  assert.equal(documentKey(input), documentKey({ ...input, content: [noDefaults] }));
  assert.notEqual(documentKey(input), documentKey({ ...input, content: [{ ...meeting, attrs: { ...meeting.attrs, audioId } }] }));
});

test('recording duration includes hours and clamps malformed values', () => {
  assert.equal(recordingTime(0), '0:00');
  assert.equal(recordingTime(64000), '1:04');
  assert.equal(recordingTime(3665000), '1:01:05');
  assert.equal(recordingTime(-1), '0:00');
  assert.equal(recordingTime(Number.NaN), '0:00');
});
