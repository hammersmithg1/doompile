import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const script = await readFile(new URL('../Resources/route.js', import.meta.url), 'utf8');

function page(respond, { expireDeadlines = false } = {}) {
  const calls = [], navigations = [];
  const elements = Object.fromEntries(['status', 'retry'].map(id => [id, {
    hidden: true, textContent: '', addEventListener(_type, callback) { this.click = callback; },
  }]));
  const context = {
    browser: { tabs: { getCurrent: async () => ({ id: 17 }) }, runtime: {
      sendMessage: async message => { calls.push(message); return respond(calls.length); },
    } },
    document: { referrer: 'https://example.com/', getElementById: id => elements[id] },
    performance: { getEntriesByType: () => [{ type: 'navigate' }] },
    location: { hash: '#source=https://google.com/search?q=a+b%26c', replace: url => navigations.push(url) },
    setTimeout: (callback, delay) => setTimeout(callback, expireDeadlines || delay < 1000 ? 0 : delay), clearTimeout,
  };
  return { calls, navigations, elements, run: () => vm.runInNewContext(`(async () => { ${script} })()`, context) };
}

test('a transient background failure recovers on the same page with the original query and intent', async () => {
  const fixture = page(attempt => attempt === 1 ? { error: 'routing-unavailable' } : { url: 'https://giga.chat/#doompile-search=a' });
  await fixture.run();
  assert.equal(fixture.calls.length, 2);
  assert.deepEqual(fixture.calls[1], fixture.calls[0]);
  assert.equal(fixture.calls[1].source, 'https://google.com/search?q=a+b%26c');
  assert.equal(fixture.calls[1].referrer, 'https://example.com/');
  assert.deepEqual(fixture.navigations, ['https://giga.chat/#doompile-search=a']);
  assert.equal(fixture.elements.retry.hidden, true);
});

test('a closed worker channel retries and a healthy worker has no retry delay', async () => {
  const fixture = page(attempt => { if (attempt === 1) throw new Error('channel closed'); return { url: 'https://giga.chat/' }; });
  await fixture.run();
  assert.equal(fixture.calls.length, 2);
  const healthy = page(() => ({ url: 'https://giga.chat/' }));
  await healthy.run();
  assert.equal(healthy.calls.length, 1);
});

test('a missing worker response cannot leave the route page waiting forever', async () => {
  const fixture = page(attempt => attempt === 1 ? new Promise(() => {}) : { url: 'https://giga.chat/' },
    { expireDeadlines: true });
  await fixture.run();
  assert.equal(fixture.calls.length, 2);
  assert.deepEqual(fixture.navigations, ['https://giga.chat/']);
});

test('persistent failure is bounded and offers a retry without disabling the extension or looping', async () => {
  let recovered = false;
  const fixture = page(() => recovered ? { url: 'https://giga.chat/' } : { error: 'routing-unavailable' });
  await fixture.run();
  assert.equal(fixture.calls.length, 3);
  assert.deepEqual(fixture.navigations, []);
  assert.equal(fixture.elements.retry.hidden, false);
  assert.equal(fixture.elements.status.hidden, false);
  assert.doesNotMatch(fixture.elements.status.textContent, /отключите/);
  recovered = true;
  fixture.elements.retry.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fixture.navigations, ['https://giga.chat/']);
});

test('invalid input does not repeatedly send the same unusable request', async () => {
  const fixture = page(() => ({ error: 'invalid-source' }));
  await fixture.run();
  assert.equal(fixture.calls.length, 1);
  assert.deepEqual(fixture.navigations, []);
});
