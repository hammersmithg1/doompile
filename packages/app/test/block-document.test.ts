import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBlockDocument, documentTitle, documentPreview, noteDocument } from '../../editor/src/content';
import { mergeNotes } from '../src/merge';
import { newNote } from '../src/model';
import { documentKey } from '../src/useEditorDocument';

test('legacy titles join the document once, without modifying archived input', () => {
  const old = { title: 'Старая заметка', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Прежний текст' }] }] } };
  const saved = JSON.stringify(old);
  const content = noteDocument(old);
  assert.equal(documentTitle(content), old.title);
  assert.equal(documentPreview(content), 'Прежний текст');
  assert.deepEqual(noteDocument({ title: old.title, content }), content);
  assert.equal(JSON.stringify(old), saved);
});

test('the initial H1 is ordinary content: removal and conversion do not resurrect a title', () => {
  assert.equal(createBlockDocument().content![0].type, 'heading');
  const content = { ...createBlockDocument(), content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Теперь просто текст' }] }] };
  assert.equal(documentTitle(content), 'Теперь просто текст');
  assert.equal(noteDocument({ title: 'Прежнее название', content }).content!.length, 1);
  assert.equal(documentTitle({ ...content, content: [{ type: 'paragraph' }] }), '');
});

test('opening an empty child note preserves its relationship and favorite', () => {
  const content = noteDocument({ title: '', content: { type: 'doc', attrs: { parentId: 'parent-note', favorite: true }, content: [{ type: 'paragraph' }] } });
  assert.equal(content.attrs?.editorVersion, 2);
  assert.equal(content.attrs?.parentId, 'parent-note');
  assert.equal(content.attrs?.favorite, true);
});

test('equivalent editor defaults do not replace the live editor on acknowledgement', () => {
  const content = { type: 'doc', attrs: { editorVersion: 2, dailyDate: '2026-11-28' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Мысль' }] }] };
  const emitted = { ...content, attrs: { ...content.attrs, parentId: null, favorite: false }, content: [{ ...content.content[0], attrs: { indent: 0, captureId: null, capturedAt: null } }] };
  assert.equal(documentKey(content), documentKey(emitted));
  assert.notEqual(documentKey(content), documentKey({ ...content, attrs: { ...content.attrs, favorite: true } }));
});

test('migration and an old client edit merge against the same block positions', () => {
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const base = { ...newNote(), title: 'Название', content: { type: 'doc', content: [paragraph('Первая'), paragraph('Вторая')] } };
  const upgraded = { ...base, content: noteDocument(base), updatedAt: '2026-11-28T01:00:00Z' };
  upgraded.content = { ...upgraded.content, content: [upgraded.content.content![0], paragraph('Правка нового редактора'), paragraph('Вторая')] };
  const legacy = { ...base, content: { type: 'doc', content: [paragraph('Первая'), paragraph('Правка старого редактора')] }, updatedAt: '2026-11-28T02:00:00Z' };
  const result = mergeNotes(base, upgraded, legacy);
  assert.deepEqual(result.content.content?.map(node => node.content?.[0].text), ['Название', 'Правка нового редактора', 'Правка старого редактора']);
  assert.equal(result.title, documentTitle(result.content));
});
