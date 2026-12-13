import { api, options, readJSON, RequestError } from "../../../../../lib/server/http";
import { checkLegacyDocument, legacyEditor, noteID, notes, parseNote } from "../../../../../lib/server/notes";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
type Context = { params: Promise<{ id: string }> };
export function GET(request: Request, context: Context) {
  return api(request, async user => {
    const { id } = await context.params;
    if (!noteID.test(id)) throw new RequestError("Некорректный адрес заметки.");
    const note = notes(user.id).get(id);
    if (!note || note.deletedAt) throw new RequestError("Заметка не найдена.", 404);
    if (legacyEditor(request)) checkLegacyDocument(note);
    return Response.json({ note });
  });
}
export function PUT(request: Request, context: Context) {
  return api(request, async user => {
    const { id } = await context.params;
    const body = await readJSON(request) as { note?: unknown; baseRevision?: unknown; baseNote?: unknown } | null;
    if (!body || !Number.isSafeInteger(body.baseRevision) || (body.baseRevision as number) < 0) throw new RequestError("Некорректная версия заметки.");
    const note = parseNote(body.note, id);
    const baseNote = body.baseNote === undefined ? undefined : { ...parseNote(body.baseNote, id), revision: body.baseRevision as number };
    const result = notes(user.id).save(note, body.baseRevision as number, baseNote, legacyEditor(request));
    return Response.json({ note: result.note });
  });
}
