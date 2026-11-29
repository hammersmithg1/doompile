import { readCache } from './cache';
import { uuid, type Note } from './model';

const interruptedScope = /^doompile:v2:https:\/\/preview\.invalid:interrupted-fixture:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Arrange a saved-state visual fixture only in an initialized Debug review scope. */
export async function interruptedReviewFixture(key: string, load: () => Promise<string | null>, debugResetAvailable: boolean): Promise<string | null> {
  const scope = interruptedScope.exec(key);
  if (!debugResetAvailable || !scope) return null;
  const raw = await load();
  if (raw === null) throw new Error('Initialize the isolated review dataset before arranging its fixture.');
  const cache = readCache(raw);
  const id = scope[1];
  // A stable note identity makes subsequent launches idempotent and preserves
  // edits to the fixture. Nothing from a previous account is read or replaced.
  if (cache.notes.some(note => note.id === id)) return null;
  const now = new Date().toISOString();
  const title = 'Проверка прерванной встречи';
  const body = 'Доступная часть протокола.';
  const note: Note = {
    id, title, preview: body, createdAt: now, updatedAt: now, revision: 0, deletedAt: null,
    content: { type: 'doc', attrs: { editorVersion: 2 }, content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: title }] },
      { type: 'meeting', attrs: { id: uuid(), title, startedAt: now, audioId: null, durationMs: 0, status: 'interrupted' },
        content: [{ type: 'paragraph', content: [{ type: 'text', text: body }] }] },
      { type: 'paragraph' },
    ] },
  };
  return JSON.stringify({ ...cache, notes: [...cache.notes, note] });
}
