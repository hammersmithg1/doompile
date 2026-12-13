import { api, options } from "../../../../lib/server/http";
import { notes } from "../../../../lib/server/notes";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
export function GET(request: Request) {
  return api(request, user => Response.json(notes(user.id).changes(new URL(request.url).searchParams.get("after"))));
}
