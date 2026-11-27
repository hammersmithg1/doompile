import { api, options } from "../../../../lib/server/http";
import { notes } from "../../../../lib/server/notes";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
export function GET(request: Request) {
  return api(request, user => Response.json({ notes: notes(user.id).list() }));
}
