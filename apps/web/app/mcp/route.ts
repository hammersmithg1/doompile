import { sameOrigin } from "../../lib/server/auth";
import { readJSON, RequestError } from "../../lib/server/http";
import { mcpChallenge, mcpPrincipal } from "../../lib/server/mcp-oauth";
import { notes } from "../../lib/server/notes";
import { definitions, invocation, notebookTools, notebookCatalog, notebookGuide } from "../../lib/server/agent-tools";
import { addEvent, expireWork, getThread, newThread, setStatus } from "../../lib/server/agent-store";
import { attachmentChunk, perform, readDecision } from "../../lib/server/agent-commands";
import { inProgress } from "../../../../packages/app/src/agents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = () => new Response(null, { status: 405, headers: { Allow: "POST" } });
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const protocols = ["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"];
const securitySchemes = [{ type: "oauth2", scopes: ["notes"] }];
const tools = [
  ...definitions(Object.keys(notebookTools)),
  {
    name: "decision",
    description:
      "Read the result of a pending owner approval by request number. Wait for the user to confirm in Doompile first.",
    annotations: { title: "Решение владельца", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: { request: { type: "integer", minimum: 1 } },
      required: ["request"],
      additionalProperties: false,
    },
  },
].map((tool) => ({ ...tool, securitySchemes, _meta: { securitySchemes } }));
type Rpc = {
  id?: unknown;
  jsonrpc?: string;
  method?: string;
  params?: { name?: unknown; arguments?: unknown; protocolVersion?: string };
};
const quota = new Map<string, { time: number; count: number }>();
function limited(id: string) {
  const now = Date.now();
  const last = quota.get(id);
  if (!last || now - last.time >= 60000) {
    if (quota.size > 1024) for (const [k, v] of quota) if (now - v.time >= 60000) quota.delete(k);
    quota.set(id, { time: now, count: 1 });
    return false;
  }
  return ++last.count > 90;
}
export async function POST(request: Request) {
  // Streamable HTTP in stateless JSON response mode. JSON-RPC is deliberately
  // separate from both cookie/device authentication and the Codex control API.
  if (request.headers.has("origin") && !sameOrigin(request)) return new Response(null, { status: 403, headers });
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
    return new Response(null, { status: 415, headers });
  const protocol = request.headers.get("mcp-protocol-version");
  if (protocol && !protocols.includes(protocol)) return new Response(null, { status: 400, headers });
  let id: string | number | null = null;
  const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result }, { headers });
  const error = (code: number, message: string, status = 200) =>
    Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { headers, status });
  const failure = (text: string) => reply({ isError: true, content: [{ type: "text", text }] });
  let body: Rpc;
  try {
    body = (await readJSON(request, 128 * 1024)) as Rpc;
  } catch {
    return error(-32700, "Invalid JSON", 400);
  }
  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string")
    return error(-32600, "Invalid request", 400);
  if (body.id === undefined && body.method.startsWith("notifications/"))
    return new Response(null, { status: 202, headers });
  if (typeof body.id !== "string" && typeof body.id !== "number") return error(-32600, "Missing id", 400);
  id = body.id;
  const { params } = body;
  if (body.method === "initialize")
    return reply({
      protocolVersion: protocols.includes(params?.protocolVersion ?? "") ? params!.protocolVersion : "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "doompile", title: "Doompile", version: "1.0.0" },
      instructions:
        notebookGuide + " Ask the owner to approve pending changes in Doompile, then use decision.",
    });
  if (body.method === "ping") return reply({});
  if (body.method === "tools/list") {
    const session = mcpPrincipal(request);
    if (!session) return reply({ tools }); // Public discovery before OAuth.
    const allowed = new Set([...notebookCatalog(session.profile),"decision"]);
    return reply({tools: tools.filter(t=>allowed.has(t.name))});
  }
  if (body.method !== "tools/call") return error(-32601, "Method not found");
  const auth = mcpPrincipal(request);
  if (!auth)
    return Response.json(
      { error: "invalid_token" },
      {
        status: 401,
        headers: {
          ...headers,
          "www-authenticate": mcpChallenge(request),
        },
      },
    );
  if (limited(auth.id)) return new Response(null, { status: 429, headers: { ...headers, "Retry-After": "60" } });
  if (typeof params?.name !== "string") return error(-32602, "Missing tool name");
  const store = notes(auth.user);
  try {
    const name = params.name;
    // Keep an audit trail even if the first request on a connection is
    // rejected. The separate transaction below can roll back all note writes.
    if (!store.db.prepare("SELECT 1 FROM agent_threads WHERE id=?").get(auth.id))
      newThread(
        store,
        auth.profile,
        "MCP · " + auth.profile.name + " · " + auth.id.slice(0, 6),
        { runtime: null },
        "done",
        auth.id,
      );
    const receipt = store.transaction(() => {
      expireWork(store);
      if (name === "decision") {
        const n = (params.arguments as { request?: number })?.request;
        if (!n || !Number.isSafeInteger(n)) throw new RequestError("Нужен номер запроса.");
        return readDecision(store, auth.id, n, auth.origin);
      }
      const call = invocation(name, params.arguments ?? {}, true);
      const thread = getThread(store, auth.id);
      if (inProgress(thread.status)) throw new RequestError("Предыдущий запрос ждёт решения в Doompile.");
      // Stopping a particular pending action does not revoke the OAuth
      // connection. Its token and profile were independently checked above.
      if (thread.status === "stopped") setStatus(store, thread, "done");
      const result = perform(store, thread.id, call, auth.origin);
      if (!result.pending) setStatus(store, thread, "done");
      return result;
    });
    let result = receipt.pending
      ? {
          status: "pending",
          request: receipt.id,
          instructions: "Открой агента в Doompile и подтверди действие в чате. Проверь результат командой decision.",
        }
      : receipt.data;
    if (result && typeof result === "object" && "asset" in result) {
      result = await attachmentChunk(auth.user, store, receipt, auth.origin);
      if (!mcpPrincipal(request)) return failure("Доступ отозван.");
    }
    return reply({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
  } catch (e) {
    if (store.db.prepare("SELECT 1 FROM agent_threads WHERE id=?").get(auth.id)) {
      const name = params.name;
      const label = Object.hasOwn(notebookTools, name)
        ? notebookTools[name as keyof typeof notebookTools].label
        : "Запрос MCP";
      addEvent(store, getThread(store, auth.id), {
        kind: "error",
        status: "failed",
        text: label + " · Действие не выполнено.",
      });
    }
    return failure(e instanceof RequestError ? e.message : "Не удалось выполнить команду.");
  }
}
