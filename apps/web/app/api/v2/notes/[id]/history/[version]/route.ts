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
    if (legacyEditor(request)) checkLegacyDocument(snapshot.note);
    return Response.json({ version: snapshot });
  });
}
export function PUT(request: Request, context: Context) {
  return api(request, async user => {
    const { id, version } = await context.params;
    if (!noteID.test(id) || !noteID.test(version)) throw new RequestError("Некорректный адрес версии.");
    const body = await readJSON(request) as { note?: unknown } | null;
    const note = { ...parseNote(body?.note, id), revision: 0 };
    return Response.json({ version: notes(user.id).archive(note, version) });
  });
}
