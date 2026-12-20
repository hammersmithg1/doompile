// React Native's AbortSignal does not implement the browser timeout() helper.
export class RemoteError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = 'RemoteError'; }
}
export class SyncUnavailable extends Error {
  constructor(public status: number) { super("Синхронизация пока недоступна."); }
}

export async function responseError(response: Response): Promise<Error> {
  if (![400, 403, 413, 426].includes(response.status)) return new SyncUnavailable(response.status);
  const fallback = response.status === 413
    ? 'Заметка слишком большая для синхронизации. Сократи текст и повтори отправку.'
    : response.status === 426
      ? 'Обнови Doompile, чтобы продолжить синхронизацию.'
      : response.status === 403
        ? 'Нет доступа к синхронизации. Войди в аккаунт ещё раз.'
        : 'Сервер не принял заметку. Проверь содержимое и повтори отправку.';
  let message = fallback;
  try {
    const body = await response.json() as { error?: unknown };
    if (typeof body?.error === 'string' && body.error.length <= 300 && /[А-Яа-яЁё]/.test(body.error) && !/[<>\u0000-\u001f\u007f]/.test(body.error)) message = body.error;
  } catch { /* Proxy errors may be HTML; only bounded Russian API copy is shown. */ }
  return new RemoteError(response.status, message);
}

// A configured offline workspace never transfers media. A temporary loss of
// service in a synced workspace only suspends its durable upload queue.
export function deviceOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function disconnectedDuringUpload(error: unknown) {
  if (error instanceof TypeError) {
    if (deviceOffline()) return true;
    // RN fetch strips the native error on connection loss. An actual HTTP
    // response (even a 4xx or 5xx) takes the normal retry path instead.
    if (typeof navigator !== 'undefined' && navigator.product === 'ReactNative' &&
        error.message === 'Network request failed') return true;
  }
  // URLSession sends its underlying CFNetwork code through the RN bridge.
  const native = error as { domain?: string; code?: unknown; userInfo?: { NSUnderlyingError?: { code?: unknown } } } | null;
  return native?.domain === 'NSURLErrorDomain' &&
    [native.code, native.userInfo?.NSUnderlyingError?.code].some((code) => String(code) === '-1009');
}

export async function fetchWithTimeout(url: string, init: RequestInit = {}, milliseconds = 15000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), milliseconds);
  try { return await fetch(url, { ...init, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}
