import {
  resolvePublication,
  attachments,
} from "../../../../lib/server/publications";
import { publicPage } from "../../../../lib/server/public-page";
import { files } from "../../../../lib/server/files";
import { media } from "../../../../lib/server/media";
import { RequestError } from "../../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{ login: string; slug: string; asset?: string[] }>;
};

export async function GET(request: Request, context: Context) {
  const { login, slug, asset = [] } = await context.params;
  let response: Response;
  try {
    const entry = resolvePublication(login, slug);
    if (!asset.length) {
      response = new Response(
        request.method === "HEAD" ? null : publicPage(login, slug, entry),
        {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          },
        },
      );
    } else if (
      entry.kind === "file" &&
      asset.length === 1 &&
      asset[0] === "download"
    ) {
      response = await files(entry.owner).download(
        entry.id,
        request,
        entry.name,
      );
    } else if (
      entry.kind === "note" &&
      asset.length === 2 &&
      asset[0] === "media"
    ) {
      const attachment = attachments(entry.note.content).get(asset[1]);
      if (!attachment || !media(entry.owner).has(asset[1], attachment.type))
        throw new RequestError("", 404);
      response = await media(entry.owner).response(
        asset[1],
        request,
        attachment.name,
      );
    } else throw new RequestError("", 404);
  } catch (error) {
    const status =
      error instanceof RequestError && error.status === 404 ? 404 : 503;
    response = new Response(
      request.method === "HEAD"
        ? null
        : status === 404
          ? "Ссылка недоступна."
          : "Не удалось открыть ссылку. Попробуй позже.",
      { status },
    );
  }
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return response;
}
export const HEAD = GET;
