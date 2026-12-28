import { api, options, RequestError } from "../../../../../lib/server/http";
import { media } from "../../../../../lib/server/media";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
type Context = { params: Promise<{ id: string }> };
export function PUT(request: Request, context: Context) {
  return api(request, async (user) => {
    const { id } = await context.params;
    const asset = await media(user.id).upload(id, request);
    return "uploadId" in asset
      ? Response.json(asset, { status: 202 })
      : Response.json({ asset });
  });
}
export const POST = PUT;
export function GET(request: Request, context: Context) {
  return api(request, async (user) => {
    // HTMLAudio cannot send the account-binding header; each streamed range
    // still needs both the real authenticated session and its expected owner.
    const account = new URL(request.url).searchParams.get("account");
    if (account !== null && account !== user.id)
      throw new RequestError(
        "Аккаунт изменился. Открой приложение заново.",
        401,
      );
    return media(user.id).response((await context.params).id, request);
  });
}
export const HEAD = GET;
