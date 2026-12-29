import { createHash, randomUUID } from "node:crypto";
import { authConfiguration, constantTimeEqual, principal, publicOrigin, sameOrigin } from "./auth";
import { hash, identities, opaque } from "./identity";
import { notes } from "./notes";
import { agents } from "./agent-access";
import { activeProfile, cancelThread, getThread, externalAccess } from "./agent-store";
import { readJSON } from "./http";
import {
  inProgress,
  noteActions,
  type AgentProfile,
  type McpConnection,
  type NoteAction,
} from "../../../../packages/app/src/agents";

const callback = "https://chatgpt.com/connector_platform_oauth_redirect";
const clientDocument = "https://chatgpt.com/oauth/client.json";
const codexDocument = "https://chatgpt.com/oauth/codex/client.json";
const claudeDocument = "https://claude.ai/oauth/claude-code-client-metadata";
const scopes = ["notes", "offline_access"];
// MCP clients prefer the challenge over the discovery document. Advertise
// renewal here too. A client may still request a short, notes-only grant.
export const mcpChallenge = (request: Request) =>
  `Bearer resource_metadata="${secureOrigin(request)}/.well-known/oauth-protected-resource/mcp", scope="${scopes.join(" ")}"`;
const headers = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};
const invalid = (error = "invalid_request", status = 400) => Response.json({ error }, { status, headers });
const secureOrigin = (request: Request) => {
  const origin = publicOrigin(request);
  if (
    (!process.env.DOOMPILE_PUBLIC_URL && process.env.NODE_ENV === "production") ||
    (!origin.startsWith("https://") && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
  )
    throw Error("Set the public origin.");
  return origin;
};
function database() {
  const db = identities().db;
  db.exec(`CREATE TABLE IF NOT EXISTS mcp_flows(
    state_hash TEXT PRIMARY KEY, payload TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_tokens(
      id TEXT PRIMARY KEY, user TEXT NOT NULL, profile TEXT NOT NULL, version INTEGER NOT NULL,
      client TEXT NOT NULL, resource TEXT NOT NULL, access_hash TEXT UNIQUE, refresh_hash TEXT UNIQUE,
      expires INTEGER NOT NULL, until INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS mcp_expiry ON mcp_flows(expires);
    CREATE INDEX IF NOT EXISTS mcp_tokens_user ON mcp_tokens(user,until);`);
  return db;
}
export function discovery(request: Request, kind: "resource" | "issuer") {
  const origin = secureOrigin(request);
  return Response.json(
    kind === "resource"
      ? {
          resource: origin + "/mcp",
          resource_name: "Doompile",
          authorization_servers: [origin],
          bearer_methods_supported: ["header"],
          scopes_supported: scopes,
        }
      : {
          issuer: origin,
          authorization_endpoint: origin + "/api/mcp/authorize",
          token_endpoint: origin + "/api/mcp/token",
          registration_endpoint: origin + "/api/mcp/register",
          revocation_endpoint: origin + "/api/mcp/revoke",
          scopes_supported: scopes,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
          authorization_response_iss_parameter_supported: true,
          client_id_metadata_document_supported: true,
        },
    { headers: { "cache-control": "public, max-age=300" } },
  );
}

// Pre-validated client metadata and exact redirect allowlist. No outbound
// request to a URL supplied by an OAuth client. Optional operators can pin a
// separate callback for a second MCP host.
function localRedirect(uri: string) {
  const found = /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9]\d{3,4})\/callback$/.exec(uri);
  return !!found && Number(found[1]) >= 1024 && Number(found[1]) <= 65535 && new URL(uri).href === uri;
}
function trustedRedirect(uri: string) {
  return (
    uri === callback ||
    localRedirect(uri) ||
    (!!uri &&
      uri === process.env.DOOMPILE_MCP_REDIRECT_URI &&
      /^(https:\/\/|http:\/\/127\.0\.0\.1:\d+\/)[^#\s]+$/.test(uri) &&
      !new URL(uri).username &&
      !new URL(uri).password)
  );
}
const clientFor = (uri: string) => "dp_" + hash("doompile-mcp:" + uri);
export async function registerClient(request: Request) {
  try {
    const data = (await readJSON(request, 16384)) as {
      redirect_uris?: unknown[];
      token_endpoint_auth_method?: string;
    };
    const uris = data.redirect_uris;
    if (!Array.isArray(uris) || uris.length !== 1 || typeof uris[0] !== "string" || !trustedRedirect(uris[0]))
      return invalid("invalid_redirect_uri");
    if (data.token_endpoint_auth_method && data.token_endpoint_auth_method !== "none")
      return invalid("invalid_client_metadata");
    return Response.json(
      {
        client_id: clientFor(uris[0]),
        redirect_uris: uris,
        token_endpoint_auth_method: "none",
        response_types: ["code"],
        grant_types: ["authorization_code", "refresh_token"],
      },
      { status: 201, headers },
    );
  } catch {
    return invalid("invalid_client_metadata");
  }
}
type Flow = {
  client: string;
  redirect: string;
  resource: string;
  challenge: string;
  state: string;
  stage: "consent" | "exchange";
  offline: boolean;
  user?: string;
  profile?: string;
  version?: number;
};
const shape = /^[\w-]{43}$/;
function flow(code: string, consume = false): Flow | undefined {
  if (!shape.test(code)) return;
  const row = database()
    .prepare(
      (consume ? "DELETE FROM mcp_flows" : "SELECT payload FROM mcp_flows") +
        " WHERE state_hash=? AND expires>?" +
        (consume ? " RETURNING payload" : ""),
    )
    .get(hash(code), Date.now());
  return row ? JSON.parse(String(row.payload)) : undefined;
}
function saveFlow(value: Flow) {
  const code = opaque();
  database()
    .prepare("INSERT INTO mcp_flows VALUES(?,?,?)")
    .run(hash(code), JSON.stringify(value), Date.now() + (value.stage === "consent" ? 600000 : 90000));
  return code;
}
function paramsOnly(q: URLSearchParams) {
  const names = [...q.keys()];
  return new Set(names).size === names.length && q.toString().length <= 8192;
}
export function authorize(request: Request) {
  try {
    const origin = secureOrigin(request);
    const q = new URL(request.url).searchParams;
    const client = q.get("client_id") ?? "",
      redirect = q.get("redirect_uri") ?? "";
    const challenge = q.get("code_challenge") ?? "",
      state = q.get("state") ?? "";
    const resource = q.get("resource") ?? "";
    if (
      !paramsOnly(q) ||
      !trustedRedirect(redirect) ||
      !(
        client === clientFor(redirect) ||
        ((client === codexDocument || client === claudeDocument) && localRedirect(redirect)) ||
        (client === clientDocument && redirect === callback)
      ) ||
      q.get("response_type") !== "code" ||
      resource !== origin + "/mcp" ||
      !state ||
      !shape.test(challenge) ||
      q.get("code_challenge_method") !== "S256"
    )
      return invalid();
    const requested = (q.get("scope") || "notes").trim().split(/\s+/);
    if (!requested.includes("notes") || requested.some((s) => !scopes.includes(s)))
      return invalid("invalid_scope");
    const db = database();
    db.prepare("DELETE FROM mcp_flows WHERE expires<=?").run(Date.now());
    db.prepare("DELETE FROM mcp_tokens WHERE until<=?").run(Date.now());
    if (Number(db.prepare("SELECT COUNT(*) n FROM mcp_flows").get()?.n) >= 1000)
      return invalid("temporarily_unavailable", 429);
    const code = saveFlow({
      client,
      redirect,
      resource,
      state,
      challenge,
      offline: requested.includes("offline_access"),
      stage: "consent",
    });
    return new Response(null, {
      status: 303,
      headers: { ...headers, Location: origin + "/api/mcp/consent?code=" + code },
    });
  } catch {
    return invalid();
  }
}
const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
const page = (html: string) =>
  new Response(
    `<!doctype html><html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Подключение к Doompile</title>
<style>body{background:#f7f5f2;color:#191a23;font:16px/1.45 system-ui,sans-serif;margin:0}
main{max-width:510px;margin:6vh auto;padding:24px;overflow-wrap:anywhere}img{border-radius:16px}h1{font-size:29px;letter-spacing:-.7px;line-height:1.2}
label{border-radius:15px;display:grid;grid-template-columns:18px minmax(0,1fr);column-gap:8px;align-items:start;padding:18px;margin:14px 0;background:white;cursor:pointer}
label:has(:checked){outline:2px solid currentColor}small{grid-column:2;margin:6px 0 0;color:#50505b}
a,button{display:inline-block;font:600 16px system-ui;border:none;border-radius:22px;background:#cff641;color:#191a23;padding:12px 18px;text-decoration:none;cursor:pointer;margin:8px 8px 8px 0;min-height:44px;box-sizing:border-box}
button+button{background:#e8e7e2}input{accent-color:#191a23}
@media(max-width:560px){main{margin:0 auto;padding:20px 16px}img{width:44px;border-radius:12px}h1{font-size:24px;margin:12px 0}label{padding:14px}p{margin:12px 0}button{padding:10px 14px}}
@media(prefers-color-scheme:dark){body{color-scheme:dark;background:#161617;color:#f6f5f4}label{background:#222224}small{color:#c4c2c8}button+button{background:#353538;color:inherit}input{accent-color:#cff641}}
</style></head>
<body><main><img src="/brand/app-192.png" width="56" alt="Doompile">${html}</main></body></html>`,
    {
      headers: {
        ...headers,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        "x-frame-options": "DENY",
      },
    },
  );
async function form(request: Request) {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded"))
    throw Error();
  const reader = request.body?.getReader();
  if (!reader) throw Error();
  const bytes: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const row = await reader.read();
      if (row.done) break;
      size += row.value.byteLength;
      if (size > 8192) {
        await reader.cancel();
        throw Error();
      }
      bytes.push(row.value);
    }
  } finally {
    reader.releaseLock();
  }
  const q = new URLSearchParams(Buffer.concat(bytes).toString());
  if (!paramsOnly(q)) throw Error();
  return q;
}
export async function consent(request: Request) {
  try {
    const origin = secureOrigin(request);
    const code = new URL(request.url).searchParams.get("code") ?? "";
    const pending = flow(code);
    if (pending?.stage !== "consent" || pending.resource !== origin + "/mcp") return invalid();
    const user = principal(request);
    const service =
      (pending.client === codexDocument
        ? "Codex · "
        : pending.client === claudeDocument
          ? "Claude Code · "
          : localRedirect(pending.redirect)
            ? "Локальный клиент · "
            : "") + esc(new URL(pending.redirect).host);
    const heading = `<h1>Подключить ${service} к Doompile</h1>`;
    if (request.method === "GET") {
      if (!user || user.kind !== "web") {
        const back = encodeURIComponent("/api/mcp/consent?code=" + code);
        return page(
          heading +
            "<p>Войди, чтобы выбрать доступ к заметкам.</p>" +
            authConfiguration()
              .providers.filter((p) => p.enabled)
              .map(
                (p) =>
                  `<a href="/api/auth/${p.id}?returnTo=${back}">Войти через ${p.id === "google" ? "Google" : "Яндекс"}</a>`,
              )
              .join(""),
        );
      }
      const store = notes(user.user.id);
      const available = agents(store.db).filter(
        (p) => p.channel !== "support" && !p.once && p.enabled && (!p.expires || p.expires > Date.now()),
      );
      if (!available.length)
        return page(
          heading +
            `<p>Открой «Настройки агента → Доступ» и сохрани доступ. Затем вернись сюда и обнови страницу.</p><a href="/doompile" target="_blank" rel="noopener">Открыть Doompile</a>`,
        );
      const rows = available.map((p) => {
        const rules = p.rules.map((r) => {
          const scope =
            r.root === "*"
              ? "Вся библиотека"
              : (store.get(r.root)?.title || "Без названия") + (r.tree ? " с дочерними" : "");
          const list = (Object.keys(noteActions) as NoteAction[])
            .filter((a) => r.actions[a] !== "deny")
            .map((a) => noteActions[a] + (r.actions[a] === "ask" ? " (с подтверждением)" : ""));
          return `<small>${esc(scope)} — ${list.join(", ") || "Исключено"}</small>`;
        });
        const daily = p.daily
          ? p.workspace
            ? (Object.keys(noteActions) as NoteAction[])
                .filter((a) => p.workspace!.daily[a] !== "deny")
                .map((a) => noteActions[a] + (p.workspace!.daily[a] === "ask" ? " (с подтверждением)" : ""))
                .join(", ") || "недоступен"
            : "разрешён в выбранных папках"
          : "недоступен";
        return `<label><input type="radio" name="profile" value="${p.id}.${p.version}" required> <b>${esc(p.name)}</b>${rules.join("") || "<small>Нет доступа к заметкам</small>"}<small>Daily ${daily} · ${p.expires ? "до " + new Date(p.expires).toLocaleDateString("ru-RU") : "до отзыва"}</small></label>`;
      });
      return page(
        heading +
          `<p>${esc(user.user.email)} · Проверь доступ к заметкам. Клиент не получит управление приложением, файлы с диска и чаты bb. ${localRedirect(pending.redirect) ? "Продолжай, только если сам начал вход на этом устройстве." : ""} Подключение действует до ${pending.offline ? "30 дней с продлением сеанса" : "30 минут"}, в пределах выданного срока. Данные, переданные в чат, могут сохраниться после отключения.</p>
        <form method="post"><input type="hidden" name="binding" value="${hash(code + user.sessionHash)}">${rows.join("")}
        <button name="choice" value="yes">Подключить</button><button name="choice" value="no" formnovalidate>Отмена</button></form>`,
      );
    }
    if (!user || user.kind !== "web" || !sameOrigin(request) || request.headers.get("origin") !== origin)
      return invalid("access_denied", 403);
    const fields = await form(request);
    if (!constantTimeEqual(fields.get("binding") ?? "", hash(code + user.sessionHash)))
      return invalid("access_denied", 403);
    const location = new URL(pending.redirect);
    location.searchParams.set("state", pending.state);
    location.searchParams.set("iss", origin);
    if (flow(code, true)?.stage !== "consent") return invalid();
    if (fields.get("choice") !== "yes") location.searchParams.set("error", "access_denied");
    else {
      const [profile, v] = (fields.get("profile") ?? "").split(".");
      const p = activeProfile(notes(user.user.id), profile, Number(v));
      externalAccess(p);
      const grant = saveFlow({
        ...pending,
        stage: "exchange",
        user: user.user.id,
        profile,
        version: p.version,
      });
      location.searchParams.set("code", grant);
    }
    return new Response(null, { status: 303, headers: { ...headers, Location: location.href } });
  } catch {
    return invalid("access_denied", 403);
  }
}
type Grant = {
  id: string;
  user: string;
  profile: string;
  version: number;
  client: string;
  resource: string;
  until: number;
};
function validate(grant: Grant) {
  if (!identities().user(grant.user)) throw Error();
  const p = activeProfile(notes(grant.user), grant.profile, grant.version);
  return externalAccess(p);
}
export async function token(request: Request) {
  try {
    const origin = secureOrigin(request);
    const q = await form(request);
    const client = q.get("client_id") ?? "",
      resource = q.get("resource") ?? "";
    if (!client || resource !== origin + "/mcp") return invalid("invalid_target");
    let grant: Grant;
    let offline = false;
    const db = database();
    if (q.get("grant_type") === "authorization_code") {
      const auth = flow(q.get("code") ?? "", true);
      const verifier = q.get("code_verifier") ?? "";
      if (
        auth?.stage !== "exchange" ||
        auth.client !== client ||
        auth.resource !== resource ||
        auth.redirect !== q.get("redirect_uri") ||
        !/^[\w.~-]{43,128}$/.test(verifier) ||
        !constantTimeEqual(auth.challenge, createHash("sha256").update(verifier).digest("base64url"))
      )
        return invalid("invalid_grant");
      offline = auth.offline;
      grant = {
        id: randomUUID(),
        client,
        resource,
        user: auth.user!,
        profile: auth.profile!,
        version: auth.version!,
        until: Date.now() + (offline ? 30 * 86400000 : 1800000),
      };
    } else if (q.get("grant_type") === "refresh_token") {
      const requested = (q.get("scope") || scopes.join(" ")).trim().split(/\s+/);
      if (!requested.includes("notes") || requested.some((s) => !scopes.includes(s)))
        return invalid("invalid_scope");
      offline = requested.includes("offline_access");
      const row = db
        .prepare(
          "DELETE FROM mcp_tokens WHERE refresh_hash=? AND client=? AND resource=? AND until>? RETURNING *",
        )
        .get(hash(q.get("refresh_token") ?? ""), client, resource, Date.now());
      if (!row) return invalid("invalid_grant");
      grant = row as unknown as Grant;
    } else return invalid("unsupported_grant_type");
    const profile = validate(grant);
    const until = Math.min(
      grant.until,
      profile.expires ?? Infinity,
      offline ? Infinity : Date.now() + 1800000,
    );
    const access = "dp_a_" + opaque(),
      refresh = "dp_r_" + opaque();
    const seconds = Math.min(1800, Math.floor((until - Date.now()) / 1000));
    if (seconds < 1) return invalid("invalid_grant");
    db.prepare("INSERT INTO mcp_tokens VALUES(?,?,?,?,?,?,?,?,?,?)").run(
      grant.id,
      grant.user,
      grant.profile,
      grant.version,
      client,
      resource,
      hash(access),
      offline ? hash(refresh) : null,
      Date.now() + seconds * 1000,
      until,
    );
    return Response.json(
      {
        token_type: "Bearer",
        access_token: access,
        expires_in: seconds,
        ...(offline ? { refresh_token: refresh, scope: scopes.join(" ") } : { scope: "notes" }),
      },
      { headers },
    );
  } catch {
    return invalid("invalid_grant");
  }
}
export async function revoke(request: Request) {
  try {
    const q = await form(request);
    const key = hash(q.get("token") ?? "");
    const row = database()
      .prepare(
        "DELETE FROM mcp_tokens WHERE resource=? AND (access_hash=? OR refresh_hash=?) RETURNING user,id",
      )
      .get(secureOrigin(request) + "/mcp", key, key);
    if (row) closeGrant(String(row.user), String(row.id));
    return new Response(null, { headers });
  } catch {
    return invalid();
  }
}
function closeGrant(user: string, id: string) {
  const store = notes(user);
  store.transaction(() => {
    if (!store.db.prepare("SELECT 1 FROM agent_threads WHERE id=?").get(id)) return;
    const thread = getThread(store, id);
    if (thread.channel === "mcp" && inProgress(thread.status))
      cancelThread(store, thread, "Подключение MCP отозвано.");
  });
}
export function revokeConnection(user: string, id: string) {
  const row = database().prepare("DELETE FROM mcp_tokens WHERE user=? AND id=?").run(user, id);
  if (row.changes) closeGrant(user, id);
}
export function connectedClients(user: string, profiles: AgentProfile[]): McpConnection[] {
  const rows = database()
    .prepare(
      "SELECT id,profile,version,until,client FROM mcp_tokens WHERE user=? AND until>? ORDER BY rowid DESC",
    )
    .all(user, Date.now());
  return rows.flatMap((row) => {
    const p = profiles.find((p) => p.id === row.profile && p.version === row.version);
    if (!p?.enabled || p.once || p.channel === "support" || (p.expires && p.expires <= Date.now())) return [];
    return [
      {
        id: String(row.id),
        profile: p.id,
        until: Number(row.until),
        client:
          row.client === codexDocument
            ? "Codex"
            : row.client === claudeDocument
              ? "Claude Code"
              : row.client === clientDocument || row.client === clientFor(callback)
                ? "ChatGPT"
                : "MCP",
      },
    ];
  });
}
export function canApproveRequest(user: string, id: number) {
  const row = notes(user)
    .db.prepare(
      `SELECT t.id,t.profile,t.version FROM agent_events e JOIN agent_threads t
    ON e.thread=t.id WHERE e.id=? AND json_extract(t.payload,'$.channel')='mcp'`,
    )
    .get(id);
  return (
    !row ||
    !!database()
      .prepare("SELECT 1 FROM mcp_tokens WHERE id=? AND user=? AND profile=? AND version=? AND until>?")
      .get(row.id, user, row.profile, row.version, Date.now())
  );
}
export function mcpPrincipal(request: Request) {
  try {
    const header = request.headers.get("authorization") ?? "";
    if (!/^Bearer dp_a_[\w-]{43}$/.test(header)) return null;
    const origin = secureOrigin(request);
    const row = database()
      .prepare("SELECT * FROM mcp_tokens WHERE access_hash=? AND expires>? AND resource=?")
      .get(hash(header.slice(7)), Date.now(), origin + "/mcp");
    if (!row) return null;
    const grant = row as unknown as Grant;
    return { user: grant.user, id: grant.id, origin, profile: validate(grant) };
  } catch {
    return null;
  }
}
