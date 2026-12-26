import {
  api,
  options,
  readJSON,
  RequestError,
} from "../../../../lib/server/http";
import { sharingOrigin } from "../../../../lib/server/auth";
import { identities } from "../../../../lib/server/identity";
import { validLogin } from "../../../../../../packages/app/src/sharing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
export function GET(request: Request) {
  return api(request, (user) =>
    Response.json({
      login: identities().publicLogin(user.id),
      origin: sharingOrigin(request),
    }),
  );
}
export function PUT(request: Request) {
  return api(request, async (user) => {
    const origin = sharingOrigin(request);
    const body = (await readJSON(request, 1024)) as {
      login?: unknown;
      previous?: unknown;
    } | null;
    const login =
      typeof body?.login === "string" ? body.login.trim().toLowerCase() : "";
    if (!validLogin(login))
      throw new RequestError(
        "Выбери другой логин. Используй от 3 до 32 латинских букв и цифр, внутри можно добавить дефис или подчёркивание.",
      );
    if (
      typeof body?.previous !== "string" ||
      !identities().renamePublicLogin(user.id, body.previous, login)
    )
      throw new RequestError(
        "Логин занят или уже изменён. Проверь его и попробуй снова.",
        409,
      );
    return Response.json({ login, origin });
  });
}
