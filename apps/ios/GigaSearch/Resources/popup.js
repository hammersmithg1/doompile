import { providers, normalizeProvider } from './routing.mjs';

const api = globalThis.browser ?? globalThis.chrome;
const status = document.getElementById('status');
try {
  const settings = await api.runtime.sendMessage({ type: 'getSettings' });
  if (settings?.unavailable) throw new Error('settings unavailable');
  const provider = normalizeProvider(settings?.provider);
  document.getElementById('provider').textContent = providers[provider];
  status.textContent = provider === 'system'
    ? 'Safari использует свой обычный поиск.'
    : 'Выбрано в Doompile. Для работы нужен доступ ко всем сайтам.';
} catch {
  document.getElementById('provider').textContent = '—';
  status.dataset.error = 'true';
  status.textContent = 'Не удалось прочитать настройку. Откройте Doompile.';
}
