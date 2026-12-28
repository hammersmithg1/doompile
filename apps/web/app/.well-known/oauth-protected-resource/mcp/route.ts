import { discovery } from "../../../../lib/server/mcp-oauth";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET(request: Request) {
  return discovery(request, "resource");
}
