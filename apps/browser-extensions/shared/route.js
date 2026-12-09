const api = globalThis.browser ?? globalThis.chrome;
const query = (() => {
  try { return new URLSearchParams(location.hash.slice(1)).get('q') ?? ''; }
  catch { return ''; }
})();
const status = document.getElementById('status');
const retry = document.getElementById('retry');
let running = false;
let obsolete = false;
async function bounded(promise, milliseconds) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('background-timeout')), milliseconds);
  })]); } finally { clearTimeout(timer); }
}
async function route() {
  if (running) return;
  running = true;
  status.hidden = retry.hidden = true;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (obsolete) return;
      try {
        const tab = await bounded(api.tabs.getCurrent(), 1000);
        if (obsolete) return;
        const result = await bounded(api.runtime.sendMessage({ type: 'routeSearch', query, tabId: tab?.id }), 5000);
        if (obsolete) return;
        if (result?.url) { location.replace(result.url); return; }
        if (result?.error === 'invalid-query') break;
      } catch { /* A suspended worker may need one more message. */ }
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
    }
    if (obsolete) return;
    status.textContent = 'Не удалось открыть ГигаЧат. Повторите попытку.';
    status.hidden = retry.hidden = false;
  } finally { running = false; }
}
retry.addEventListener('click', () => { void route(); });
// A new search can redirect into this same local page with a new fragment.
window.addEventListener('hashchange', () => { obsolete = true; location.reload(); });
void route();
