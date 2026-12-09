const api = globalThis.browser ?? globalThis.chrome;
const gateway = 'https://doompile.space/giga_defaultsearch_demo/search';
const routeURL = api.runtime.getURL('route.html');
const popupURL = api.runtime.getURL('popup.html');
const storageKey = 'doompile.agenticSearch.pending.v1';
const lifetime = 15 * 60 * 1000;
const limit = 128;
let state = [];
let ready;
let queue = Promise.resolve();
const serial = task => {
  const result = queue.then(task, task);
  queue = result.catch(() => {});
  return result;
};

const isGateway = value => {
  try { const url = new URL(value); return url.origin + url.pathname === gateway; }
  catch { return false; }
};
const isGiga = sender => sender.tab && (sender.frameId === 0 || sender.frameId === undefined)
  && /^https:\/\/giga\.chat(?:[/?#]|$)/.test(sender.url ?? '');
const current = entry => Number.isSafeInteger(entry.tabId) && entry.tabId >= 0
  && typeof entry.query === 'string' && entry.query.trim() && entry.query.length <= 100000
  && typeof entry.id === 'string' && ['ready', 'attempted'].includes(entry.phase)
  && Number.isFinite(entry.createdAt) && entry.createdAt <= Date.now()
  && Date.now() - entry.createdAt < lifetime;
const pendingResult = entry => ({ pending: entry ? {
  id: entry.id, query: entry.query, createdAt: entry.createdAt, phase: entry.phase,
} : null });

async function save() {
  state = state.filter(current).slice(-limit);
  // Memory-only browser session storage survives worker suspension and OAuth.
  // Search terms are never written to native preferences, local storage or a server.
  await api.storage.session.set({ [storageKey]: state });
}
function initialize() {
  if (!ready) ready = (async () => {
    const saved = await api.storage.session.get(storageKey);
    state = Array.isArray(saved[storageKey]) ? saved[storageKey].filter(current) : [];
    await save();
    const expected = [{ id: 1, priority: 1, action: { type: 'redirect', redirect: {
      regexSubstitution: `${routeURL}#q=\\1`,
    } }, condition: {
      regexFilter: '^https://doompile\\.space/giga_defaultsearch_demo/search\\?q=([^&#]+)$',
      isUrlFilterCaseSensitive: true, resourceTypes: ['main_frame'],
    } }, { id: 2, priority: 1, action: { type: 'redirect', redirect: {
      regexSubstitution: `${routeURL}#q=\\1`,
    } }, condition: {
      regexFilter: '^https://doompile\\.space/giga_defaultsearch_demo/search#q=([^&]+)$',
      isUrlFilterCaseSensitive: true, resourceTypes: ['main_frame'],
    } }];
    const existing = await api.declarativeNetRequest.getDynamicRules();
    if (JSON.stringify(existing) !== JSON.stringify(expected)) {
      await api.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map(rule => rule.id), addRules: expected });
    }
  })().catch(error => { ready = undefined; throw error; });
  return ready;
}

async function handle(message, sender) {
  const page = sender.url?.split(/[?#]/)[0];
  if (message?.type === 'getStatus' && (page === popupURL || sender.url?.startsWith('https://doompile.space/giga_defaultsearch_demo'))) {
    return { installed: true, version: api.runtime.getManifest().version, provider: 'giga' };
  }
  if (message?.type === 'routeSearch' && (page === routeURL || isGateway(sender.url))) {
    await initialize();
    const tabId = sender.tab?.id ?? message.tabId;
    if (!Number.isSafeInteger(tabId) || tabId < 0) return { error: 'invalid-tab' };
    if (!sender.tab) {
      const tab = await api.tabs.get(tabId);
      if (tab.url?.split(/[?#]/)[0] !== routeURL) return { error: 'invalid-tab' };
    }
    const query = message.query;
    if (typeof query !== 'string' || !query.trim() || query.length > 100000) return { error: 'invalid-query' };
    // Preserve the same nonce on a repeated route message whose response was lost.
    let pending = state.find(entry => entry.tabId === tabId && entry.query === query && entry.phase === 'ready' && current(entry));
    if (!pending) pending = { id: crypto.randomUUID(), tabId, query, phase: 'ready', createdAt: Date.now() };
    state = state.filter(entry => entry.tabId !== tabId);
    state.push(pending);
    await save();
    return { url: `https://giga.chat/#doompile-search=${encodeURIComponent(query)}` };
  }
  if (message?.type === 'gigaHandoff' && isGiga(sender)) {
    await initialize();
    let pending = state.find(entry => entry.tabId === sender.tab.id && current(entry));
    if (message.action === 'clear') {
      state = state.filter(entry => entry.tabId !== sender.tab.id || entry.id !== message.id);
      await save();
      return { cleared: true };
    }
    if (message.action === 'read') {
      if (Object.hasOwn(message, 'marker')) {
        if (typeof message.marker !== 'string' || !message.marker.trim() || message.marker.length > 100000) {
          state = state.filter(entry => entry.tabId !== sender.tab.id);
          await save();
          return { pending: null };
        }
        if (!pending || pending.query !== message.marker) {
          pending = { id: crypto.randomUUID(), tabId: sender.tab.id, query: message.marker,
            phase: 'ready', createdAt: Date.now() };
          state = state.filter(entry => entry.tabId !== sender.tab.id);
          state.push(pending);
          await save();
        }
      }
    } else {
      if (!pending || pending.id !== message.id) return { pending: null };
      if (message.action === 'attempt') {
        if (pending.phase !== 'ready') return { pending: null };
        pending.phase = 'attempted';
      } else if (message.action === 'retry') pending.phase = 'ready';
      else return { error: 'invalid-action' };
      await save();
    }
    return pendingResult(pending);
  }
  return { error: 'unsupported-message' };
}

// Callback response form works in Chromium and Firefox without depending on
// the browser version's support for Promise-returning onMessage listeners.
api.runtime.onMessage.addListener((message, sender, respond) => {
  serial(() => handle(message, sender)).then(respond, () => respond({ error: 'temporarily-unavailable' }));
  return true;
});
api.tabs.onRemoved.addListener(tabId => {
  void serial(async () => { await initialize(); state = state.filter(entry => entry.tabId !== tabId); await save(); }).catch(() => {});
});
void initialize().catch(() => {});
