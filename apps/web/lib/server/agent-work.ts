import { z } from "zod";
import {
  availableProfiles,
  diagnosticEvents,
  emptyProfile,
  inProgress,
  type AgentThread,
  type Diagnostic,
  type Ticket,
} from "../../../../packages/app/src/agents";
import { agents } from "./agent-access";
import { describeReferences, references } from "./agent-references";
import type { User } from "./identity";
import { deviceList } from "./agent-commands";
import { denied } from "./agent-notebook";
import { runtimeById, authorizedRuntime } from "./agent-runtime";
import {
  activeThreads,
  addEvent,
  checked,
  getProfile,
  getThread,
  newThread,
  saveProfile,
  setStatus,
  threadAccess,
  usedProfiles,
} from "./agent-store";
import { uuidSchema } from "./agent-tools";
import { RequestError } from "./http";
import { hash } from "./identity";
import type { Notes } from "./notes";

const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const anchor = z.strictObject({
  id: uuidSchema,
  revision: integer,
  text: z.string().min(1).max(32000),
  from: integer.optional(),
  to: integer.optional(),
});
const build = z
  .string()
  .regex(/^(?:r\d{8}t\d{6}z-[a-f0-9]{12,40}|[a-f0-9]{7,40}|[0-9.()+ -]{1,36}|development|unknown)$/);
const diagnostic = z.strictObject({
  version: build,
  platform: z.enum(["ios", "macos", "web", "android", "other"]),
  os: z.string().regex(/^(?:[0-9_.-]{1,36}|unknown)$/),
  sync: z.enum(["saved", "pending", "error", "offline", "syncing", "unknown"]),
  recent: z.array(z.strictObject({ name: z.enum(diagnosticEvents), secondsAgo: integer.max(3600) })).max(20),
});
const message = z.strictObject({
  requestId: uuidSchema,
  text: z.string().trim().min(1).max(16000),
  thread: uuidSchema.optional(),
  profile: uuidSchema.optional(),
  version: integer.optional(),
  device: uuidSchema.optional(),
  source: anchor.optional(),
  references: references.optional(),
  develop: z.literal(true).optional(),
  diagnostic: diagnostic.optional(),
  support: z.boolean().optional(),
  starter: z.literal(true).optional(),
  preview: z.boolean().optional(),
  runtime: uuidSchema.optional(),
});
export function tickets(store: Notes, selected?: number): Ticket[] {
  return store.db
    .prepare(
      "SELECT id,title,status,thread,release FROM agent_tickets ORDER BY (id=?) DESC,id DESC LIMIT 100",
    )
    .all(selected ?? null) as unknown as Ticket[];
}
function supportTicket(store: Notes, thread: AgentThread, text: string, info?: Diagnostic) {
  const title = text.replace(/\s+/g, " ").slice(0, 100);
  const fingerprint = hash(
    JSON.stringify([text.trim().replace(/\s+/g, " ").toLowerCase(), info?.platform, info?.version]),
  );
  const duplicate = store.db
    .prepare(
      "SELECT id FROM agent_tickets WHERE fingerprint=? AND status <> 'released' ORDER BY id DESC LIMIT 1",
    )
    .get(fingerprint);
  const ticket =
    duplicate?.id ??
    store.db
      .prepare("INSERT INTO agent_tickets(thread,fingerprint,title,status) VALUES(?,?,?,'queued')")
      .run(thread.id, fingerprint, title).lastInsertRowid;
  thread.ticket = Number(ticket);
  addEvent(store, thread, {
    kind: "ticket",
    text: (duplicate ? "Добавлено к заявке №" : "Передано в очередь исправлений · №") + ticket,
    detail: info ? JSON.stringify(info, null, 2) : "Без диагностики",
  });
}

/** An explicit owner message starts a turn. Captures contain only the selected
 * span. Whole-page access continues to require the profile's notebook rules. */
export function submit(store: Notes, raw: unknown, canRun: boolean, user?: User) {
  const data = checked(message, raw);
  return store.transaction(() => {
    const retry = store.db.prepare("SELECT thread FROM agent_turns WHERE id=?").get(data.requestId);
    if (retry) return getThread(store, String(retry.thread));
    if (activeThreads(store).length >= 24)
      throw new RequestError("Заверши активные задачи перед запуском новой.", 429);
    if (data.device && !deviceList(store).some((d) => d.id === data.device)) throw denied();
    if (
      data.thread &&
      (data.develop || data.source || data.profile || data.runtime || data.device || data.preview)
    )
      throw denied();
    if (
      data.starter &&
      (!canRun ||
        !data.runtime ||
        data.thread ||
        data.profile ||
        data.version !== undefined ||
        data.support ||
        data.preview ||
        data.device ||
        data.diagnostic)
    )
      throw denied();
    let thread: AgentThread;
    if (data.thread) {
      thread = getThread(store, data.thread);
      const profile = threadAccess(store, thread);
      if (inProgress(thread.status) || thread.channel === "mcp" || profile.once) throw denied();
      setStatus(store, thread, "queued");
    } else {
      const autoSupport = data.support && !data.profile;
      // Only an explicit first send may create an assistant. Never adopt grants
      // saved by another client while this user was writing a private draft.
      if (
        data.starter &&
        availableProfiles(agents(store.db), usedProfiles(store), "agent", data.runtime!).length
      )
        throw new RequestError("Доступ изменился. Проверь настройки перед отправкой.", 409);
      const p = data.starter
        ? saveProfile(store, { ...emptyProfile("agent"), runtime: data.runtime })
        : autoSupport
          ? (agents(store.db).find(
              (p) =>
                p.channel === "support" &&
                p.enabled &&
                !p.once &&
                !p.runtime &&
                (!p.expires || p.expires > Date.now()),
            ) ?? saveProfile(store, emptyProfile("support")))
          : getProfile(store, data.profile ?? "");
      if ((!autoSupport && !data.starter && p.version !== data.version) || p.channel === "mcp")
        throw denied();
      if (data.develop && (!data.support || !user)) throw denied();
      if (data.preview && (p.channel !== "agent" || p.once || data.source || data.device)) throw denied();
      if (
        (p.channel === "support" && (data.source || data.device)) ||
        (p.channel !== "support" && data.support)
      )
        throw denied();
      const runtime = p.runtime ?? data.runtime ?? null;
      if ((data.runtime && data.runtime !== runtime) || (p.services.length && !p.runtime)) throw denied();
      if (data.source) {
        const note = store.get(data.source.id);
        if (
          !note ||
          note.deletedAt ||
          note.content.attrs?.trashedAt ||
          !data.source.text.trim() ||
          !data.source.revision ||
          note.revision < data.source.revision
        ) {
          throw new RequestError("Дождись сохранения заметки и выбери текст ещё раз.", 409);
        }
      }
      thread = newThread(store, p, data.text, {
        runtime,
        device: data.device,
        source: data.source,
        preview: data.preview,
        develop: data.develop,
      });
      if (data.source) threadAccess(store, thread);
    }
    if (thread.runtime && user) authorizedRuntime(user, runtimeById(store, thread.runtime));
    if (
      thread.develop &&
      (!user ||
        !thread.runtime ||
        runtimeById(store, thread.runtime).target !== "primary" ||
        thread.channel !== "support")
    )
      throw denied();
    if (thread.runtime && (!canRun || runtimeById(store, thread.runtime).status !== "ready")) {
      throw new RequestError("Подключи провайдера в настройках агента.", 409);
    }
    if (thread.channel !== "support" && (data.diagnostic || !thread.runtime)) throw denied();
    if (data.references?.length && (thread.channel !== "agent" || thread.preview)) throw denied();
    const refs = data.references?.length
      ? describeReferences(store, user?.id, threadAccess(store, thread), data.references)
      : undefined;
    addEvent(store, thread, { kind: "user", text: data.text, references: refs });
    if (thread.channel === "support") {
      if (!thread.ticket) supportTicket(store, thread, data.text, data.diagnostic);
      else
        addEvent(store, thread, {
          kind: "ticket",
          text: "Дополнение к заявке №" + thread.ticket,
          detail: data.diagnostic && JSON.stringify(data.diagnostic, null, 2),
        });
      if (!thread.runtime) setStatus(store, thread, "done");
    }
    store.db.prepare("INSERT INTO agent_turns VALUES(?,?)").run(data.requestId, thread.id);
    return thread;
  });
}
