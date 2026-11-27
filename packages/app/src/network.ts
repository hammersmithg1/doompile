// React Native's AbortSignal does not implement the browser timeout() helper.
export class RemoteError extends Error {
  constructor(public status: number, message: string) { super(message); this.name = 'RemoteError'; }
}

export async function responseError(response: Response): Promise<Error> {
  if (![400, 403, 413, 426].includes(response.status)) return new Error(`sync ${response.status}`);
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

export async function fetchWithTimeout(url: string, init: RequestInit = {}, milliseconds = 15000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), milliseconds);
  try { return await fetch(url, { ...init, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}
