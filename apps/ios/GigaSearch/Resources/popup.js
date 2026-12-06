import { providers, normalizeProvider } from './routing.mjs';

const api = globalThis.browser ?? globalThis.chrome;
const status = document.getElementById('status');
const allSites = { origins: ['<all_urls>'] };
const permissionButton = document.getElementById('all-sites');
const permissionStatus = document.getElementById('permission-status');

function showPermission(granted) {
  permissionButton.disabled = granted;
  permissionButton.textContent = granted ? 'Общий доступ разрешён' : 'Разрешить для всех сайтов';
  permissionStatus.dataset.error = 'false';
  permissionStatus.textContent = granted
    ? 'Общее разрешение выдано.'
    : 'Safari попросит подтвердить единый доступ ко всем сайтам.';
}

permissionButton.addEventListener('click', () => {
  // Safari requires request() in the original click gesture, before any await
  // or native message. This requests one global grant, not individual hosts.
  let request;
  try { request = api.permissions.request(allSites); }
  catch { request = Promise.reject(new Error('permission request unavailable')); }
  permissionButton.disabled = true;
  permissionStatus.dataset.error = 'false';
  permissionStatus.textContent = 'Подтвердите доступ ко всем сайтам в Safari.';
  Promise.resolve(request).then(granted => {
    showPermission(granted);
    if (granted) {
      // Granting access need not reload an already-open GigaChat page. Let the
      // background resume its own pending transfer without erasing a draft.
      void api.runtime.sendMessage({ type: 'permissionsGranted' }).catch(() => {});
    } else permissionStatus.textContent = 'Разрешение не выдано. Выберите доступ ко всем сайтам в запросе Safari.';
  }).catch(() => {
    permissionButton.disabled = false;
    permissionStatus.dataset.error = 'true';
    permissionStatus.textContent = 'Откройте настройки Safari → Расширения → Agentic Search → Другие сайты и разрешите доступ.';
  });
});

try { showPermission(await api.permissions.contains(allSites)); }
catch { showPermission(false); }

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
