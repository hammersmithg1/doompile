import { api, options, readJSON } from "../../../../lib/server/http";
import { files } from "../../../../lib/server/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;

export function GET(request: Request) {
  return api(request, (user) =>
    Response.json({ items: files(user.id).list() }),
  );
}
export function POST(request: Request) {
  return api(request, async (user) => {
    const input = await readJSON(request, 32 * 1024);
    return Response.json({ item: files(user.id).change(input) });
  });
}
