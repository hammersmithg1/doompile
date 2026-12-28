import { api, options, RequestError } from "../../../../../lib/server/http";
import { files } from "../../../../../lib/server/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
type Context = { params: Promise<{ id: string }> };

export function GET(request: Request, context: Context) {
  return api(request, async (user) => {
    const account = new URL(request.url).searchParams.get("account");
    if (account !== null && account !== user.id)
      throw new RequestError("Аккаунт изменился.", 401);
    return files(user.id).download((await context.params).id, request);
  });
}
export const HEAD = GET;

export function PUT(request: Request, context: Context) {
  return api(request, async (user) => {
    const item = await files(user.id).upload(
      (await context.params).id,
      request,
    );
    return "uploadId" in item
      ? Response.json(item, { status: 202 })
      : Response.json({ item });
  });
}
export const POST = PUT;
