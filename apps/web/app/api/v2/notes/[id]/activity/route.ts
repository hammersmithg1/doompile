import { isDeepStrictEqual } from "node:util";
import { api, options, readJSON, RequestError } from "../../../../../../lib/server/http";
import { media } from "../../../../../../lib/server/media";
import { checkLegacyDocument, legacyEditor, noteID, notes, parseNote } from "../../../../../../lib/server/notes";
import { activity, validActivity, withActivity, type ActivityEntry } from "../../../../../../../../packages/app/src/activity";
import { library } from "../../../../../../../../packages/app/src/library";
import { inlineDocument, isTaskNote } from "../../../../../../../../packages/app/src/task-pages";
import { inTrash } from "../../../../../../../../packages/app/src/trash";
import { fileName, maxBatch, type Attachment } from "../../../../../../../../packages/editor/src/attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
type Context = { params: Promise<{ id: string }> };

// An external client with the owner's existing authorization can append a log
// without round-tripping the note body. The name is a display label only.
export function POST(request: Request, context: Context) {
  return api(request, async user => {
    const { id } = await context.params;
    if (!noteID.test(id)) throw new RequestError("Некорректный адрес задачи.");
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      throw new RequestError("Ожидается JSON.", 415);
    const input = await readJSON(request, 96 * 1024) as Record<string, unknown> | null;
    if (!input || typeof input !== "object" || Object.keys(input).some(k => !["id", "sourceId", "kind", "text", "name", "files"].includes(k))
      || typeof input.id !== "string" || !noteID.test(input.id) || (input.kind !== "comment" && input.kind !== "result")
      || (input.text !== undefined && typeof input.text !== "string")
      || (input.sourceId !== undefined && (typeof input.sourceId !== "string" || !noteID.test(input.sourceId) || input.sourceId === id))
      || (input.name !== undefined && typeof input.name !== "string")
      || (input.files !== undefined && (!Array.isArray(input.files) || input.files.length > maxBatch)))
      throw new RequestError("Проверь поля записи.");
    const store = notes(user.id);
    let current = store.get(id);
    let source;
    if (input.sourceId) {
      // Unopened inline cards have a stable item ID but no task page yet.
      // Only resolve that item against the explicitly named live source.
      source = store.get(input.sourceId);
      if (!source || source.deletedAt || inTrash(source))
        throw new RequestError("Задача не найдена.", 404);
      const itemId = current?.content.attrs?.taskSourceItem ?? id;
      const task = library([source]).tasks.find(row => row.path && row.taskId === itemId);
      if (!task || (current && current.content.attrs?.taskSourceId !== source.id))
        throw new RequestError("Задача не найдена.", 404);
      checkLegacyDocument(source, legacyEditor(request));
      if (!current) {
        const now = new Date().toISOString();
        current = { ...parseNote({ id, title: "", createdAt: now, updatedAt: now, deletedAt: null,
          content: inlineDocument(task, id) }, id), revision: 0 };
      }
    }
    if (!current || current.deletedAt || inTrash(current) || !isTaskNote(current))
      throw new RequestError("Задача не найдена.", 404);
    checkLegacyDocument(current, legacyEditor(request));
    const files: Attachment[] = [];
    for (const meta of input.files ?? []) {
      if (!meta || typeof meta.fileId !== "string" || typeof meta.name !== "string" ||
          !meta.name || meta.name !== fileName(meta.name) || Object.keys(meta).some(k => k !== "fileId" && k !== "name") ||
          files.some(file => file.fileId === meta.fileId))
        throw new RequestError("Проверь вложение.");
      files.push(media(user.id).attachment(meta.fileId, meta.name));
    }
    const candidate: ActivityEntry = {
      id: input.id, author: "agent", at: new Date().toISOString(),
      ...(input.name !== undefined && { name: input.name.trim() }),
      kind: input.kind === "result" ? "result" : "comment", text: input.text?.trim() ?? "",
      ...(files.length > 0 && { files }),
    };
    if (!validActivity([candidate])) throw new RequestError("Проверь содержимое записи.");
    const previous = activity(current.content).find(entry => entry.id === candidate.id);
    if (previous) {
      if (!isDeepStrictEqual(previous, { ...candidate, at: previous.at }))
        throw new RequestError("Идентификатор записи уже занят.", 409);
      return Response.json({ entry: previous, revision: current.revision });
    }
    const content = withActivity(current.content, candidate);
    if (!content) throw new RequestError("Лента задачи заполнена.", 413);
    const note = parseNote({ ...current, content, updatedAt: candidate.at }, id);
    if (Buffer.byteLength(JSON.stringify(note)) > 2 * 1024 * 1024)
      throw new RequestError("Превышен размер задачи.", 413);
    checkLegacyDocument({ ...note, revision: current.revision }, legacyEditor(request));
    const { note: saved } = store.save(note, current.revision, undefined, legacyEditor(request), {
      exact: true, source: source && { id: source.id, revision: source.revision },
    });
    return Response.json({ entry: candidate, revision: saved.revision }, { status: 201 });
  });
}
