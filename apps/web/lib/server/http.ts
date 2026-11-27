import { corsHeaders, principal } from "./auth";
import type { Principal, User } from "./identity";

export class RequestError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export async function readJSON(request: Request, maximum = 2 * 1024 * 1024): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > maximum) throw new RequestError("Слишком большая заметка.", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError("Нужен JSON запроса.");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maximum) { await reader.cancel(); throw new RequestError("Слишком большая заметка.", 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new RequestError("Некорректный JSON запроса."); }
}

export async function api(request: Request, handler: (user: User, auth: Principal) => Response | Promise<Response>): Promise<Response> {
  let response: Response;
  try {
    const auth = principal(request);
    if (!auth) throw new RequestError("Войдите в аккаунт.", 401);
    const expected = request.headers.get("X-Doompile-User-ID");
    if (expected && expected !== auth.user.id) throw new RequestError("Аккаунт изменился. Откройте приложение заново.", 401);
    response = await handler(auth.user, auth);
  } catch (error) {
    response = Response.json({ error: error instanceof RequestError ? error.message : "Не удалось выполнить запрос." }, { status: error instanceof RequestError ? error.status : 500 });
  }
  for (const [key, value] of corsHeaders(request)) response.headers.set(key, value);
  return response;
}

export function options(request: Request): Response {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}
