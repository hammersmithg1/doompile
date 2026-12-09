import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const source = await readFile(new URL('../shared/gateway.js', import.meta.url), 'utf8');
const routeSource = await readFile(new URL('../shared/route.js', import.meta.url), 'utf8');
test('a later fragment search supersedes the older pending gateway reply', async () => {
  const callbacks = [], queries = [], navigations = [];
  let onHash;
  const window = { addEventListener: (_name, listener) => { onHash = listener; } };
  window.top = window;
  const location = { href: 'https://doompile.space/giga_defaultsearch_demo/search#q=first', replace: url => navigations.push(url) };
  runInNewContext(source, { window, location, URL, URLSearchParams, browser: { runtime: {
    sendMessage: message => { queries.push(message.query); return new Promise(resolve => callbacks.push(resolve)); },
  } } });
  location.href = 'https://doompile.space/giga_defaultsearch_demo/search#q=second'; onHash();
  callbacks[0]({ url: 'https://giga.chat/#old' });
  callbacks[1]({ url: 'https://giga.chat/#new' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(queries, ['first', 'second']);
  assert.deepEqual(navigations, ['https://giga.chat/#new']);
});

test('switching to Alice invalidates the Giga reply and leaves its native bridge alone', async () => {
  let respond, onHash;
  const navigations = [];
  const window = { addEventListener: (_name, listener) => { onHash = listener; } };
  window.top = window;
  const location = { href: 'https://doompile.space/giga_defaultsearch_demo/search#q=first', replace: url => navigations.push(url) };
  runInNewContext(source, { window, location, URL, URLSearchParams, browser: { runtime: {
    sendMessage: () => new Promise(resolve => { respond = resolve; }),
  } } });
  location.href = 'https://doompile.space/giga_defaultsearch_demo/search#engine=alice&q=second'; onHash();
  respond({ url: 'https://giga.chat/#old' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(navigations, []);
});

test('a replaced local route never follows the old background reply while reloading', async () => {
  let respond, onHash;
  let reloads = 0;
  const navigations = [];
  const node = { hidden: true, addEventListener() {} };
  runInNewContext(routeSource, {
    window: { addEventListener: (_name, listener) => { onHash = listener; } },
    location: { hash: '#q=old', reload: () => { reloads++; }, replace: url => navigations.push(url) },
    document: { getElementById: () => node }, URLSearchParams, setTimeout, clearTimeout,
    browser: { tabs: { getCurrent: async () => ({ id: 5 }) }, runtime: {
      sendMessage: () => new Promise(resolve => { respond = resolve; }),
    } },
  });
  await new Promise(resolve => setImmediate(resolve));
  onHash();
  respond({ url: 'https://giga.chat/#old' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reloads, 1);
  assert.deepEqual(navigations, []);
});
