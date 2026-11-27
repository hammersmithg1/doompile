import { identities } from "../../../lib/server/identity";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET() {
  try {
    identities().list(0, 1);
    return Response.json({ status: "ok", service: "doompile", version: "2.0.0", apiVersion: 2, commit: process.env.DOOMPILE_BUILD_COMMIT || "development" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ status: "unavailable", service: "doompile" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
