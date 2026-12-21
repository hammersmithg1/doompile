import { providers } from './routing.mjs';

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

// A cold extension may answer late or fail to wake on the first read.
// Bound the popup's own IPC as well as the background's native lookup.
async function readOnce(read) {
  let timer;
  try {
    return await Promise.race([
      read(),
      new Promise(resolve => { timer = setTimeout(resolve, 2000); }),
    ]);
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}

const retryDelay = () => new Promise(resolve => setTimeout(resolve, 200));
let permissionRevision = 0;
let checkOnly = false;

function unknownPermission() {
  checkOnly = true;
  permissionButton.disabled = false;
  permissionButton.textContent = 'Проверить доступ';
  permissionStatus.dataset.error = 'true';
  permissionStatus.textContent = 'Не удалось проверить доступ. Попробуйте ещё раз.';
}

async function checkPermission() {
  const revision = ++permissionRevision;
  checkOnly = false;
  permissionButton.disabled = true;
  permissionStatus.dataset.error = 'false';
  permissionStatus.textContent = 'Проверяем доступ…';
  let known = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await retryDelay();
    if (permissionRevision !== revision) return;
    const granted = await readOnce(async () => {
      const match = await api.permissions.contains(allSites);
      if (permissionRevision !== revision || match !== false || !api.permissions.getAll) return match;
      // WebKit can grant all web hosts without matching the literal
      // <all_urls> pattern. Consult only explicit broad grants for this
      // label, never a site or an API permission. Execution checks stay
      // in the background and still require the appropriate origin.
      const { origins } = await api.permissions.getAll();
      if (!Array.isArray(origins)) return undefined;
      return origins.includes('<all_urls>') || origins.includes('*://*/*');
    });
    if (permissionRevision !== revision) return;
    if (typeof granted !== 'boolean') continue;
    known = true;
    showPermission(granted);
    // A grant made just before the popup opened may still be propagating.
    // A real click invalidates this second read even if it is in flight.
    if (granted) return;
  }
  if (!known) unknownPermission();
}

permissionButton.addEventListener('click', () => {
  if (checkOnly) {
    void checkPermission();
    return;
  }
  permissionRevision++;
  // Safari requires request() in the original click gesture, before any await
  // or native message. This requests one global grant, not individual hosts.
  let request;
  try { request = api.permissions.request(allSites); }
  catch { request = Promise.reject(new Error('permission request unavailable')); }
  permissionButton.disabled = true;
  permissionStatus.dataset.error = 'false';
  permissionStatus.textContent = 'Подтвердите доступ ко всем сайтам в Safari.';
  Promise.resolve(request).then(granted => {
    if (typeof granted !== 'boolean') { unknownPermission(); return; }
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

async function readSelection() {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await retryDelay();
    const settings = await readOnce(() => api.runtime.sendMessage({ type: 'getSettings' }));
    if (settings?.unavailable || typeof settings?.provider !== 'string'
      || !Object.hasOwn(providers, settings.provider)) continue;
    document.getElementById('provider').textContent = providers[settings.provider];
    status.textContent = settings.provider === 'system'
      ? 'Safari использует свой обычный поиск.'
      : 'Выбрано в Doompile.';
    return;
  }
  document.getElementById('provider').textContent = '—';
  status.dataset.error = 'true';
  status.textContent = 'Не удалось прочитать настройку. Откройте Doompile.';
}

void checkPermission();
void readSelection();
