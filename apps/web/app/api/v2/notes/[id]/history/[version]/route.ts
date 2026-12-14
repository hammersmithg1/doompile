import { api, options, readJSON, RequestError } from "../../../../../../../lib/server/http";
import { checkLegacyDocument, legacyEditor, noteID, notes, parseNote } from "../../../../../../../lib/server/notes";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
type Context = { params: Promise<{ id: string; version: string }> };
export function GET(request: Request, context: Context) {
  return api(request, async user => {
    const { id, version } = await context.params;
    if (!noteID.test(id) || !noteID.test(version)) throw new RequestError("Некорректный адрес версии.");
    const snapshot = notes(user.id).version(id, version);
    checkLegacyDocument(snapshot.note, legacyEditor(request));
    return Response.json({ version: snapshot });
  });
}
export function PUT(request: Request, context: Context) {
  return api(request, async user => {
    const { id, version } = await context.params;
    if (!noteID.test(id) || !noteID.test(version)) throw new RequestError("Некорректный адрес версии.");
    const body = await readJSON(request) as { note?: unknown } | null;
    const note = { ...parseNote(body?.note, id), revision: 0 };
    const archived = notes(user.id).archive(note, version);
    // App clients bind the account and only check response.ok. Echoing the
    // document leaves a large unread stream open until the page is gone.
    if (request.headers.has("X-Doompile-User-ID")) return new Response(null, { status: 204 });
    return Response.json({ version: archived });
  });
}
