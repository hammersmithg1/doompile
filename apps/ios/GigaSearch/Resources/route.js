const api = globalThis.browser ?? globalThis.chrome;
const prefix = '#source=';
const source = location.hash.startsWith(prefix) ? location.hash.slice(prefix.length) : '';
try {
  const tab = await api.tabs.getCurrent().catch(() => null);
  const result = await api.runtime.sendMessage({
    type: 'route', source, referrer: document.referrer,
    tabId: tab?.id,
    navigationType: performance.getEntriesByType('navigation')[0]?.type ?? 'navigate',
  });
  if (!result?.url) throw new Error('routing unavailable');
  location.replace(result.url);
} catch {
  // Do not navigate to the intercepted URL without its allow rule: that would
  // create a loop. A failed native lookup normally takes the safe system path.
  const status = document.getElementById('status');
  status.hidden = false;
  status.textContent = 'Не удалось открыть поиск. Вернитесь назад и отключите Agentic Search в настройках Safari.';
}
