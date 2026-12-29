// The Debug UI test uses the real API and a private CLI fixture. No user
// account, persistent data, external requests or model credentials are used.
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { testEnvironment } from "../apps/web/lib/server/test-accounts";
import { newNote } from "../packages/app/src/model";
import { notes, parseNote } from "../apps/web/lib/server/notes";
import { files } from "../apps/web/lib/server/files";
import { preset } from "../packages/app/src/agent-policy";
import { addEvent, newThread, saveProfile, setStatus } from "../apps/web/lib/server/agent-store";
import { connectAccount, refreshQuota } from "../apps/web/lib/server/agent-runtime";
import * as agent from "../apps/web/app/api/v2/agents/route";
import * as notebook from "../apps/web/app/api/v2/notes/route";
import * as document from "../apps/web/app/api/v2/notes/[id]/route";
import { testAgentSocket } from "./agent-test-socket.mjs";

async function start() {
  if (process.env.PREVIEW_SCENARIO !== "agents") throw Error();
  const env = testEnvironment(),
    origin = "http://127.0.0.1:4217";
  process.env.DOOMPILE_PUBLIC_URL = origin;
  const { user, token } = env.account("agent-preview");
  process.env.DOOMPILE_ADMIN_EMAIL = user.email;
  process.env.DOOMPILE_ADMIN_USER_ID = user.id;
  const socket = join(env.directory, "agents.sock");
  process.env.DOOMPILE_AGENT_PRIMARY_SOCKET = socket;
  process.env.DOOMPILE_AGENT_POOL_SOCKET = socket;
  const fixture = await testAgentSocket(socket);
  const store = notes(user.id);
  process.once("exit", () => {
    files(user.id).close();
    env.cleanup();
  });
  if (store.list().length || files(user.id).list().length) throw Error();
  const id = "00000000-0000-4000-8000-000000000311";
  const title = "Встреча со студией";
  store.save(
    parseNote(
      {
        ...newNote(),
        id,
        title,
        content: {
          type: "doc",
          content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] }],
        },
      },
      id,
    ),
    0,
  );
  const login = await connectAccount(
    store,
    { name: "Codex · рабочий", provider: "codex", target: "primary" },
    user,
  );
  await refreshQuota(store, user, login.id);
  const p = saveProfile(store, preset("write"));
  for (const title of ["Разобрать заметки за неделю", "Проверить задачи в проекте"]) {
    const thread = newThread(store, p, title, { runtime: login.id });
    addEvent(store, thread, { kind: "user", text: title });
    if (title.startsWith("Проверить")) {
      addEvent(store, thread, { kind: "step", text: "Сверяю список задач" });
      setStatus(store, thread, "running");
      store.db
        .prepare("UPDATE agent_threads SET lease='example',expires=? WHERE id=?")
        // Keep the sample task active across a cold XCTest startup, even
        // if the first snapshot comes seven minutes after the fixture.
        .run(Date.now() + 60 * 60 * 1000, thread.id);
    } else {
      addEvent(store, thread, { kind: "assistant", text: "Готово" });
      setStatus(store, thread, "done");
    }
  }
  // Use stable event IDs in this isolated store. Verify both native text
  // containers in a real narrow rail, including the expanded tool detail.
  const audit = newThread(
    store,
    p,
    "Что осталось исправить",
    { runtime: login.id },
    "queued",
    "00000000-0000-4000-8000-000000000319",
  );
  addEvent(store, audit, {
    kind: "user",
    text: "Актуализируй список багов тут, часть уже сделали в других чатах",
    screen: "Баги",
  });
  addEvent(store, audit, {
    kind: "plan",
    text: "План работы",
    options: ["Прочитать заметку", "Сверить список", "Отметить исправления"],
    completed: 3,
  });
  const first = addEvent(store, audit, {
    kind: "step",
    text: "Сверяю список с обсуждением мобильного редактора.",
  });
  addEvent(store, audit, { kind: "tool", tool: "inspect_view", text: "Чтение вкладки", status: "done" });
  const search = addEvent(store, audit, {
    kind: "tool",
    tool: "search",
    text: "Поиск по заметкам",
    detail: "Поиск · Баги",
    status: "done",
  });
  addEvent(store, audit, {
    kind: "assistant",
    text: "**Один баг уже исправлен.**\n\nЗначок вкладки остаётся видимым при открытии профиля.",
  });
  setStatus(store, audit, "done");
  if (first !== 7 || search !== 9) throw Error("Unexpected preview agent fixture");
  const handle = async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (path === "/session" && req.method === "GET")
      return Response.json({ user: { id: user.id }, token }, { headers: { "cache-control": "no-store" } });
    if (path === "/api/v2/agents" && req.method === "POST") {
      const { action } = await req.clone().json();
      const response = await agent.POST(req);
      if (action === "snapshot" || action === "overview")
        console.log("Agent preview", action, response.status);
      return response;
    }
    if (path === "/api/v2/notes") return notebook.GET(req);
    if (path.startsWith("/api/v2/notes/") && req.method === "PUT")
      return document.PUT(req, { params: Promise.resolve({ id: path.split("/")[4] }) });
    return new Response(null, { status: 404 });
  };
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== "127.0.0.1:4217" || req.headers.origin) {
        res.writeHead(403).end();
        return;
      }
      if (req.url === "/ready") {
        res.writeHead(200).end();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 300000) throw Error();
        chunks.push(chunk);
      }
      const response = await handle(
        new Request(origin + req.url, {
          method: req.method,
          headers: req.headers as HeadersInit,
          ...(chunks.length && { body: new Uint8Array(Buffer.concat(chunks)) }),
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(4217, "127.0.0.1");
  await once(server, "listening");
  process.once("SIGTERM", () => {
    server.closeAllConnections();
    server.close();
    fixture.close();
  });
}
void start().catch(() => {
  console.error("Could not start private CLI preview");
  process.exit(1);
});
