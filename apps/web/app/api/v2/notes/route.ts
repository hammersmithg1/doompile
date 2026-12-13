import { api, options } from "../../../../lib/server/http";
import { checkLegacyDocument, legacyEditor, notes } from "../../../../lib/server/notes";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
export function GET(request: Request) {
  return api(request, user => {
    const page = notes(user.id).changes(new URL(request.url).searchParams.get("after"));
    const legacy = legacyEditor(request);
    if (legacy) page.notes.forEach((note) => checkLegacyDocument(note, legacy));
    return Response.json(page);
  });
}
