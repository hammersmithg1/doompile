import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { AgentLogin, AgentRuntime } from "../../../../packages/app/src/agents";
import { authConfiguration, isAdmin } from "./auth";
import { uuidSchema } from "./agent-tools";
import { denied } from "./agent-notebook";
import { activeThreads, cancelThread, checked, saveProfile } from "./agent-store";
import { agents } from "./agent-access";
import type { User } from "./identity";
import type { Notes } from "./notes";
import { RequestError } from "./http";

export function canUsePrimary(user: User) {
  return !!process.env.DOOMPILE_AGENT_PRIMARY_SOCKET && isAdmin(user);
}
export function canUseContainers(user: User) {
  return !!process.env.DOOMPILE_AGENT_POOL_SOCKET && user.emailVerified && user.provider !== "development";
}
function legacyLogin(user: User) {
  return (
    !!process.env.DOOMPILE_AGENT_SOCKET &&
    (isAdmin(user) || (user.provider === "development" && authConfiguration().development))
  );
}
export function canConnect(user: User) {
  return canUsePrimary(user) || canUseContainers(user) || legacyLogin(user);
}
export function authorizedRuntime(user: User, runtime: AgentRuntime) {
  if (
    !(runtime.target === "primary"
      ? canUsePrimary(user)
      : runtime.target === "isolated"
        ? canUseContainers(user)
        : legacyLogin(user))
  )
    throw denied();
  return runtime;
}
const offline = () => new RequestError("Провайдер недоступен. Проверь подключение в настройках агента.", 503);
const failures: Record<string, string> = {
  chat_changed: "В чате bb появились изменения. Прикрепи его заново.",
  chat_unavailable: "Чат bb недоступен или в нём нет сообщений для передачи.",
  busy: "Этот аккаунт уже выполняет задачу.",
  login_required: "Сначала войди в аккаунт выбранного CLI.",
  invalid_code: "Не удалось подтвердить вход. Проверь код или подключись заново.",
  service_unavailable: "Сервис недоступен в выбранной подписке Codex.",
  tool_unavailable: "В этом аккаунте нет такой команды сервиса.",
  vault_unavailable: "Хранилище подключений временно недоступно.",
};
type Handlers = {
  signal?: AbortSignal;
  step?: (text: string) => void;
  partial?: (text: string) => void;
  tool?: (name: string, args: unknown) => Promise<{ ok: boolean; data: unknown }>;
};

/** One local connection per request. Closing it also interrupts the model.
 * Never forward a provider error, stack trace, or account secret to a client. */
export function bridge<T>(
  request: Record<string, unknown>,
  schema: z.ZodType<T>,
  handlers: Handlers = {},
  runtime?: AgentRuntime,
): Promise<T> {
  const path =
    runtime?.target === "primary"
      ? process.env.DOOMPILE_AGENT_PRIMARY_SOCKET
      : runtime?.target === "isolated"
        ? process.env.DOOMPILE_AGENT_POOL_SOCKET
        : process.env.DOOMPILE_AGENT_SOCKET;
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
    socket.setTimeout(
      request.method === "run" ? 11 * 60000 : request.method === "service" ? 160000 : 48000,
      end,
    );
    socket.once("connect", () =>
      socket.write(JSON.stringify({ ...request, provider: runtime?.provider ?? "codex" }) + "\n"),
    );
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
          } else if (typeof message.delta === "string") handlers.partial?.(message.delta.slice(0, 32000));
          else if (typeof message.step === "string" && handlers.step) {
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

export const quotaSchema = z.object({
  checkedAt: z.number().int().positive(),
  windows: z
    .array(
      z.object({
        used: z.number().min(0).max(100),
        minutes: z.number().int().positive(),
        resetsAt: z.number().int().positive().optional(),
      }),
    )
    .max(8),
});
const statusSchema = z.object({
  quota: quotaSchema.optional(),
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
const subscription = z.strictObject({
  name: z.string().trim().min(1).max(64),
  provider: z.enum(["codex", "claude"]),
  target: z.enum(["primary", "isolated"]),
});
const claudeUrl = z
  .string()
  .max(4096)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.origin === "https://claude.ai" &&
        !url.username &&
        !url.password &&
        url.pathname === "/oauth/authorize"
      );
    } catch {
      return false;
    }
  });
export async function connectAccount(store: Notes, raw: unknown, user: User): Promise<AgentLogin> {
  const request =
    typeof raw === "string"
      ? {
          name: checked(subscription.shape.name, raw),
          provider: "codex" as const,
          target: canUseContainers(user) ? ("isolated" as const) : undefined,
        }
      : checked(subscription, raw);
  const id = randomUUID();
  const runtime = authorizedRuntime(user, { ...request, id, status: "login", services: [] });
  store.transaction(() => {
    const accounts = runtimes(store);
    if (accounts.length >= 10) throw new RequestError("Удали одно из старых подключений.");
    if (accounts.some((r) => r.name.toLowerCase() === runtime.name.toLowerCase()))
      throw new RequestError("У подписки уже есть такое имя. Выбери другое.");
    if (
      runtime.target === "primary" &&
      accounts.some((r) => r.target === "primary" && r.provider === runtime.provider)
    )
      throw new RequestError("Основная сессия уже добавлена.");
    store.db.prepare("INSERT INTO agent_runtimes VALUES(?,?,?)").run(id, JSON.stringify(runtime), Date.now());
  });
  try {
    if (runtime.target === "primary") {
      const data = await bridge({ method: "attach", id }, statusSchema, {}, runtime);
      if (data.status !== "ready") throw new RequestError(failures.login_required, 409);
      storeRuntime(store, runtime, data);
      return { id, provider: runtime.provider };
    }
    const schema =
      runtime.provider === "claude"
        ? z.object({ url: claudeUrl })
        : z.object({
            code: z.string().regex(/^[A-Za-z0-9-]{4,24}$/),
            url: z.literal("https://auth.openai.com/codex/device"),
          });
    const data = await bridge({ method: "login", id }, schema, {}, runtime);
    runtimeById(store, id);
    return { id, provider: runtime.provider, ...data };
  } catch (e) {
    store.db.prepare("DELETE FROM agent_runtimes WHERE id=?").run(id);
    throw e;
  }
}
function storeRuntime(store: Notes, current: AgentRuntime, data: z.infer<typeof statusSchema>) {
  const runtime: AgentRuntime = {
    id: current.id,
    name: current.name,
    provider: current.provider,
    target: current.target,
    ...data,
    quota: data.quota ?? current.quota,
  };
  if (
    !store.db
      .prepare(
        "UPDATE agent_runtimes SET payload=? WHERE id=? AND json_extract(payload,'$.status')<>'offline'",
      )
      .run(JSON.stringify(runtime), current.id).changes
  )
    throw denied();
  return runtime;
}
export async function finishClaudeLogin(store: Notes, user: User, raw: unknown) {
  const { id, code } = checked(
    z.strictObject({
      id: uuidSchema,
      code: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9_~.#=-]{8,2048}$/),
    }),
    raw,
  );
  const runtime = authorizedRuntime(user, runtimeById(store, id));
  if (runtime.provider !== "claude" || runtime.target !== "isolated" || runtime.status !== "login")
    throw denied();
  await bridge({ method: "authorize", id, code }, z.literal(true), {}, runtime);
}
export async function refreshAccount(store: Notes, id: string, refresh: boolean, user: User) {
  const current = authorizedRuntime(user, runtimeById(store, id));
  if (current.status === "offline") throw new RequestError("Подключи аккаунт заново.", 409);
  const data = await bridge({ id, method: refresh ? "refresh" : "status" }, statusSchema, {}, current);
  return storeRuntime(store, current, data);
}
const pendingQuota = new Map<string, Promise<unknown>>();
export async function refreshQuota(store: Notes, user: User, id: string) {
  const runtime = authorizedRuntime(user, runtimeById(store, id));
  if (runtime.status !== "ready") throw denied();
  if (runtime.quota && Date.now() - runtime.quota.checkedAt < 60000) return runtime.quota;
  const known = pendingQuota.get(id);
  if (known) return known;
  const work = bridge({ id, method: "quota" }, quotaSchema, {}, runtime)
    .then((quota) => {
      store.db
        .prepare(
          "UPDATE agent_runtimes SET payload=json_set(payload,'$.quota',json(?)) WHERE id=? AND json_extract(payload,'$.status')='ready'",
        )
        .run(JSON.stringify(quota), id);
      return quota;
    })
    .finally(() => pendingQuota.delete(id));
  pendingQuota.set(id, work);
  return work;
}
export async function disconnectAccount(store: Notes, id: string, user: User) {
  const current = authorizedRuntime(user, runtimeById(store, id));
  // Revoke local authority first even if the vault is temporarily unreachable.
  store.transaction(() => {
    store.db
      .prepare("UPDATE agent_runtimes SET payload=? WHERE id=?")
      .run(JSON.stringify({ ...current, status: "offline", services: [], scanning: false }), id);
    for (const thread of activeThreads(store))
      if (thread.runtime === id) cancelThread(store, thread, "Подключение отключено.");
    for (const p of agents(store.db))
      if (p.runtime === id) saveProfile(store, { ...p, enabled: false, runtime: null, services: [] });
      else if (p.workspace && p.services.some((s) => s.runtime === id))
        saveProfile(store, { ...p, services: p.services.filter((s) => s.runtime !== id) });
  });
  await bridge({ id, method: "forget" }, z.literal(true), {}, current);
  store.db.prepare("DELETE FROM agent_runtimes WHERE id=?").run(id);
}
