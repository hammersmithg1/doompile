import {
  api,
  options,
  readJSON,
  RequestError,
} from "../../../../../../lib/server/http";
import { sharingOrigin } from "../../../../../../lib/server/auth";
import {
  publicationStatus,
  setPublication,
} from "../../../../../../lib/server/publications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
type Context = { params: Promise<{ kind: string; id: string }> };

function handle(request: Request, context: Context) {
  return api(request, async (user) => {
    const { kind, id } = await context.params;
    if (kind !== "note" && kind !== "file")
      throw new RequestError("Публикация не найдена.", 404);
    const origin = sharingOrigin(request);
    return Response.json(
      request.method === "POST"
        ? setPublication(
            user.id,
            kind,
            id,
            await readJSON(request, 2 * 1024 * 1024 + 4096),
            origin,
          )
        : publicationStatus(
            user.id,
            kind,
            id,
            origin,
            new URL(request.url).searchParams.get("version"),
          ),
    );
  });
}
export const GET = handle;
export const POST = handle;
