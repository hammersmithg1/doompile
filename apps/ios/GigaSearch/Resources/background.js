import {
  ALLOW_TTL, INTENT_TTL, MAX_RECENT, allowRule, destinationURL, freshEntries,
  isSearchAction, normalizeProvider, redirectRules, sameNavigation, searchQuery, shouldKeepOriginal,
} from './routing.mjs';

const api = globalThis.browser ?? globalThis.chrome;
const routeURL = api.runtime.getURL('route.html');
const popupURL = api.runtime.getURL('popup.html');
const stateKey = 'agenticSearch.navigation.v1';
const firstAllowID = 100000;
const handoffTTL = 15 * 60 * 1000;
let state = { intents: [], allows: [], handoffs: [] };
let queue = Promise.resolve();
const serial = task => {
  const result = queue.then(task, task);
  queue = result.catch(() => {});
  return result;
};
let matchersPromise;
function getMatchers() {
  if (!matchersPromise) {
    matchersPromise = fetch(api.runtime.getURL('search-rules.json'))
      .then(response => response.json()).catch(error => {
        matchersPromise = undefined;
        throw error;
      });
  }
  return matchersPromise;
}

async function save() {
  // Session storage is memory-only. No search terms go to native storage/server.
  await api.storage.session?.set({ [stateKey]: state });
}

async function prune() {
  const now = Date.now();
  state.intents = freshEntries(state.intents, now, INTENT_TTL);
  state.handoffs = (state.handoffs ?? []).filter(entry => entry.createdAt <= now
    && now - entry.createdAt < handoffTTL).slice(-MAX_RECENT);
  const keep = freshEntries(state.allows, now, ALLOW_TTL);
  const removed = state.allows.filter(entry => !keep.includes(entry)).map(entry => entry.id);
  state.allows = keep;
  if (removed.length) await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: removed });
  await save();
}

let ready;
function ensureReady() {
  // Safari can reject extension API calls while waking its background worker.
  // Share each attempt, but never cache a failed wake for the worker's lifetime.
  if (!ready) ready = initialize().catch(error => {
    ready = undefined;
    throw error;
  });
  return ready;
}

async function initialize() {
  const saved = await api.storage.session?.get(stateKey);
  if (saved?.[stateKey]) state = saved[stateKey];
  await prune();
  const matchers = await getMatchers();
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
}

async function getSettings(requireSelection = false) {
  let timeout;
  try {
    const settings = await Promise.race([
      api.runtime.sendNativeMessage('app.doompile', { action: 'getSettings' }),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('settings unavailable')), 1500); }),
    ]);
    const provider = normalizeProvider(settings?.provider);
    // The popup displays the user's selection. An absent native reply is
    // different from a deliberate choice of the normal Safari search.
    if (requireSelection && (settings?.unavailable || provider !== settings?.provider)) {
      throw new Error('settings unavailable');
    }
    return { provider, updatedAt: settings?.updatedAt ?? 0 };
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

const isGigaPage = sender => sender.tab && (sender.frameId === undefined || sender.frameId === 0)
  && /^https:\/\/giga\.chat(?:[/?#]|$)/.test(sender.url ?? '');
const createHandoff = (tabId, query) => ({ id: crypto.randomUUID(), tabId, query,
  createdAt: Date.now(), phase: 'ready' });

async function gigaHandoff(message, sender) {
  await ensureReady();
  await prune();
  let pending = state.handoffs.find(entry => entry.tabId === sender.tab.id);
  if (message.action === 'clear') {
    state.handoffs = state.handoffs.filter(entry => entry.tabId !== sender.tab.id || entry.id !== message.id);
    await save();
    return { cleared: true };
  }
  const settings = await getSettings();
  if (settings.provider !== 'giga') {
    state.handoffs = state.handoffs.filter(entry => entry.tabId !== sender.tab.id);
    await save();
    return { pending: null };
  }
  if (!await api.permissions.contains({ origins: ['https://giga.chat/*'] })) {
    return { error: 'permission-unavailable' };
  }
  if (message.action === 'read') {
    // A marked URL can also be opened directly. Only the extension's isolated
    // Giga script can seed it; ordinary pages cannot call this message handler.
    const marker = message.marker;
    if (Object.hasOwn(message, 'marker') && (typeof marker !== 'string' || !marker.trim() || marker.length > 100000)) {
      state.handoffs = state.handoffs.filter(entry => entry.tabId !== sender.tab.id);
      await save();
      return { pending: null };
    }
    if (typeof marker === 'string' && marker.trim() && marker.length <= 100000
      && (!pending || pending.query !== marker)) {
      pending = createHandoff(sender.tab.id, marker);
      state.handoffs = state.handoffs.filter(entry => entry.tabId !== sender.tab.id);
      state.handoffs.push(pending);
      await save();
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
  return { pending: pending ? { id: pending.id, query: pending.query,
    createdAt: pending.createdAt, phase: pending.phase } : null };
}

async function resumePermittedGiga() {
  await ensureReady();
  await prune();
  if (!await api.permissions.contains({ origins: ['<all_urls>'] })) return { injected: false };
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  const pending = state.handoffs.find(entry => entry.tabId === tab?.id && entry.phase === 'ready');
  if (!pending || !/^https:\/\/giga\.chat(?:[/?#]|$)/.test(tab.url ?? '')
    || (await getSettings()).provider !== 'giga') return { injected: false };
  // Inject into the existing page after consent, without a reload that could
  // erase a draft. The script's singleton and draft guard are kept.
  await api.scripting.executeScript({ target: { tabId: tab.id }, files: ['handoff.js'] });
  return { injected: true };
}

api.runtime.onMessage.addListener((message, sender) => {
  const extensionPage = sender.url?.split(/[?#]/)[0];
  if (message?.type === 'getSettings' && (extensionPage === popupURL || extensionPage === routeURL)) {
    return getSettings(extensionPage === popupURL).catch(() => ({ provider: 'system', unavailable: true }));
  }
  if (message?.type === 'gigaHandoff' && isGigaPage(sender)) {
    return serial(() => gigaHandoff(message, sender)).catch(() => ({ error: 'handoff-unavailable' }));
  }
  if (message?.type === 'permissionsGranted' && extensionPage === popupURL) {
    return serial(resumePermittedGiga).catch(() => ({ injected: false }));
  }
  if (message?.type === 'navigationIntent' && sender.tab && /^https?:/.test(sender.url ?? '')) {
    return serial(async () => {
      await ensureReady();
      if (message.kind !== 'link' && message.kind !== 'form') return;
      if (message.kind === 'link' && (typeof message.url !== 'string' || message.url.length > 100000
        || searchQuery(message.url, await getMatchers()) === null)) return;
      if (message.kind === 'form' && !isSearchAction(message.action, await getMatchers())) return;
      await prune();
      state.intents.push({ kind: message.kind, ...(message.kind === 'link' ? { url: message.url } : {}), tabId: sender.tab.id, at: Date.now() });
      state.intents = state.intents.slice(-MAX_RECENT);
      await save();
    });
  }
  if (message?.type === 'route' && extensionPage === routeURL) {
    return serial(async () => {
      await ensureReady();
      const tabId = sender.tab?.id ?? message.tabId;
      if (!Number.isSafeInteger(tabId) || tabId < 0) return { error: 'invalid-tab' };
      if (!sender.tab) {
        const tab = await api.tabs.get(tabId);
        if (tab.url?.split(/[?#]/)[0] !== routeURL) return { error: 'invalid-tab' };
      }
      const source = message.source;
      const matchers = await getMatchers();
      if (typeof source !== 'string' || source.length > 100000
        || !matchers.some(rule => new RegExp(rule.condition.regexFilter).test(source))) return { error: 'invalid-source' };
      const query = searchQuery(source, matchers);
      await prune();
      const intent = state.intents.find(entry => entry.kind === 'form'
        ? entry.tabId === tabId : sameNavigation(entry.url, source));
      // Read on every navigation: the app can change this while Safari sleeps.
      const settings = await getSettings().catch(() => ({ provider: 'system' }));
      const keep = shouldKeepOriginal({ ...message, provider: settings.provider, query, intent });
      const target = keep ? source : destinationURL(settings.provider, query) ?? source;
      state.handoffs = state.handoffs.filter(entry => entry.tabId !== tabId);
      if (!keep && settings.provider === 'giga') state.handoffs.push(createHandoff(tabId, query));
      // Persist before leaving the extension page: Giga's silent OAuth can
      // replace the fragment before a destination content script can read it.
      await save();
      // Only a target that matches an interception rule needs a bypass.
      // Safari has no DNR tabIds condition: this exact URL exception is briefly
      // global, then removed on commit, timeout, tab close, or the next wake.
      if (matchers.some(rule => new RegExp(rule.condition.regexFilter).test(target))) {
        await allowOnce(tabId, target);
      }
      // Keep the intent until HTTP commit, tab close, or expiry. Even a
      // successful route reply can be lost when Safari suspends its sender.
      return { url: target, provider: settings.provider };
    }).catch(() => ({ error: 'routing-unavailable' }));
  }
});

api.webNavigation.onBeforeNavigate.addListener(details => {
  if (details.frameId === 0) void serial(async () => { await ensureReady(); await prune(); }).catch(() => {});
});
api.webNavigation.onCommitted.addListener(details => {
  if (details.frameId !== 0 || !/^https?:/.test(details.url)) return;
  void serial(async () => {
    await ensureReady();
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
    await ensureReady();
    const removed = state.allows.filter(entry => entry.tabId === tabId).map(entry => entry.id);
    state.allows = state.allows.filter(entry => entry.tabId !== tabId);
    state.intents = state.intents.filter(entry => entry.tabId !== tabId);
    state.handoffs = state.handoffs.filter(entry => entry.tabId !== tabId);
    if (removed.length) await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: removed });
    await save();
  }).catch(() => {});
});
// Settings can grant access while the popup is closed. Resume the same ready
// transfer after that grant as well; never request consent from the background.
api.permissions?.onAdded?.addListener(() => {
  void serial(resumePermittedGiga).catch(() => {});
});
void ensureReady().catch(() => {});
