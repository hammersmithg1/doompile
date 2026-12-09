import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { test } from 'node:test';
const source = await readFile(new URL('../shared/background.js', import.meta.url), 'utf8');
const origin = 'chrome-extension://test/';
const key = 'doompile.agenticSearch.pending.v1';
function worker({ storage = {}, failRead = 0 } = {}) {
  let listener, rules = [];
  const api = {
    runtime: { getURL: name => origin + name, getManifest: () => ({ version: '1.0.0' }),
      onMessage: { addListener: value => { listener = value; } } },
    storage: { session: {
      get: async name => { if (failRead-- > 0) throw Error('temporary'); return structuredClone({ [name]: storage[name] }); },
      set: async value => Object.assign(storage, structuredClone(value)),
    } },
    declarativeNetRequest: { getDynamicRules: async () => rules,
      updateDynamicRules: async ({ addRules }) => { rules = addRules; } },
    tabs: { onRemoved: { addListener() {} } },
  };
  runInNewContext(source, { browser: api, URL, crypto: webcrypto });
  const send = (message, sender) => new Promise(resolve => listener(message, sender, resolve));
  const route = (query, tab = 1) => send({ type: 'routeSearch', query }, { url: origin + 'route.html', tab: { id: tab } });
  const handoff = (action, tab = 1, rest = {}) => send({ type: 'gigaHandoff', action, ...rest }, {
    url: 'https://giga.chat/', tab: { id: tab }, frameId: 0,
  });
  return { send, route, handoff, storage, rules: () => rules };
}

test('native search route retains exact query and pending survives OAuth plus worker restart', async () => {
  const first = worker();
  const query = 'Москва + & 😀';
  const response = await first.route(query, 5);
  assert.equal(response.url, 'https://giga.chat/#doompile-search=' + encodeURIComponent(query));
  const second = worker({ storage: first.storage });
  assert.equal((await second.handoff('read', 5)).pending.query, query);
  assert.equal((await second.handoff('read', 6)).pending, null);
});

test('lost route reply retains the same claim token and only one automatic attempt is allowed', async () => {
  const background = worker();
  await background.route('same');
  const one = (await background.handoff('read')).pending;
  await background.route('same');
  const two = (await background.handoff('read')).pending;
  assert.equal(one.id, two.id);
  assert.equal((await background.handoff('attempt', 1, { id: one.id })).pending.phase, 'attempted');
  assert.equal((await background.handoff('attempt', 1, { id: one.id })).pending, null);
  const restarted = worker({ storage: background.storage });
  assert.equal((await restarted.handoff('read')).pending.phase, 'attempted');
});

test('a new explicit search can repeat text after a previous attempted submission', async () => {
  const background = worker();
  await background.route('same');
  const previous = (await background.handoff('read')).pending;
  await background.handoff('attempt', 1, { id: previous.id });
  await background.route('same');
  const next = (await background.handoff('read')).pending;
  assert.notEqual(next.id, previous.id);
  assert.equal(next.phase, 'ready');
  await background.handoff('clear', 1, { id: previous.id });
  assert.equal((await background.handoff('read')).pending.id, next.id);
});

test('a rejected cold storage read is retried rather than poisoning future searches', async () => {
  const background = worker({ failRead: 1 });
  assert.equal((await background.route('first')).error, 'temporarily-unavailable');
  assert.ok((await background.route('second')).url);
});

test('DNR only handles the owned gateway and transfers fragment or query before network', async () => {
  const background = worker();
  await background.route('ready');
  assert.equal(background.rules().length, 2);
  for (const [url, encoded] of [
    ['https://doompile.space/giga_defaultsearch_demo/search?q=a%2Bb', 'a%2Bb'],
    ['https://doompile.space/giga_defaultsearch_demo/search#q=a%2Bb', 'a%2Bb'],
  ]) {
    const rule = background.rules().find(rule => new RegExp(rule.condition.regexFilter).test(url));
    assert.ok(rule, url);
    assert.equal(url.replace(new RegExp(rule.condition.regexFilter), rule.action.redirect.regexSubstitution.replace('\\1', '$1')), origin + 'route.html#q=' + encoded);
    assert.deepEqual(Array.from(rule.condition.resourceTypes), ['main_frame']);
  }
  for (const url of ['https://google.com/search?q=hello', 'https://yandex.ru/search?text=hello',
    'https://doompile.space/giga_defaultsearch_demo', 'https://evil.example/giga_defaultsearch_demo/search?q=x',
    'https://doompile.space/giga_defaultsearch_demo/search#engine=alice&q=hello',
    'https://doompile.space/giga_defaultsearch_demo/search#q=hello&engine=alice',
    'https://doompile.space/giga_defaultsearch_demo/search?q=hello&engine=alice',
    'https://doompile.space/giga_defaultsearch_demo/search?q=hello#engine=alice']) {
    assert.equal(background.rules().some(rule => new RegExp(rule.condition.regexFilter).test(url)), false);
  }
});

test('untrusted pages cannot create or read a pending query and invalid markers discard old pending', async () => {
  const background = worker();
  assert.equal((await background.send({ type: 'routeSearch', query: 'stolen' }, { url: 'https://evil.example/', tab: { id: 1 } })).error, 'unsupported-message');
  await background.route('legitimate');
  assert.equal((await background.send({ type: 'gigaHandoff', action: 'read' }, { url: 'https://giga.chat.evil.example/', tab: { id: 1 } })).error, 'unsupported-message');
  assert.equal((await background.handoff('read', 1, { marker: '' })).pending, null);
  assert.deepEqual(background.storage[key], []);
});
