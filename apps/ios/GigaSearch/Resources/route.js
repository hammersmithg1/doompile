const api = globalThis.browser ?? globalThis.chrome;
const prefix = '#source=';
const source = location.hash.startsWith(prefix) ? location.hash.slice(prefix.length) : '';
const navigationType = performance.getEntriesByType('navigation')[0]?.type ?? 'navigate';
const status = document.getElementById('status');
const retry = document.getElementById('retry');
let running = false;

async function bounded(promise, milliseconds) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('routing-timeout')), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}

async function navigate() {
  if (running) return;
  running = true;
  status.hidden = retry.hidden = true;
  try {
    // Safari can wake the page before its background worker is ready. Retry
    // that transient failure without reloading or changing navigation intent.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const tab = await bounded(api.tabs.getCurrent(), 1000).catch(() => null);
        const result = await bounded(api.runtime.sendMessage({
          type: 'route', source, referrer: document.referrer,
          tabId: tab?.id, navigationType,
        }), 5000);
        if (result?.url) {
          location.replace(result.url);
          return;
        }
        if (result?.error === 'invalid-source' || result?.error === 'invalid-tab') break;
      } catch { /* Retry a sleeping worker or a temporarily closed channel. */ }
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
    }
    // The source is still intercepted. Never navigate back without an installed
    // bypass rule: that would loop. A retry keeps the original query intact.
    status.textContent = 'Не удалось открыть поиск. Повторите попытку.';
    status.hidden = retry.hidden = false;
  } finally { running = false; }
}

retry.addEventListener('click', () => { void navigate(); });
await navigate();
