// GigaChat currently accepts fixed campaign prompts, not arbitrary URL queries.
// Safari redirects before the search provider loads; only this destination script
// bridges the marked URL into GigaChat's own React form. No API credentials.
(() => {
  'use strict';
  if (location.origin !== 'https://giga.chat' || window.top !== window) return;
  const singleton = '__doompileGigaHandoff';
  if (globalThis[singleton]) { globalThis[singleton].resume(); return; }
  const api = globalThis.browser ?? globalThis.chrome;
  const hasBridge = typeof api?.runtime?.sendMessage === 'function';

  const marker = '#doompile-search=';
  const storageKey = 'doompile.gigaSearch.pending.v1';
  const holdKey = 'doompile.gigaSearch.hold.v1';
  const lifetime = 15 * 60 * 1000;
  const waitLimit = 20000;
  const retryMessage = 'Не удалось подтвердить передачу запроса. Нажмите «Повторить».';
  let pending = null;
  let observer = null;
  let poll = null;
  let deadline = null;
  let banner = null;
  let input = null;
  let filled = false;
  let writing = false;
  let stopped = false;
  let scheduled = false;
  let clickedHere = false;
  let queuedHere = false;
  let transferId = null;
  let recovering = 0;
  let recoveryFailures = 0;
  let claiming = null;
  let retrying = null;
  let hold = null;
  let expireHold;

  const resetAttempt = () => { clickedHere = false; queuedHere = false; };

  const visible = element => {
    if (!element?.isConnected || !element.getClientRects().length
      || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    if (element.checkVisibility && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const style = getComputedStyle(element);
    return style.visibility === 'visible' && style.opacity !== '0';
  };

  // A lost IPC reply can leave the background token ready to send. Remember
  // only its opaque ID, decision and original expiry in this tab, never text.
  function setHold(value) {
    hold = value;
    clearTimeout(expireHold);
    try {
      if (value) sessionStorage.setItem(holdKey, JSON.stringify(value));
      else sessionStorage.removeItem(holdKey);
    } catch { /* Still guard reinjection in this document. */ }
    if (value) currentHold();
  }
  function currentHold() {
    try { hold = JSON.parse(sessionStorage.getItem(holdKey) || 'null') || hold; } catch {}
    if (hold) {
      const remaining = hold.until - Date.now();
      clearTimeout(expireHold);
      const beforeRead = hold.id === null && hold.cancelled && Number.isFinite(hold.cancelledAt)
        && hold.cancelledAt <= Date.now() && hold.cancelledAt < hold.until;
      if ((!beforeRead && typeof hold.id !== 'string') || typeof hold.cancelled !== 'boolean'
        || !Number.isFinite(hold.until) || !(remaining > 0 && remaining <= lifetime)) setHold(null);
      else expireHold = setTimeout(() => {
        if (!currentHold() && pending && Date.now() - pending.createdAt >= lifetime) {
          transferId = null;
          forget(); finish();
        }
      }, remaining + 1);
    }
    return hold;
  }
  async function message(action, values) {
    try { return await api.runtime.sendMessage({ type: 'gigaHandoff', action, ...values }); }
    catch { return null; }
  }
  async function clearTransfer(id, retries = 3) {
    // The ID comes only from the extension, never from site storage. A late
    // reply for the previous token must not remove a newer hold.
    const result = await message('clear', { id });
    if (currentHold()?.id !== id) return;
    if (result?.cleared) setHold(null);
    else if (retries) setTimeout(() => {
      if (currentHold()?.id === id) void clearTransfer(id, retries - 1);
    }, 500);
  }
  const forget = () => {
    recovering++;
    if (transferId) {
      setHold({ id: transferId, until: pending.createdAt + lifetime, cancelled: true });
      void clearTransfer(transferId);
      transferId = null;
    }
    try { sessionStorage.removeItem(storageKey); } catch { /* Storage may be disabled. */ }
  };
  const store = () => {
    try { sessionStorage.setItem(storageKey, JSON.stringify(pending)); } catch { /* The current navigation still works. */ }
  };
  const detach = () => {
    observer?.disconnect();
    clearInterval(poll);
    clearTimeout(deadline);
    document.removeEventListener('input', onUserInput, true);
    document.removeEventListener('click', onNavigationClick, true);
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('pagehide', onPageHide);
  };
  const finish = () => {
    stopped = true;
    pending = null;
    resetAttempt();
    detach();
    banner?.remove();
    banner = null;
  };
  function onUserInput(event) {
    if (!writing && event.target === input) {
      // Once the user takes over, never overwrite or automatically send their draft.
      forget();
      finish();
    }
  }
  function onNavigationClick(event) {
    if (event.isTrusted && clickedHere && event.target instanceof Element
      && !banner?.contains(event.target) && event.target.closest('a[href]')) resetAttempt();
  }
  function onPopState(event) {
    if (event.isTrusted) resetAttempt();
  }
  function guardNavigation() {
    document.addEventListener('click', onNavigationClick, true);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('pagehide', onPageHide);
  }
  function accepted() {
    if (pending?.phase !== 'attempted' || !clickedHere) return false;
    const path = location.pathname;
    // /sessions/new is optimistic. GigaChat changes it to the server's opaque
    // session ID only after an ACCEPTED SSE event for this queued request.
    if (path === '/sessions/new') { queuedHere = true; return false; }
    const session = /^\/sessions\/([^/]+)\/?$/.exec(path);
    if (queuedHere && session && session[1] !== 'new') {
      forget();
      finish();
      return true;
    }
    // Root before the optimistic transition is normal async rendering. Root
    // after it, or an intervening auth/unrelated route, invalidates the attempt.
    if (queuedHere || path !== '/') resetAttempt();
    return false;
  }
  function onPageHide() {
    if (!accepted()) resetAttempt();
    detach();
  }
  async function retry(id) {
    const createdAt = pending.createdAt;
    const currentBanner = banner;
    setHold({ id, until: createdAt + lifetime, cancelled: false });
    const result = await message('retry', { id });
    if (stopped || id !== transferId || pending?.createdAt !== createdAt || banner !== currentBanner || accepted()) return false;
    if (Date.now() - createdAt >= lifetime || (!result?.error && result?.pending === null)) {
      if (currentHold()?.id === id) setHold(null);
      transferId = null;
      forget(); finish(); return false;
    }
    if (result?.error || result?.pending?.id !== id || result.pending.phase !== 'ready') return false;
    if (currentHold()?.id === id) setHold(null);
    return true;
  }
  function pause(message) {
    const watchAck = pending?.phase === 'attempted' && clickedHere && queuedHere;
    detach();
    if (!watchAck) resetAttempt();
    if (stopped || banner) return;
    if (!document.body) {
      const waiting = pending;
      document.addEventListener('DOMContentLoaded', () => {
        if (pending === waiting) pause(message);
      }, { once: true });
      return;
    }
    banner = document.createElement('aside');
    banner.setAttribute('aria-label', 'Поиск в ГигаЧат');
    banner.setAttribute('data-doompile-search-status', 'paused');
    Object.assign(banner.style, {
      position: 'fixed', top: 'max(12px, env(safe-area-inset-top))',
      left: '12px', right: '12px', maxWidth: '520px', margin: '0 auto',
      zIndex: '2147483647', padding: '14px', borderRadius: '14px',
      border: '1px solid GrayText', background: 'Canvas', color: 'CanvasText',
      colorScheme: 'light dark', boxShadow: '0 4px 20px #0003',
      font: '14px/1.45 system-ui, sans-serif',
    });
    const text = document.createElement('p');
    text.setAttribute('role', 'status');
    text.textContent = message;
    text.style.margin = '0 0 10px';
    banner.append(text);
    for (const [label, action] of [
      ['Повторить', async () => {
        if ((retrying && retrying === transferId) || stopped || !pending) return;
        if (Date.now() - pending.createdAt >= lifetime) { forget(); finish(); return; }
        // A slow server acknowledgement may have arrived after observation
        // paused. Consume that confirmed turn instead of sending it again.
        if (accepted()) return;
        if (hasBridge && !transferId) {
          banner.remove(); banner = null;
          recoveryFailures = 0;
          void recoverFromBackground(pending?.query);
          return;
        }
        if (transferId) {
          const id = transferId;
          retrying = id;
          const ready = await retry(id);
          if (retrying === id) retrying = null;
          if (!ready) { text.textContent = retryMessage; return; }
        }
        banner.remove(); banner = null;
        resetAttempt();
        pending.phase = 'ready';
        store();
        // Recovery may return from authentication into an older conversation.
        // Always start a fresh turn at the canonical home page in this tab.
        if (location.pathname !== '/') { location.assign('https://giga.chat/'); return; }
        start();
      }],
      ['Отменить', () => {
        // All reads may have failed before we received a token. In that case
        // we can suppress old transfers in this tab, but cannot clear any ID.
        if (hasBridge && !transferId && pending)
          setHold({ id: null, cancelled: true, cancelledAt: Date.now(), until: pending.createdAt + lifetime });
        forget(); finish();
      }],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      Object.assign(button.style, {
        font: 'inherit', minHeight: '44px', padding: '8px 14px',
        marginRight: '8px', borderRadius: '8px', border: '1px solid GrayText',
        background: 'Canvas', color: 'CanvasText', cursor: 'pointer',
      });
      button.addEventListener('click', action);
      banner.append(button);
    }
    document.body.append(banner);
    if (watchAck) {
      // Keep a final bounded, passive watch so a late acknowledgement can
      // dismiss recovery, and a rollback cannot leave stale route evidence.
      guardNavigation();
      poll = setInterval(() => { if (!accepted() && !clickedHere) detach(); }, 100);
      deadline = setTimeout(() => { resetAttempt(); detach(); }, waitLimit);
    }
  }
  function schedule() {
    if (scheduled || stopped) return;
    scheduled = true;
    // Let React process the input event before inspecting its submit control.
    setTimeout(() => { scheduled = false; attempt(); }, 0);
  }
  function armDeadline() {
    clearTimeout(deadline);
    deadline = setTimeout(() => pause(pending.phase === 'attempted'
      ? 'Передача запроса не подтверждена. Если ответа нет, войдите в ГигаЧат и нажмите «Повторить».'
      : 'Не удалось передать запрос. Войдите в ГигаЧат и нажмите «Повторить».'), waitLimit);
  }
  function attempt() {
    if (stopped || banner || (claiming && claiming === transferId) || accepted() || pending.phase === 'attempted' || location.pathname !== '/') return;
    const field = [...document.querySelectorAll('textarea#chat-input-textarea')].find(visible);
    if (!field || field.disabled || field.readOnly || !field.isConnected) return;
    const form = field.form;
    if (!form || !visible(form)) return;
    input = field;
    if (field.value !== '' && field.value !== pending.query) {
      pause('Поле уже содержит текст. Очистите его и нажмите «Повторить».');
      return;
    }
    if (!filled || field.value !== pending.query) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (!setter) return;
      writing = true;
      setter.call(field, pending.query);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      writing = false;
      filled = true;
      schedule();
      return;
    }
    // Production GigaChat strips test IDs; its analytics selector is stable in
    // the current public form. Restrict fallback to this textarea's own form.
    const button = [...form.querySelectorAll('button[data-da_name="InputSubmitButton"], button[type="submit"]')]
      .find(button => visible(button) && button.form === form);
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return;
    // Persist before click, but do not consume until the client accepts the turn:
    // a guest's enabled submit button may open login instead of sending it.
    // An ambiguous attempt is never retried automatically, including on reload.
    const send = () => {
      if (stopped || banner || !field.isConnected || field.value !== pending.query
        || !button.isConnected || button.disabled || location.pathname !== '/') return false;
      pending.phase = 'attempted';
      store();
      clickedHere = true;
      queuedHere = false;
      // Give acknowledgement its own bounded wait even if page bootstrap took
      // most of the initial form-readiness allowance.
      armDeadline();
      button.click();
      accepted();
      return true;
    };
    if (!transferId) { send(); return; }
    const id = transferId;
    claiming = id;
    void message('attempt', { id }).then(async result => {
      if (stopped || id !== transferId) return;
      if (result?.error || result?.pending?.id !== id || result.pending.phase !== 'attempted') {
        setHold({ id, until: pending.createdAt + lifetime, cancelled: false });
        pause(retryMessage); return;
      }
      if (!send()) {
        // The claim was persisted before touching the page. A React rerender
        // can replace the controls during that IPC, but we know no click ran.
        // Release only this token, then rediscover the current controls.
        if (!await retry(id)) {
          if (!stopped && id === transferId && !banner) pause(retryMessage);
          return;
        }
        pending.phase = 'ready';
        filled = false;
        store();
        schedule();
      }
    }).catch(() => { if (!stopped && id === transferId && !banner) pause(retryMessage); })
      .finally(() => { if (claiming === id) claiming = null; });
  }
  function start() {
    detach();
    if (Date.now() - pending.createdAt >= lifetime) { forget(); finish(); return; }
    if (accepted()) return;
    if (pending.phase === 'attempted') {
      pause('Передача запроса не подтверждена. Если ответа нет, войдите в ГигаЧат и нажмите «Повторить».');
      return;
    }
    filled = false;
    input = null;
    observer = new MutationObserver(schedule);
    observer.observe(document, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['disabled', 'readonly', 'aria-disabled', 'hidden', 'style', 'class', 'aria-hidden', 'inert'] });
    document.addEventListener('input', onUserInput, true);
    guardNavigation();
    poll = setInterval(attempt, 100);
    armDeadline();
    attempt();
  }

  function receiveMarker() {
    if (!location.hash.startsWith(marker)) return false;
    finish();
    // DNR retains the provider's form encoding. Decode exactly once, including
    // "+" spaces and escaped ampersands; preserve all query whitespace.
    const encoded = location.hash.slice(marker.length);
    try {
      const query = decodeURIComponent(encoded.replace(/\+/g, ' '));
      if (query.trim() && query.length <= 100000) pending = { query, createdAt: Date.now(), phase: 'ready' };
    } catch { /* A malformed transfer must not submit or revive older data. */ }
    // A newer redirect has its own background token; never clear it using the
    // previous document's pending state.
    transferId = null;
    forget();
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    const blocked = hasBridge ? currentHold() : null;
    // An empty marker erases the tab's handoff. After cancellation before
    // the first read we cannot identify its owner, so leave it untouched.
    if (!pending && blocked?.id === null) return true;
    if (pending && blocked?.cancelled) {
      // Reloading a marked URL must not seed a new token from the old URL.
      // A genuine new search already has a fresh handoff from the router.
      pending = null;
      void recoverFromBackground();
    } else if (pending) {
      store();
      stopped = false;
      if (hasBridge) void recoverFromBackground(pending.query);
      else start();
    } else if (hasBridge) void recoverFromBackground('');
    return true;
  }
  // A redirect to a new fragment of the already-open home page may retain
  // the document. Handle that navigation without reinjecting the extension.
  window.addEventListener('hashchange', receiveMarker);
  window.addEventListener('pageshow', event => {
    // Safari can restore this exact document from its back/forward cache.
    // Resume only its live transfer; cancelled and consumed transfers stay done.
    if (!event.persisted) return;
    if (hasBridge) void recoverFromBackground();
    else if (pending && !stopped && !banner) start();
  });
  async function recoverFromBackground(markerQuery) {
    if (!hasBridge) return;
    if (markerQuery === undefined && location.pathname !== '/' && !/^\/sessions\/[^/]+\/?$/.test(location.pathname)) return;
    const version = ++recovering;
    const result = await message('read', markerQuery !== undefined ? { marker: markerQuery } : {});
    if (version !== recovering) return;
    if (result?.error || result?.pending === undefined) {
      // A transient extension lookup must not consume the saved transfer.
      if (++recoveryFailures <= 3) setTimeout(() => {
        if (version === recovering) void recoverFromBackground(markerQuery);
      }, 500);
      else if (pending) { stopped = false; pause('Не удалось получить запрос из расширения. Нажмите «Повторить».'); }
      return;
    }
    recoveryFailures = 0;
    const saved = result?.pending;
    if (!saved) { forget(); finish(); return; }
    if (typeof saved.id !== 'string' || typeof saved.query !== 'string' || !saved.query.trim()
      || saved.query.length > 100000 || !Number.isFinite(saved.createdAt)
      || saved.createdAt > Date.now() || Date.now() - saved.createdAt >= lifetime
      || !['ready', 'attempted'].includes(saved.phase)) return;
    const blocked = currentHold();
    if (blocked?.id === null) {
      if (saved.createdAt <= blocked.cancelledAt) { transferId = null; forget(); finish(); return; }
      setHold(null);
    }
    const held = blocked?.id === saved.id && blocked.until === saved.createdAt + lifetime;
    if (held && blocked.cancelled) {
      transferId = null;
      forget();
      finish();
      void clearTransfer(saved.id);
      return;
    }
    if (transferId === saved.id && !stopped && (!banner || held)) return;
    finish();
    pending = { query: saved.query, createdAt: saved.createdAt, phase: saved.phase };
    transferId = saved.id;
    store();
    stopped = false;
    if (held) { pause(retryMessage); return; }
    start();
  }
  globalThis[singleton] = { resume: () => {
    recoveryFailures = 0;
    if (hasBridge) void recoverFromBackground();
  } };
  if (hasBridge) currentHold();
  if (!receiveMarker()) {
    if (hasBridge) { void recoverFromBackground(); return; }
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
      if (saved && typeof saved.query === 'string' && saved.query.trim()
        && saved.query.length <= 100000 && Number.isFinite(saved.createdAt)
        && ['ready', 'attempted'].includes(saved.phase)
        && saved.createdAt <= Date.now() && Date.now() - saved.createdAt < lifetime) pending = saved;
      else forget();
    } catch { forget(); }
    if (pending) start();
  }
})();
