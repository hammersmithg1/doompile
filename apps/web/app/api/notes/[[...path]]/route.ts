import { api, options } from "../../../../lib/server/http";
export const runtime = "nodejs";
export const OPTIONS = options;
function retired(request: Request) {
  return api(request, () => Response.json({ error: "Обновите Doompile до новой версии заметочника.", code: "APP_REPLACED" }, { status: 410 }));
}
export const GET = retired;
export const PUT = retired;
export const POST = retired;
export const DELETE = retired;
