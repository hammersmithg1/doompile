import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newNote, uuid, type Note, type Storage } from '../src/model';
import { NotesRepository, type Remote } from '../src/repository';
import { checkpoint } from '../src/history';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function turn() { for (let i = 0; i < 15; i++) await Promise.resolve(); }
class ControlledStorage implements Storage {
  writes: { value: string; gate: ReturnType<typeof deferred> }[] = [];
  constructor(public value: string | null = null) {}
  async getItem() { return this.value; }
  setItem(_key: string, value: string) {
    const gate = deferred();
    this.writes.push({ value, gate });
    return gate.promise.then(() => { this.value = value; });
  }
  async finish(index: number) { assert.ok(this.writes[index], `write ${index} exists`); this.writes[index].gate.resolve(); await turn(); }
}

test('saved waits until the newest queued edit reaches disk', async () => {
  const disk = new ControlledStorage();
  const repository = new NotesRepository(disk, 'notes');
  await repository.load();
  const id = repository.create();
  await turn();
  repository.update(id, { title: 'Новый заголовок' });
  assert.equal(repository.getSnapshot().status, 'saving');
  await disk.finish(0);
  assert.equal(repository.getSnapshot().status, 'saving');
  assert.equal(disk.writes.length, 2);
  await disk.finish(1);
  assert.equal(repository.getSnapshot().status, 'saved');
  assert.equal(JSON.parse(disk.value!).notes[0].title, 'Новый заголовок');
});

test('corrupt cache is never replaced by an empty collection or a new note', async () => {
  const disk = new ControlledStorage('{broken');
  const repository = new NotesRepository(disk, 'notes');
  await repository.load();
  assert.equal(repository.getSnapshot().ready, false);
  assert.equal(repository.getSnapshot().status, 'error');
  assert.equal(repository.create(), '');
  await repository.retry();
  await turn();
  assert.equal(disk.writes.length, 0);
  assert.equal(disk.value, '{broken');
});

test('a structurally broken document also blocks writes until a successful reload', async () => {
  const note = { ...newNote(), content: { type: 'doc', content: 'broken' } };
  const disk = new ControlledStorage(JSON.stringify({ version: 2, notes: [note], pending: [] }));
  const repository = new NotesRepository(disk, 'notes');
  await repository.load();
  assert.equal(repository.getSnapshot().status, 'error');
  assert.equal(repository.create(), '');
  assert.equal(disk.writes.length, 0);
  disk.value = JSON.stringify({ version: 2, notes: [], pending: [] });
  await repository.retry();
  assert.equal(repository.getSnapshot().ready, true);
});

test('failed disk write reports an error and sends no unsaved edit to the server', async () => {
  const disk = new ControlledStorage();
  let puts = 0;
  const remote: Remote = { async list() { return []; }, async put(note) { puts++; return { note: { ...note, revision: 1 } }; } };
  const repository = new NotesRepository(disk, 'notes', remote);
  await repository.load();
  await repository.sync();
  assert.equal(disk.writes.length,0);
  repository.create();
  await turn();
  disk.writes[0].gate.reject(new Error('disk full'));
  await turn();
  assert.equal(repository.getSnapshot().status, 'error');
  assert.equal(puts, 0);
  await repository.sync();
  assert.equal(repository.getSnapshot().status, 'error');
  assert.equal(puts, 0);
});

test('every edit during an in-flight upload reaches disk before the next upload', async () => {
  const disk = new ControlledStorage();
  const firstAck = deferred<{ note: Note }>();
  const sent: { note: Note; base: number }[] = [];
  const remote: Remote = {
    async list() { return []; },
    async put(note, base) {
      sent.push({ note, base });
      if (sent.length === 1) return firstAck.promise;
      return { note: { ...note, revision: base + 1 } };
    },
  };
  const repository = new NotesRepository(disk, 'notes', remote);
  await repository.load();
  await repository.sync();
  assert.equal(disk.writes.length,0);
  const id = repository.create();
  await turn();
  await disk.finish(0);
  await turn();
  assert.equal(sent.length, 1);
  repository.update(id, { title: 'Правка во время отправки' });
  await turn();
  firstAck.resolve({ note: { ...sent[0].note, revision: 1 } });
  await turn();
  assert.equal(sent.length, 1);
  await disk.finish(1);
  assert.equal(sent.length, 1);
  await disk.finish(2);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].base, 1);
  assert.equal(sent[1].note.title, 'Правка во время отправки');
  await disk.finish(3);
  await turn();
  assert.equal(repository.getSnapshot().status, 'saved');
  assert.equal(JSON.parse(disk.value!).pending.length, 0);
  assert.equal(JSON.parse(disk.value!).notes[0].title, 'Правка во время отправки');
});

test('downloaded notes are visible only after their durable save finishes', async () => {
  const disk = new ControlledStorage();
  const note = { ...newNote(), title: 'С другого устройства', revision: 3 };
  const remote: Remote = { async list() { return [note]; }, async put() { throw new Error('unexpected'); } };
  const repository = new NotesRepository(disk, 'notes', remote);
  await repository.load();
  await turn();
  assert.equal(repository.getSnapshot().notes.length, 0);
  await disk.finish(0);
  await turn();
  assert.equal(repository.getSnapshot().notes[0].title, note.title);
  assert.equal(JSON.parse(disk.value!).notes[0].revision, 3);
});

test('an older CAS server is rebased without a duplicate and both variants remain in local history', async () => {
  const local = { ...newNote(), title: 'x'.repeat(500), revision: 1 };
  const server = { ...local, title: 'Другая версия', revision: 2 };
  let value = JSON.stringify({ version: 2, notes: [local], pending: [{ note: local, baseRevision: 1 }] });
  const disk: Storage = { async getItem() { return value; }, async setItem(_key, next) { value = next; } };
  const remote: Remote = { async list() { return [server]; }, async put(note, base) { return base === 1 ? { current: server } : { note: { ...note, revision: base + 1 } }; } };
  const repository = new NotesRepository(disk, 'notes', remote);
  await repository.load();
  await repository.sync();
  const cache = JSON.parse(value);
  assert.equal(cache.notes.length, 1);
  assert.equal(cache.pending.length, 0);
  assert.equal(cache.notes[0].id, local.id);
  assert.ok(repository.localHistory(local.id).some(version => version.note.title === local.title));
  assert.ok(repository.localHistory(local.id).some(version => version.note.title === server.title));
  assert.equal(repository.getSnapshot().status, 'saved');
});

test('restoration is a new edit under the same ID and retains the replaced version across a restart', async () => {
  const current = { ...newNote(), title: 'Новая редакция', revision: 4 };
  const previous = checkpoint({ ...current, title: 'Старая редакция', updatedAt: '2026-01-01T00:00:00.000Z', revision: 2 }, true);
  let value = JSON.stringify({ version: 3, notes: [current], pending: [], history: [previous] });
  const disk: Storage = { async getItem() { return value; }, async setItem(_key, next) { value = next; } };
  const repo = new NotesRepository(disk, 'restore');
  await repo.load();
  repo.restoreVersion(current.id, previous);
  await repo.retry();
  const restored = repo.getSnapshot().notes[0];
  assert.equal(restored.id, current.id);
  assert.equal(restored.title, previous.note.title);
  assert.equal(restored.revision, 4);
  assert.ok(Date.parse(restored.updatedAt) > Date.parse(previous.note.updatedAt));
  assert.equal(JSON.parse(value).pending[0].baseRevision, 4);
  const reopened = new NotesRepository(disk, 'restore');
  await reopened.load();
  assert.equal(reopened.getSnapshot().notes.length, 1);
  assert.ok(reopened.localHistory(current.id).some(version => version.note.title === current.title));
  assert.ok(reopened.localHistory(current.id).some(version => version.note.title === previous.note.title));
});

test('deleting an offline edited note archives its unsent body even though the tombstone upload is compact', async () => {
  const original = { ...newNote(), title: 'До удаления', revision: 1 };
  const edited = { ...original, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ещё не отправленный текст' }] }] } };
  let value = JSON.stringify({ version: 2, notes: [edited], pending: [{ note: edited, baseRevision: 1, baseNote: original }] });
  const disk: Storage = { async getItem() { return value; }, async setItem(_key, next) { value = next; } };
  const offline = new NotesRepository(disk, 'deleted');
  await offline.load(); offline.remove(original.id); await offline.retry();
  const archived: Note[] = [];
  const remote: Remote = {
    async list() { return [original]; },
    async put(note) { return { note: { ...note, content: { type: 'doc', content: [{ type: 'paragraph' }] }, preview: '', revision: 2 } }; },
    async archive(version) { archived.push(version.note); },
  };
  const online = new NotesRepository(disk, 'deleted', remote);
  await online.load(); await online.sync();
  assert.equal(online.getSnapshot().notes.length, 0);
  assert.equal(JSON.parse(value).pending.length, 0);
  assert.ok(archived.some(note => !note.deletedAt && JSON.stringify(note.content).includes('Ещё не отправленный текст')));
});

test('a fetched server version remains available offline after deduplication and restart', async () => {
  const original = { ...newNote(), title: 'Раньше', revision: 1 };
  const current = { ...original, title: 'Сейчас', updatedAt: new Date(Date.now() + 1000).toISOString(), revision: 2 };
  const local = checkpoint(original, true), serverID = uuid();
  let value = JSON.stringify({ version: 3, notes: [current], pending: [], history: [local] });
  const disk: Storage = { async getItem() { return value; }, async setItem(_key, next) { value = next; }, async updateItem(_key, update) { value = update(value); return value; } };
  let downloads = 0;
  const remote: Remote = {
    async list() { return [current]; },
    async put() { throw new Error('unexpected'); },
    async version() { downloads++; return { ...local, id: serverID }; },
  };
  const repo = new NotesRepository(disk, 'cached-history', remote);
  await repo.load(); await repo.sync();
  assert.equal((await repo.version(current.id, serverID)).note.title, original.title);
  assert.equal((await repo.version(current.id, serverID)).id, serverID);
  assert.equal(downloads, 1);
  const reopened = new NotesRepository(disk, 'cached-history');
  await reopened.load();
  assert.equal((await reopened.version(current.id, serverID)).note.title, original.title);
  assert.equal((await reopened.history(current.id)).versions[0].id, serverID);
});


test('large imports persist in bounded batches and retry only unfinished operations', async()=>{
  let raw:string|null=null, writes=0, running=0, peak=0;
  let fail=true;
  const calls=new Map<string,number>();
  const records=Array.from({length:122},(_,i)=>{
    const note=newNote();
    note.content={type:'doc',attrs:{editorVersion:2,importKey:note.id},content:[
      {type:'paragraph',content:[{type:'text',text:'Заметка '+i}]}]};
    return note;
  });
  const repository=new NotesRepository({
    async getItem(){return raw;},
    async setItem(_,value){writes++;raw=value;},
  }, 'notes', {
    async list(){return [];},
    async put(note){
      calls.set(note.id,(calls.get(note.id)||0)+1);
      peak=Math.max(peak,++running);
      await Promise.resolve();
      running--;
      if(fail && note.id===records[6].id) throw new Error('test network failure');
      return {note:{...note,revision:1}};
    }
  });
  await repository.load();await repository.sync();
  assert.equal(repository.importNotes(records),122);
  await repository.flush();await repository.sync();
  assert.equal(repository.getSnapshot().status,'offline');
  assert.equal(JSON.parse(raw!).pending.length,115);
  fail=false;
  await repository.sync();
  assert.equal(JSON.parse(raw!).pending.length,0);
  assert.ok(writes<=6);
  assert.equal(peak,4);
  for(const entry of records) assert.equal(calls.get(entry.id),entry===records[6]?2:1);
  assert.equal(repository.getSnapshot().status,'saved');
});
