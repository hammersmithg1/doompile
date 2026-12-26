import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { AgentLogin, AgentRuntime } from "../../../../packages/app/src/agents";
import { authConfiguration, isAdmin } from "./auth";
import { denied } from "./agent-notebook";
import { activeThreads, cancelThread, checked, saveProfile } from "./agent-store";
import { agents } from "./agent-access";
import type { User } from "./identity";
import type { Notes } from "./notes";
import { RequestError } from "./http";

export function canConnect(user: User) {
  return (
    !!process.env.DOOMPILE_AGENT_SOCKET &&
    (isAdmin(user) || (user.provider === "development" && authConfiguration().development))
  );
}

const offline = () => new RequestError("Нет связи с Codex. Проверь подключение в настройках агентов.", 503);
const failures: Record<string, string> = {
  busy: "Этот аккаунт уже выполняет задачу.",
  login_required: "Нужен новый вход в ChatGPT.",
  service_unavailable: "Сервис недоступен в этом аккаунте ChatGPT.",
  tool_unavailable: "В этом аккаунте нет такой команды сервиса.",
  vault_unavailable: "Хранилище подключений временно недоступно.",
};
type Handlers = {
  signal?: AbortSignal;
  step?: (text: string) => void;
  tool?: (name: string, args: unknown) => Promise<{ ok: boolean; data: unknown }>;
};

/** One local connection per request. Closing it also interrupts the model.
 * Never forward a provider error, stack trace, or account secret to a client. */
export function bridge<T>(
  request: Record<string, unknown>,
  schema: z.ZodType<T>,
  handlers: Handlers = {},
): Promise<T> {
  const path = process.env.DOOMPILE_AGENT_SOCKET;
  if (!path || handlers.signal?.aborted) return Promise.reject(offline());
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    const end = () => socket.destroy();
    const fail = (e?: unknown) => {
      reject(e instanceof RequestError ? e : offline());
      socket.destroy();
    };
    handlers.signal?.addEventListener("abort", end, { once: true });
    socket.on("close", () => {
      handlers.signal?.removeEventListener("abort", end);
      fail();
    });
    socket.once("error", fail);
    socket.setTimeout(request.method === "run" ? 11 * 60000 : request.method === "service" ? 160000 : 48000, end);
    socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
    let bytes = 0;
    socket.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) end();
    });
    // A provider can issue parallel requests. Serialize effects, including
    // approval pauses, in the order shown in the owner's activity log.
    let chain = Promise.resolve();
    createInterface({ input: socket }).on("line", (line) => {
      chain = chain
        .then(async () => {
          if (socket.destroyed) return;
          const message = JSON.parse(line);
          if (message.error) {
            const label = Object.hasOwn(failures, message.error) && failures[message.error];
            throw label ? new RequestError(label, 503) : offline();
          }
          if ("result" in message) {
            resolve(schema.parse(message.result));
            end();
          } else if (typeof message.step === "string" && handlers.step) {
            handlers.step(message.step.slice(0, 8000));
          } else if (Number.isSafeInteger(message.ref) && typeof message.tool === "string" && handlers.tool) {
            const response = await handlers.tool(message.tool, message.args);
            if (!socket.destroyed) socket.write(JSON.stringify({ ref: message.ref, ...response }) + "\n");
          } else throw offline();
        })
        .catch(fail);
    });
  });
}

const statusSchema = z.object({
  status: z.enum(["ready", "login", "offline"]),
  services: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        name: z.string().min(1).max(300),
        tools: z.number().int().positive(),
      }),
    )
    .max(500),
  limited: z.boolean().optional(),
  scanning: z.boolean().optional(),
  volatile: z.boolean().optional(),
});
export function runtimes(store: Notes): AgentRuntime[] {
  return store.db
    .prepare("SELECT payload FROM agent_runtimes ORDER BY created")
    .all()
    .map((row) => JSON.parse(String(row.payload)));
}
export function runtimeById(store: Notes, id: string) {
  const runtime = runtimes(store).find((r) => r.id === id);
  if (!runtime) throw denied();
  return runtime;
}
export async function connectAccount(store: Notes, raw: unknown): Promise<AgentLogin> {
  const name = checked(z.string().trim().min(1).max(64), raw);
  const id = randomUUID();
  store.transaction(() => {
    if (runtimes(store).length >= 10) throw new RequestError("Удали одно из старых подключений.");
    store.db
      .prepare("INSERT INTO agent_runtimes VALUES(?,?,?)")
      .run(id, JSON.stringify({ name, id, status: "login", services: [] }), Date.now());
  });
  try {
    const data = await bridge(
      { method: "login", id },
      z.object({
        code: z.string().regex(/^[A-Za-z0-9-]{4,24}$/),
        url: z.literal("https://auth.openai.com/codex/device"),
      }),
    );
    runtimeById(store, id);
    return { id, ...data };
  } catch (e) {
    store.db.prepare("DELETE FROM agent_runtimes WHERE id=?").run(id);
    throw e;
  }
}
export async function refreshAccount(store: Notes, id: string, refresh: boolean) {
  const { name, status } = runtimeById(store, id);
  if (status === "offline") throw new RequestError("Подключи аккаунт заново.", 409);
  const data = await bridge({ id, method: refresh ? "refresh" : "status" }, statusSchema);
  const runtime: AgentRuntime = { id, name, ...data };
  if (
    !store.db
      .prepare("UPDATE agent_runtimes SET payload=? WHERE id=? AND json_extract(payload,'$.status')<>'offline'")
      .run(JSON.stringify(runtime), id).changes
  )
    throw denied();
  return runtime;
}
export async function disconnectAccount(store: Notes, id: string) {
  const current = runtimeById(store, id);
  // Revoke local authority first even if the vault is temporarily unreachable.
  store.transaction(() => {
    store.db
      .prepare("UPDATE agent_runtimes SET payload=? WHERE id=?")
      .run(JSON.stringify({ ...current, status: "offline", services: [], scanning: false }), id);
    for (const thread of activeThreads(store))
      if (thread.runtime === id) cancelThread(store, thread, "Подключение отключено.");
    for (const p of agents(store.db))
      if (p.runtime === id) saveProfile(store, { ...p, enabled: false, runtime: null, services: [] });
  });
  await bridge({ id, method: "forget" }, z.literal(true));
  store.db.prepare("DELETE FROM agent_runtimes WHERE id=?").run(id);
}
