import { api, options, RequestError } from "../../../../../../lib/server/http";
import { noteID, notes } from "../../../../../../lib/server/notes";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
export function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return api(request, async user => {
    const { id } = await context.params;
    if (!noteID.test(id)) throw new RequestError("Некорректный адрес заметки.");
    const cursor = new URL(request.url).searchParams.get("before");
    const before = cursor === null ? undefined : Number(cursor);
    if (before !== undefined && (!Number.isSafeInteger(before) || before < 1)) throw new RequestError("Некорректная страница истории.");
    return Response.json(notes(user.id).history(id, before));
  });
}
