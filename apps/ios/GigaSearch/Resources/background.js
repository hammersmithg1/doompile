import {
  ALLOW_TTL, INTENT_TTL, MAX_RECENT, allowRule, destinationURL, freshEntries,
  isSearchAction, normalizeProvider, redirectRules, sameNavigation, searchQuery, shouldKeepOriginal,
} from './routing.mjs';

const api = globalThis.browser ?? globalThis.chrome;
const routeURL = api.runtime.getURL('route.html');
const popupURL = api.runtime.getURL('popup.html');
const stateKey = 'agenticSearch.navigation.v1';
const firstAllowID = 100000;
let state = { intents: [], allows: [] };
let queue = Promise.resolve();
const serial = task => {
  const result = queue.then(task, task);
  queue = result.catch(() => {});
  return result;
};
const matchersPromise = fetch(api.runtime.getURL('search-rules.json')).then(response => response.json());

async function save() {
  // Session storage is memory-only. No search terms go to native storage/server.
  await api.storage.session?.set({ [stateKey]: state });
}

async function prune() {
  const now = Date.now();
  state.intents = freshEntries(state.intents, now, INTENT_TTL);
  const keep = freshEntries(state.allows, now, ALLOW_TTL);
  const removed = state.allows.filter(entry => !keep.includes(entry)).map(entry => entry.id);
  state.allows = keep;
  if (removed.length) await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: removed });
  await save();
}

const ready = (async () => {
  const saved = await api.storage.session?.get(stateKey);
  if (saved?.[stateKey]) state = saved[stateKey];
  await prune();
  const matchers = await matchersPromise;
  const current = await api.declarativeNetRequest.getDynamicRules();
  const expected = redirectRules(matchers, routeURL);
  // Safari keeps compiled dynamic rules across worker sleeps. Avoid recompiling
  // them on a cold search when their inputs have not changed.
  const installed = current.filter(rule => rule.id >= 1 && rule.id <= 14);
  const unchanged = installed.length === expected.length && expected.every(rule => {
    const savedRule = installed.find(saved => saved.id === rule.id);
    return savedRule?.condition?.regexFilter === rule.condition.regexFilter
      && savedRule?.action?.redirect?.regexSubstitution === rule.action.redirect.regexSubstitution
      && savedRule?.condition?.resourceTypes?.join() === 'main_frame';
  });
  if (!unchanged) await api.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: installed.map(rule => rule.id), addRules: expected,
  });
  // A worker can restart without storage.session on older Safari. Discard its
  // orphaned temporary bypasses so they never become permanent exceptions.
  const active = new Set(state.allows.map(entry => entry.id));
  const orphaned = (await api.declarativeNetRequest.getSessionRules())
    .filter(rule => rule.id >= firstAllowID && rule.id < firstAllowID + MAX_RECENT && !active.has(rule.id));
  if (orphaned.length) await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: orphaned.map(rule => rule.id) });
})();

async function getSettings() {
  let timeout;
  try {
    const settings = await Promise.race([
      api.runtime.sendNativeMessage('app.doompile', { action: 'getSettings' }),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('settings unavailable')), 1500); }),
    ]);
    return { provider: normalizeProvider(settings?.provider), updatedAt: settings?.updatedAt ?? 0 };
  } finally { clearTimeout(timeout); }
}

async function allowOnce(tabId, url) {
  await prune();
  const prior = state.allows.find(entry => entry.tabId === tabId && sameNavigation(entry.url, url));
  if (prior) {
    prior.at = Date.now();
    await save();
    return;
  }
  const occupied = new Set(state.allows.map(entry => entry.id));
  let id;
  for (let index = 0; index < MAX_RECENT; index++) {
    if (!occupied.has(firstAllowID + index)) { id = firstAllowID + index; break; }
  }
  const removed = [];
  if (id === undefined) {
    const oldest = state.allows.shift();
    id = oldest.id;
    removed.push(id);
  }
  await api.declarativeNetRequest.updateSessionRules({
    removeRuleIds: removed, addRules: [allowRule(id, url)],
  });
  state.allows.push({ id, tabId, url, at: Date.now() });
  await save();
  setTimeout(() => { void serial(prune).catch(() => {}); }, ALLOW_TTL + 1);
}

api.runtime.onMessage.addListener((message, sender) => {
  const extensionPage = sender.url?.split(/[?#]/)[0];
  if (message?.type === 'getSettings' && (extensionPage === popupURL || extensionPage === routeURL)) {
    return getSettings().catch(() => ({ provider: 'system', unavailable: true }));
  }
  if (message?.type === 'navigationIntent' && sender.tab && /^https?:/.test(sender.url ?? '')) {
    return serial(async () => {
      await ready;
      if (message.kind !== 'link' && message.kind !== 'form') return;
      if (message.kind === 'link' && (typeof message.url !== 'string' || message.url.length > 100000
        || searchQuery(message.url, await matchersPromise) === null)) return;
      if (message.kind === 'form' && !isSearchAction(message.action, await matchersPromise)) return;
      await prune();
      state.intents.push({ kind: message.kind, ...(message.kind === 'link' ? { url: message.url } : {}), tabId: sender.tab.id, at: Date.now() });
      state.intents = state.intents.slice(-MAX_RECENT);
      await save();
    });
  }
  if (message?.type === 'route' && extensionPage === routeURL) {
    return serial(async () => {
      await ready;
      const tabId = sender.tab?.id ?? message.tabId;
      if (!Number.isSafeInteger(tabId) || tabId < 0) return { error: 'invalid-tab' };
      if (!sender.tab) {
        const tab = await api.tabs.get(tabId);
        if (tab.url?.split(/[?#]/)[0] !== routeURL) return { error: 'invalid-tab' };
      }
      const source = message.source;
      const matchers = await matchersPromise;
      if (typeof source !== 'string' || source.length > 100000
        || !matchers.some(rule => new RegExp(rule.condition.regexFilter).test(source))) return { error: 'invalid-source' };
      const query = searchQuery(source, matchers);
      await prune();
      const intent = state.intents.find(entry => entry.kind === 'form'
        ? entry.tabId === tabId : sameNavigation(entry.url, source));
      if (intent) state.intents.splice(state.intents.indexOf(intent), 1);
      // Read on every navigation: the app can change this while Safari sleeps.
      const settings = await getSettings().catch(() => ({ provider: 'system' }));
      const keep = shouldKeepOriginal({ ...message, provider: settings.provider, query, intent });
      const target = keep ? source : destinationURL(settings.provider, query) ?? source;
      // Only a target that matches an interception rule needs a bypass.
      // Safari has no DNR tabIds condition: this exact URL exception is briefly
      // global, then removed on commit, timeout, tab close, or the next wake.
      if (matchers.some(rule => new RegExp(rule.condition.regexFilter).test(target))) {
        await allowOnce(tabId, target);
      }
      return { url: target, provider: settings.provider };
    }).catch(() => ({ error: 'routing-unavailable' }));
  }
});

api.webNavigation.onBeforeNavigate.addListener(details => {
  if (details.frameId === 0) void serial(async () => { await ready; await prune(); }).catch(() => {});
});
api.webNavigation.onCommitted.addListener(details => {
  if (details.frameId !== 0 || !/^https?:/.test(details.url)) return;
  void serial(async () => {
    await ready;
    const consumed = state.allows.filter(entry => entry.tabId === details.tabId);
    state.intents = state.intents.filter(entry => entry.tabId !== details.tabId);
    if (!consumed.length) { await save(); return; }
    state.allows = state.allows.filter(entry => entry.tabId !== details.tabId);
    await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: consumed.map(entry => entry.id) });
    await save();
  }).catch(() => {});
});
api.tabs.onRemoved.addListener(tabId => {
  void serial(async () => {
    await ready;
    const removed = state.allows.filter(entry => entry.tabId === tabId).map(entry => entry.id);
    state.allows = state.allows.filter(entry => entry.tabId !== tabId);
    state.intents = state.intents.filter(entry => entry.tabId !== tabId);
    if (removed.length) await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: removed });
    await save();
  }).catch(() => {});
});
void ready.catch(() => {});
