import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBlockDocument, documentTitle, documentPreview, noteDocument } from '../../editor/src/content';
import { mergeNotes } from '../src/merge';
import { newNote } from '../src/model';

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
