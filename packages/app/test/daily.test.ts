import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NotesRepository } from '../src/repository';
import type { Note, Storage } from '../src/model';
import { newNote } from '../src/model';
import { mergeNotes } from '../src/merge';
import { addDays, dailyBodyDocument, dailyCaptures, dailyNoteDate, dailyNoteId, dailyTasks, emptyDailyDocument, localDateKey, noteIsFavorite, noteParentId, quickCaptureNode, validDateKey } from '../src/daily';

function memory() {
  let value: string | null = null;
  const storage: Storage = {
    async getItem() { return value; },
    async setItem(_key, next) { value = next; },
    async updateItem(_key, change) { value = change(value); return value; },
  };
  return storage;
}
const date = '2026-11-28';
const body = { type: 'doc', attrs: { editorVersion: 2 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'План дня' }] }] };

test('local dates remain stable over month, year and leap-day boundaries', () => {
  assert.equal(localDateKey(new Date(2026, 10, 28, 23, 59)), date);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2024-03-01', -1), '2024-02-29');
  assert.equal(validDateKey('2026-02-29'), false);
  assert.equal(validDateKey('2026-11-31'), false);
  assert.equal(validDateKey('2026-1-01'), false);
  assert.throws(() => dailyNoteId('yesterday'));
});

test('body, tasks and quick captures persist together in one daily note across restart', async () => {
  const storage = memory();
  const repository = new NotesRepository(storage, 'daily');
  await repository.load();
  const id = repository.ensureDaily(date);
  assert.equal(repository.ensureDaily(date), id);
  repository.updateDailyBody(date, body);
  repository.addDailyTask(date, 'Купить молоко');
  const captureId = repository.appendDailyCapture(date, 'Первая мысль\nВторая строка');
  repository.appendDailyCapture(date, '  Ещё одна  ');
  repository.toggleDailyTask(date, 0);
  await repository.retry();
  const reopened = new NotesRepository(storage, 'daily');
  await reopened.load();
  assert.equal(reopened.getSnapshot().notes.length, 1);
  const note = reopened.getSnapshot().notes[0];
  assert.equal(note.id, id);
  assert.equal(dailyNoteDate(note), date);
  assert.equal(dailyCaptures(note)[0].id, captureId);
  assert.deepEqual(dailyCaptures(note).map(capture => capture.text), ['Первая мысль\nВторая строка', 'Ещё одна']);
  assert.deepEqual(dailyTasks(note).map(task => [task.text, task.checked]), [['Купить молоко', true]]);
  assert.equal(dailyBodyDocument(note).content?.[0].content?.[0].text, 'План дня');
  reopened.updateDailyBody(date, { ...body, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Новый план' }] }] });
  assert.equal(dailyCaptures(reopened.getSnapshot().notes[0]).length, 2);
  assert.equal(dailyTasks(reopened.getSnapshot().notes[0])[0].checked, true);
});

test('blank capture does not create a daily note and each date has its own deterministic identity', async () => {
  const repo = new NotesRepository(memory(), 'daily');
  await repo.load();
  assert.equal(repo.appendDailyCapture(date, ' \n '), '');
  assert.equal(repo.getSnapshot().notes.length, 0);
  assert.equal(repo.ensureDaily(date), dailyNoteId(date));
  assert.notEqual(repo.ensureDaily(addDays(date, -1)), dailyNoteId(date));
});

test('daily task updates target nested tasks without changing the other sections', async () => {
  const repo = new NotesRepository(memory(), 'daily');
  await repo.load();
  const id = repo.ensureDaily(date);
  repo.update(id, { content: { ...emptyDailyDocument(date), content: [{ type: 'taskList', attrs: { dailyTasks: true }, content: [{ type: 'taskItem', attrs: { checked: false }, content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Родитель' }] },
    { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ребёнок' }] }] }] },
  ] }] }] } });
  const tasks = dailyTasks(repo.getSnapshot().notes[0]);
  assert.deepEqual(tasks.map(task => task.text), ['Родитель', 'Ребёнок']);
  repo.toggleDailyTask(date, tasks[1].id);
  assert.deepEqual(dailyTasks(repo.getSnapshot().notes[0]).map(task => task.checked), [false, true]);
});

test('tree metadata is durable, survives text edits, and refuses cycles or missing parents', async () => {
  const storage = memory();
  const repo = new NotesRepository(storage, 'tree');
  await repo.load();
  const parent = repo.create(), child = repo.create(parent);
  repo.updateNoteMetadata(child, { favorite: true });
  repo.update(child, { content: body });
  repo.updateNoteMetadata(parent, { parentId: child });
  repo.updateNoteMetadata(parent, { parentId: '00000000-0000-0000-0000-000000000000' });
  await repo.retry();
  const reopened = new NotesRepository(storage, 'tree');
  await reopened.load();
  const notes = reopened.getSnapshot().notes;
  assert.equal(noteParentId(notes.find(note => note.id === child)!), parent);
  assert.equal(noteIsFavorite(notes.find(note => note.id === child)!), true);
  assert.equal(noteParentId(notes.find(note => note.id === parent)!), null);
  reopened.updateNoteMetadata(child, { parentId: null, favorite: false });
  assert.equal(noteParentId(reopened.getSnapshot().notes.find(note => note.id === child)!), null);
  assert.equal(noteIsFavorite(reopened.getSnapshot().notes.find(note => note.id === child)!), false);
});

function daily(content = emptyDailyDocument(date), time = '2026-11-28T12:00:00.000Z'): Note {
  return { ...newNote(), id: dailyNoteId(date), content, createdAt: '2026-11-28T00:00:00.000Z', updatedAt: time };
}
const captureA = quickCaptureNode('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'С телефона', '2026-11-28T12:00:00.000Z');
const captureB = quickCaptureNode('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'С компьютера', '2026-11-28T12:00:01.000Z');

test('simultaneous first daily captures survive both merge orders without a server base', () => {
  const a = daily({ ...emptyDailyDocument(date), content: [{ type: 'paragraph' }, captureA] });
  const b = daily({ ...emptyDailyDocument(date), content: [{ type: 'paragraph' }, captureB] }, '2026-11-28T12:00:01.000Z');
  for (const merged of [mergeNotes(null, a, b), mergeNotes(null, b, a)]) {
    assert.deepEqual(dailyCaptures(merged).map(capture => capture.text), ['С телефона', 'С компьютера']);
  }
});

test('concurrent body edit and capture preserve both; capture deletion remains a deletion', () => {
  const base = daily();
  const a = daily({ ...body, attrs: { ...body.attrs, dailyDate: date } });
  const b = daily({ ...emptyDailyDocument(date), content: [{ type: 'paragraph' }, captureA] });
  const merged = mergeNotes(base, a, b);
  assert.equal(dailyBodyDocument(merged).content?.[0].content?.[0].text, 'План дня');
  assert.equal(dailyCaptures(merged)[0].text, 'С телефона');
  const withoutCapture = { ...merged, content: { ...merged.content, content: dailyBodyDocument(merged).content }, updatedAt: '2026-11-28T13:00:00.000Z' };
  assert.equal(dailyCaptures(mergeNotes(merged, withoutCapture, merged)).length, 0);
});


test('opening a deleted daily note starts empty while explicit undo restores its original content', async () => {
  const storage = memory();
  const repo = new NotesRepository(storage, 'daily-deletion');
  await repo.load();
  const id = repo.ensureDaily(date);
  repo.updateDailyBody(date, body);
  repo.addDailyTask(date, 'Удалённая задача');
  repo.appendDailyCapture(date, 'Удалённая мысль');
  repo.remove(id);
  repo.restore(id);
  assert.equal(dailyCaptures(repo.getSnapshot().notes[0])[0].text, 'Удалённая мысль');
  repo.remove(id);
  assert.equal(repo.ensureDaily(date), id);
  const fresh = repo.getSnapshot().notes[0];
  assert.equal(fresh.deletedAt, null);
  assert.equal(fresh.title, '');
  assert.deepEqual(dailyTasks(fresh), []);
  assert.deepEqual(dailyCaptures(fresh), []);
  assert.deepEqual(dailyBodyDocument(fresh).content, [{ type: 'paragraph' }]);
  assert.ok(repo.localHistory(id).some(version => dailyCaptures(version.note).length === 1));
  repo.appendDailyCapture(date, 'Новая мысль');
  repo.restore(id); // A previously displayed undo button is now stale.
  assert.deepEqual(dailyCaptures(repo.getSnapshot().notes[0]).map(capture => capture.text), ['Новая мысль']);
  await repo.retry();
  const reopened = new NotesRepository(storage, 'daily-deletion');
  await reopened.load();
  assert.deepEqual(dailyCaptures(reopened.getSnapshot().notes[0]).map(capture => capture.text), ['Новая мысль']);
});


test('body checklists stay editable in place and do not become the dedicated daily tasks section', async () => {
  const repo = new NotesRepository(memory(), 'body-tasks');
  await repo.load();
  const checklist = { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Чеклист внутри заметки' }] }] }] };
  repo.updateDailyBody(date, { ...body, content: [...body.content, checklist] });
  repo.addDailyTask(date, 'Отдельная задача на день');
  repo.appendDailyCapture(date, 'Быстрая мысль');
  const note = repo.getSnapshot().notes[0];
  assert.deepEqual(dailyTasks(note).map(task => task.text), ['Отдельная задача на день']);
  assert.deepEqual(dailyBodyDocument(note).content, [...body.content, checklist]);
  repo.updateDailyBody(date, { ...body, content: [checklist, ...body.content] });
  assert.deepEqual(dailyBodyDocument(repo.getSnapshot().notes[0]).content, [checklist, ...body.content]);
  assert.equal(dailyCaptures(repo.getSnapshot().notes[0]).length, 1);
});


test('two quick lists converge offline, even when both devices also edit their common last task', async () => {
  for (const existing of [false, true]) {
    const disk = memory();
    const seed = new NotesRepository(disk, 'daily');
    await seed.load();
    if (existing) seed.addDailyTask(date, 'Подготовить расчёт');
    await seed.flush();
    const original = seed.getSnapshot().notes[0] ?? null;
    const branch = async (second: boolean) => {
      const storage = memory();
      const raw = await disk.getItem('daily');
      if (raw) await storage.setItem('daily', raw);
      const repo = new NotesRepository(storage, 'daily');
      await repo.load();
      if (existing) {
        if (second) repo.updateDailyBody(date, body);
        else repo.toggleDailyTask(date, 0);
      }
      repo.addDailyTask(date, second ? 'Забрать ключи' : 'Получить ответ', { pinned: second });
      repo.addDailyTask(date, 'Позвонить');
      await repo.flush();
      return { ...repo.getSnapshot().notes[0], updatedAt: second ? '2026-11-28T15:00:00Z' : '2026-11-28T12:00:00Z' };
    };
    const a = await branch(false), b = await branch(true);
    const merged = mergeNotes(original, a, b);
    assert.deepEqual(merged, mergeNotes(original, b, a));
    assert.deepEqual(dailyTasks(merged).map(task => task.text), [
      ...(existing ? ['Подготовить расчёт'] : []), 'Получить ответ', 'Позвонить', 'Забрать ключи', 'Позвонить'
    ]);
    if (existing) {
      assert.equal(dailyTasks(merged)[0].checked, true);
      assert.equal(dailyBodyDocument(merged).content?.[0].content?.[0].text, 'План дня');
    }
    const items = merged.content.content![0].content!;
    assert.equal(items.at(-2)?.attrs?.priority, true);
    assert.equal(new Set(items.map(item => item.attrs?.taskId)).size, items.length);
    assert.deepEqual(mergeNotes(original, merged, a).content, merged.content);
  }
});

test('legacy quick lists and simultaneous conversion of the same capture preserve exactly one task per intent', async () => {
  const block = (text: string) => ({ type: 'taskItem', content: [
    { type: 'paragraph', content: [{ type: 'text', text }] }
  ] });
  const legacy = (text: string) => daily({ ...emptyDailyDocument(date), content: [
    { type: 'taskList', attrs: { dailyTasks: true }, content: [block(text)] }, { type: 'paragraph' }
  ] });
  const first = mergeNotes(null, legacy('Забрать ключи'), legacy('Заказать такси'));
  assert.equal(first.content.content?.filter(node => node.type === 'taskList').length, 1);
  assert.deepEqual(dailyTasks(first).map(task => task.text).sort(), ['Забрать ключи', 'Заказать такси']);
  const original = { ...first, content: { ...first.content, content: [...first.content.content!, captureA] } };
  const branch = async (text: string) => {
    const storage = memory();
    await storage.setItem('daily', JSON.stringify({ version: 2, notes: [original], pending: [] }));
    const repo = new NotesRepository(storage, 'daily');
    await repo.load();
    assert.ok(repo.captureToTask(date, captureA.attrs!.captureId, captureA));
    repo.addDailyTask(date, text);
    await repo.flush();
    return repo.getSnapshot().notes[0];
  };
  const a = await branch('Проверить рейс'), b = await branch('Взять паспорт');
  const result = mergeNotes(original, a, b);
  assert.deepEqual(result, mergeNotes(original, b, a));
  assert.equal(dailyCaptures(result).length, 0);
  assert.equal(dailyTasks(result).length, 5);
  assert.equal(dailyTasks(result).filter(task => task.text === 'С телефона').length, 1);
});
