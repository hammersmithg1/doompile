import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interruptedReviewFixture } from '../src/review-fixtures';
import { readCache } from '../src/cache';
import { newNote } from '../src/model';
import { checkpoint } from '../src/history';

const owner = '44aa1e41-ecde-4c0f-8aa6-cc0f3a631156';
const scope = `doompile:v2:https://preview.invalid:interrupted-fixture:${owner}`;

test('fixture cannot read a release, ordinary, foreign or malformed review dataset', async () => {
  const never = async () => { throw new Error('must not read this dataset'); };
  assert.equal(await interruptedReviewFixture(scope, never, false), null);
  for (const key of [
    `doompile:v2:https://preview.invalid:${owner}`,
    scope.replace('preview.invalid', 'example.com'),
    scope + ':extra', scope.replace(owner, 'not-a-uuid'),
  ]) assert.equal(await interruptedReviewFixture(key, never, true), null);
});

test('saved fixture requires initialized valid cache and contains no pretend recording', async () => {
  await assert.rejects(interruptedReviewFixture(scope, async () => null, true));
  await assert.rejects(interruptedReviewFixture(scope, async () => '{broken', true));
  const raw = await interruptedReviewFixture(scope, async () => JSON.stringify({ version: 2, notes: [], pending: [] }), true);
  const cache = readCache(raw);
  assert.equal(cache.notes.length, 1);
  assert.equal(cache.notes[0].id, owner);
  const block = cache.notes[0].content.content!.find(node => node.type === 'meeting')!;
  assert.equal(block.attrs!.status, 'interrupted');
  assert.equal(block.attrs!.audioId, null);
  assert.equal(block.attrs!.durationMs, 0);
  assert.equal(block.attrs!.captureId, undefined);
  assert.deepEqual(cache.pending, []);
});

test('fixture preserves notes, pending writes, history and later edits or deletion', async () => {
  const note = newNote();
  const pending = [{ note, baseRevision: 0 }];
  const history = [checkpoint(note)];
  const initial = { version: 3, notes: [note], pending, history };
  const raw = await interruptedReviewFixture(scope, async () => JSON.stringify(initial), true);
  const cache = readCache(raw);
  assert.deepEqual(cache.notes[0], note);
  assert.deepEqual(cache.pending, pending);
  assert.deepEqual(cache.history, history);
  for (const deletedAt of [null, new Date().toISOString()]) {
    cache.notes[1] = { ...cache.notes[1], title: 'Ручная правка', deletedAt };
    assert.equal(await interruptedReviewFixture(scope, async () => JSON.stringify(cache), true), null);
  }
});
