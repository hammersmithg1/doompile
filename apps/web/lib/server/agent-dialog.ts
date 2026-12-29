import { z } from "zod";
import { requestLabels, type AgentEvent, type AgentThread } from "../../../../packages/app/src/agents";
import { attachView, bindDevice, viewSchema } from "./agent-view";
import { screenTitle } from "../../../../packages/app/src/agent-policy";
import { agents } from "./agent-access";
import { denied } from "./agent-notebook";
import { authorizedRuntime, runtimeById } from "./agent-runtime";
import {
  activeThreads,
  addEvent,
  cancelThread,
  checked,
  getProfile,
  getThread,
  profileSchema,
  saveProfile,
  setStatus,
  threadAccess,
} from "./agent-store";
import { type Invocation, uuidSchema } from "./agent-tools";
import { RequestError } from "./http";
import type { User } from "./identity";
import type { Notes } from "./notes";

// These events carry no executable operation. An answer cannot approve a tool,
// and approval of a tool cannot change access or answer a question.
export function dialog(
  store: Notes,
  thread: AgentThread,
  call: Extract<Invocation, { name: "ask_user" | "request_access" | "update_plan" }>,
) {
  if (thread.preview || thread.channel === "mcp" || thread.status !== "running") throw denied();
  if (call.name === "update_plan") {
    const { steps, completed } = call.args;
    if (completed > steps.length) throw new RequestError("Проверь количество завершённых шагов.");
    return {
      id: addEvent(store, thread, { kind: "plan", text: "План работы", options: steps, completed }),
      data: { shown: true },
    };
  }
  const access = call.name === "request_access";
  if (access && (thread.channel !== "agent" || getProfile(store, thread.profile).once)) throw denied();
  const recent = store.db
    .prepare(
      `SELECT status,json_extract(payload,'$.scope') scope FROM agent_events
    WHERE thread=? AND id>(SELECT COALESCE(MAX(id),0) FROM agent_events WHERE thread=? AND json_extract(payload,'$.kind')='user')
    AND json_extract(payload,'$.kind') IN ('question','access')`,
    )
    .all(thread.id, thread.id);
  if (recent.length >= 5 || (access && recent.some((r) => r.scope === call.args.scope)))
    throw new RequestError("Запрос уже показан. Продолжи с имеющимися данными или объясни ограничение.", 409);
  const id = addEvent(
    store,
    thread,
    access
      ? { kind: "access", status: "pending", scope: call.args.scope, text: call.args.reason }
      : { kind: "question", status: "pending", text: call.args.question, options: call.args.options },
  );
  setStatus(store, thread, "waiting");
  return { id, pending: true };
}

const eventId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
function awaiting(store: Notes, id: number) {
  const row = store.db
    .prepare(
      "SELECT thread,payload FROM agent_events WHERE id=? AND status='pending' AND expires>? AND operation IS NULL",
    )
    .get(id, Date.now());
  if (!row) throw denied();
  const event = JSON.parse(String(row.payload)) as AgentEvent;
  const thread = getThread(store, String(row.thread));
  if (thread.status !== "waiting" || (event.kind !== "question" && event.kind !== "access")) throw denied();
  threadAccess(store, thread);
  return { thread, event };
}
function complete(store: Notes, thread: AgentThread, id: number, text: string, rejected = false) {
  store.db.prepare("UPDATE agent_events SET status=? WHERE id=?").run(rejected ? "rejected" : "accepted", id);
  addEvent(store, thread, { kind: "answer", text, approval: id });
  setStatus(store, thread, "queued");
}
export function answer(store: Notes, raw: unknown, session?: string) {
  const { id, text, view, device } = checked(
    z.strictObject({
      id: eventId,
      view: viewSchema.optional(),
      device: uuidSchema.optional(),
      text: z.string().trim().min(1).max(4000).optional(),
    }),
    raw,
  );
  return store.transaction(() => {
    const { event, thread } = awaiting(store, id);
    if (view) {
      if (event.kind !== "access" || event.scope !== "screen" || text || device !== thread.device)
        throw denied();
      thread.screenDevice = bindDevice(store, device, session);
      attachView(store, thread, view);
      complete(store, thread, id, "Вкладка прикреплена · " + screenTitle(view));
      return;
    }
    if (device || (event.kind === "access" && text)) throw denied();
    complete(
      store,
      thread,
      id,
      text ?? (event.kind === "access" ? "Оставить текущий доступ" : "Пропустить вопрос"),
      !text,
    );
  });
}

const stamp = z.strictObject({ id: uuidSchema, version: z.number().int().positive() });
const changed = () => new RequestError("Доступ изменился. Открой настройки ещё раз.", 409);
function remove(store: Notes, id: string) {
  for (const thread of activeThreads(store, id)) cancelThread(store, thread, "Доступ отозван владельцем.");
  store.db.prepare("DELETE FROM agent_profiles WHERE id=?").run(id);
  store.db.prepare("DELETE FROM agent_blocks WHERE profile=?").run(id);
  store.db.prepare("DELETE FROM agent_owners WHERE profile=?").run(id);
  store.db.prepare("DELETE FROM agent_settings WHERE key=?").run(id);
}
export function deleteAccess(store: Notes, raw: unknown) {
  const { id, version } = checked(stamp, raw);
  return store.transaction(() => {
    const p = getProfile(store, id);
    if (p.workspace || p.channel === "support" || p.version !== version) throw changed();
    remove(store, id);
    return id;
  });
}

// The owner confirms the complete list being replaced. Never merge scopes,
// carry services to another account, or adopt grants from a stale draft.
export function saveAccess(store: Notes, user: User, raw: unknown) {
  const { policy, previous, resume } = checked(
    z.strictObject({
      policy: profileSchema,
      previous: z.array(stamp).max(50),
      resume: eventId.optional(),
    }),
    raw,
  );
  return store.transaction(() => {
    const waiting = resume ? awaiting(store, resume) : undefined;
    if (
      waiting &&
      (waiting.event.kind !== "access" ||
        waiting.event.scope === "screen" ||
        waiting.thread.profile !== policy.id)
    )
      throw denied();
    if (!policy.workspace || policy.channel !== "agent") throw denied();
    const old = agents(store.db).filter((p) => p.channel === "agent");
    if (
      old.length !== previous.length ||
      old.some(
        (p) =>
          !previous.some((s) => s.id === p.id && s.version === p.version) ||
          (p.workspace && p.id !== policy.id),
      )
    )
      throw changed();
    for (const grant of policy.services) {
      if (!grant.runtime) throw denied();
      const account = runtimeById(store, grant.runtime);
      authorizedRuntime(user, account);
      if (grant.mode !== "deny" && !account.services.some((s) => s.id === grant.name))
        throw new RequestError("Обнови список сервисов подключения.", 409);
    }
    for (const p of old) if (p.id !== policy.id) remove(store, p.id);
    const saved = saveProfile(store, policy, waiting?.thread.id);
    if (waiting && resume) {
      const { thread, event } = waiting;
      thread.version = saved.version;
      threadAccess(store, thread);
      complete(
        store,
        thread,
        resume,
        "Настройки сохранены. Проверь доступ заново для действия «" + requestLabels[event.scope!] + "».",
      );
    }
    return saved;
  });
}
