import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AgentDevice, AgentProfile, AgentThread, DeviceCommand } from "../../../../packages/app/src/agents";
import { rights } from "../../../../packages/app/src/agents";
import { canonical } from "../../../../packages/app/src/merge";
import { activity, logStatus } from "../../../../packages/app/src/activity";
import { hash } from "./identity";
import { planNotebook, denied, requireModes, type Change, type ToolPlan } from "./agent-notebook";
import { agents, scopeTree } from "./agent-access";
import { undoText, stale } from "./agent-text";
import { addEvent, checked, getThread, setStatus, threadAccess } from "./agent-store";
import { type Invocation, uuidSchema } from "./agent-tools";
import { RequestError } from "./http";
import { parseNote, type Notes, type Note } from "./notes";
import { media } from "./media";
import { runtimeById } from "./agent-runtime";

type Receipt = { id: number; pending?: boolean; data?: unknown; service?: boolean };
type Operation = { call: Invocation; fingerprint?: string; changes?: Change[]; approval?: number };
const eventRow = (store: Notes, id: number) => {
  const row = store.db
    .prepare("SELECT thread,status,operation,payload,expires,device,claim FROM agent_events WHERE id=?")
    .get(id);
  if (!row?.operation) throw denied();
  return {
    status: row.status,
    expires: row.expires,
    claim: row.claim,
    device: row.device,
    payload: row.payload,
    thread: String(row.thread),
    operation: JSON.parse(String(row.operation)) as Operation,
  };
};
function intent(store: Notes, call: Invocation, plan: ToolPlan) {
  const rev = (id?: string) => (id ? store.get(id)?.revision : undefined);
  return hash(
    canonical({
      call,
      mode: plan.mode,
      recipients: plan.recipients,
      rev: rev(plan.noteId),
      detail: plan.detail,
      snapshot: plan.snapshot,
      parent: call.name === "create_note" ? rev(call.args.parentId) : undefined,
      ...(call.name === "move_note"
        ? { target: rev(call.args.targetId), profiles: agents(store.db).map((p) => [p.id, p.version]) }
        : {}),
    }),
  );
}
const deviceActions = z.enum(["open", "theme", "sync", "update", "shortcut"]);
const registration = z.strictObject({
  id: uuidSchema,
  name: z.string().trim().min(1).max(64),
  actions: z.array(deviceActions).max(5),
  platform: z.enum(["macos", "ios", "web", "android", "other"]).optional(),
});
export function registerDevice(store: Notes, session: string, raw: unknown): AgentDevice {
  const spec = checked(registration, raw);
  const old = store.db.prepare("SELECT session FROM agent_devices WHERE id=?").get(spec.id);
  if (old && old.session !== session) throw new RequestError("Зарегистрируй устройство заново.", 409);
  const device = { ...spec, seen: Date.now() };
  store.db
    .prepare(
      `INSERT INTO agent_devices VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE
    SET payload=excluded.payload,seen=excluded.seen WHERE session=excluded.session`,
    )
    .run(spec.id, session, JSON.stringify(device), device.seen);
  return device;
}
export function deviceList(store: Notes): AgentDevice[] {
  return store.db
    .prepare("SELECT payload FROM agent_devices ORDER BY seen DESC LIMIT 50")
    .all()
    .map((row) => JSON.parse(String(row.payload)));
}
function control(
  store: Notes,
  thread: AgentThread,
  profile: AgentProfile,
  call: Extract<Invocation, { name: "control_device" }>,
): ToolPlan {
  const { action, noteId, page, value, command, date, checkOnly } = call.args;
  const device = deviceList(store).find((d) => d.id === thread.device);
  if (profile.channel !== "agent" || !device?.actions.includes(action)) throw denied();
  const grant = profile.devices.find((d) => d.device === device.id);
  const mode = requireModes(
    grant?.actions[action] ?? "deny",
    action === "update" && device.platform === "web" ? "ask" : "allow",
  );
  if (
    (date && page !== "daily") ||
    ((command || checkOnly) && action !== "shortcut") ||
    (value !== undefined && action !== "theme" && action !== "shortcut")
  )
    throw denied();
  if (action === "open") {
    if (!!noteId === !!page) throw denied();
    if (noteId && rights(profile, scopeTree(store.db, profile.id), noteId).read !== "allow") throw denied();
  } else if (noteId || page) throw denied();
  if (action === "theme" && !["system", "light", "dark"].includes(value ?? "")) throw denied();
  if (action === "shortcut" && (!command || !value || !/^(?:[a-z]|default)$/i.test(value))) throw denied();
  const labels = {
    open: "Открыть",
    theme: "Сменить тему",
    shortcut: checkOnly ? "Проверить сочетание клавиш" : "Изменить сочетание клавиш",
    sync: "Проверить синхронизацию",
    update: device.platform === "web" ? "Перезагрузить страницу после сохранения" : "Проверить обновления",
  };
  const names: Record<string, string> = {
    daily: "Daily Inbox",
    tasks: "Задачи",
    notes: "Библиотека",
    profile: "Настройки",
    search: "Поиск",
    capture: "Быстрая заметка",
    "new-note": "Новая заметка",
    meeting: "Встреча",
    photo: "Фото",
    dark: "Тёмная",
    light: "Светлая",
    system: "Как в системе",
    default: "По умолчанию",
  };
  return {
    mode,
    text: labels[action],
    noteId,
    detail: [
      device.name,
      page && names[page],
      date,
      command && names[command],
      action === "shortcut" && value !== "default"
        ? "⌘/Ctrl + Shift + " + value?.toUpperCase()
        : value && names[value],
    ]
      .filter(Boolean)
      .join(" · "),
    run: () => ({ data: call.args }),
  };
}
export function serviceAccess(
  profile: AgentProfile,
  call: Extract<Invocation, { name: "service_call" | "service_tools" }>,
) {
  if (profile.channel !== "agent") throw denied();
  const grant = profile.services.find((s) => s.name === call.args.service);
  return requireModes(grant?.mode ?? "deny");
}
function prepare(store: Notes, thread: AgentThread, call: Invocation, origin: string): ToolPlan {
  const p = threadAccess(store, thread);
  if (p.channel === "support" || thread.preview) throw denied();
  if (call.name === "control_device") return control(store, thread, p, call);
  if (call.name === "service_call" || call.name === "service_tools") {
    const mode = serviceAccess(p, call);
    const isCall = call.name === "service_call";
    const service =
      thread.runtime && runtimeById(store, thread.runtime).services.find((s) => s.id === call.args.service);
    if (!service) throw denied();
    const detail = isCall ? canonical(call.args.args) : call.args.query;
    if (detail && detail.length > 12000) throw new RequestError("Сократи запрос к сервису.");
    return {
      mode: isCall ? mode : "allow",
      text: service.name + " · " + (isCall ? call.args.tool : "Инструменты"),
      detail: isCall ? JSON.stringify(call.args.args, null, 2) : detail,
      run: () => ({ data: call.args }),
    };
  }
  return planNotebook(store, p, call, origin, thread.source);
}

/** Store a complete intent privately. The client can approve an immutable
 * event id, but cannot supply new arguments or approve on the agent's behalf. */
export function perform(
  store: Notes,
  threadId: string,
  call: Invocation,
  origin: string,
  approval?: number,
): Receipt {
  return store.transaction(() => {
    const thread = getThread(store, threadId);
    const p = threadAccess(store, thread);
    const issuer = p.id + "." + p.version + "." + threadId;
    const key = "requestId" in call.args ? call.args.requestId : null;
    const digest = hash(canonical(call));
    if (key && !approval) {
      const row = store.db
        .prepare("SELECT result,digest FROM agent_calls WHERE issuer=? AND key=?")
        .get(issuer, key);
      if (row) {
        if (row.digest !== digest) throw new RequestError("Этот ключ уже использован для другой команды.", 409);
        const receipt = JSON.parse(String(row.result));
        if (receipt.data?.id && rights(p, scopeTree(store.db, p.id), receipt.data.id).read !== "allow")
          throw denied();
        return receipt;
      }
    }
    const plan = prepare(store, thread, call, origin);
    const fingerprint = intent(store, call, plan);
    if (approval) {
      const event = eventRow(store, approval);
      if (event.thread !== threadId || event.status !== "accepted" || event.operation.fingerprint !== fingerprint)
        throw stale();
    }
    const display = {
      text: plan.text,
      detail: plan.detail,
      noteId: plan.noteId,
      before: plan.before,
      after: plan.after,
      approval,
      recipients: plan.recipients,
    };
    let result: Receipt;
    if (plan.mode === "ask" && !approval) {
      const id = addEvent(
        store,
        thread,
        { ...display, kind: plan.before !== undefined ? "suggestion" : "approval", status: "pending" },
        { call, fingerprint },
      );
      setStatus(store, thread, "waiting");
      result = { id, pending: true };
    } else if (call.name === "control_device") {
      const id = addEvent(
        store,
        thread,
        { ...display, kind: "tool", status: "pending" },
        { call, approval },
        thread.device,
      );
      setStatus(store, thread, "device");
      result = { id, pending: true };
    } else if (call.name === "service_call" || call.name === "service_tools") {
      const id = addEvent(store, thread, { ...display, kind: "tool", status: "pending" }, { call, approval });
      result = { id, service: true };
    } else {
      const { data, changes } = plan.run();
      if (call.name === "edit_selection" && thread.source && changes?.length) {
        const source = thread.source;
        const anchored =
          source.revision === changes[0].before && source.from !== undefined && source.to !== undefined;
        thread.source = {
          id: source.id,
          text: call.args.replacement,
          revision: changes[0].after,
          ...(anchored
            ? { from: source.from, to: source.to! + call.args.replacement.length - source.text.length }
            : {}),
        };
      }
      const id = addEvent(
        store,
        thread,
        {
          ...display,
          kind: "tool",
          status: "done",
          noteId: plan.noteId ?? changes?.[0]?.note,
          undo: changes?.length ? call.name !== "post_task_activity" : undefined,
        },
        { call, changes, approval, fingerprint },
      );
      result = { id, data };
    }
    if (key)
      store.db
        .prepare("INSERT OR REPLACE INTO agent_calls VALUES(?,?,?,?)")
        .run(issuer, key, digest, JSON.stringify(result));
    return result;
  });
}
const reviewedRead = (call: Invocation) =>
  [
    "fetch",
    "read_attachment",
    "read_task_activity",
    "note_history",
    "search",
    "list_notes",
    "backlinks",
  ].includes(call.name);
export function decide(store: Notes, id: number, accept: boolean, origin: string) {
  return store.transaction(() => {
    const event = eventRow(store, id);
    const thread = getThread(store, event.thread);
    const profile = threadAccess(store, thread);
    if (
      thread.status !== "waiting" ||
      event.device ||
      event.status !== "pending" ||
      Number(event.expires) <= Date.now()
    )
      throw denied();
    store.db.prepare("UPDATE agent_events SET status=? WHERE id=?").run(accept ? "accepted" : "rejected", id);
    if (!accept) {
      addEvent(store, thread, { kind: "step", text: "Действие отклонено." });
      setStatus(store, thread, "done");
      return;
    }
    const call = event.operation.call;
    const plan = prepare(store, thread, call, origin);
    if (event.operation.fingerprint !== intent(store, call, plan)) throw stale();
    // External reads can be retrieved only by the original OAuth grant.
    if (profile.channel === "mcp" && reviewedRead(call)) {
      setStatus(store, thread, "done");
      return;
    }
    const receipt = perform(store, thread.id, call, origin, id);
    if (!receipt.pending)
      setStatus(store, getThread(store, thread.id), profile.channel === "mcp" ? "done" : "queued");
  });
}
export function readDecision(store: Notes, threadId: string, id: number, origin: string): Receipt {
  const row = eventRow(store, id);
  if (row.thread !== threadId) throw denied();
  const thread = getThread(store, threadId);
  threadAccess(store, thread);
  if (row.status !== "accepted" || Number(row.expires) <= Date.now()) return { id, data: { status: row.status } };
  if (reviewedRead(row.operation.call)) {
    const plan = prepare(store, thread, row.operation.call, origin);
    if (intent(store, row.operation.call, plan) !== row.operation.fingerprint) throw stale();
    return { id, data: plan.run().data };
  }
  const done = store.db
    .prepare(
      "SELECT id,operation FROM agent_events WHERE thread=? AND json_extract(operation,'$.approval')=? LIMIT 1",
    )
    .get(threadId, id);
  const change = done && (JSON.parse(String(done.operation)) as Operation).changes?.[0];
  return { id, data: { status: "accepted", ...(change ? { id: change.note, revision: change.after } : {}) } };
}
export async function attachmentChunk(user: string, store: Notes, receipt: Receipt, origin: string) {
  const { operation, thread } = eventRow(store, receipt.id);
  if (operation.call.name !== "read_attachment") throw denied();
  const { asset, offset = 0 } = operation.call.args;
  const response = await media(user).response(
    asset,
    new Request(origin, { headers: { Range: `bytes=${offset}-${offset + 49151}` } }),
  );
  if (response.status !== 206 || Number(response.headers.get("content-length")) > 49152) throw missingMedia();
  const bytes = Buffer.from(await response.arrayBuffer());
  const plan = prepare(store, getThread(store, thread), operation.call, origin);
  if (!operation.fingerprint || operation.fingerprint !== intent(store, operation.call, plan)) throw denied();
  return {
    data: bytes.toString("base64"),
    mimeType: response.headers.get("content-type"),
    range: response.headers.get("content-range"),
  };
}
const missingMedia = () => new RequestError("Не удалось получить вложение.", 404);

export function claimDevice(store: Notes, session: string, id: string): DeviceCommand[] {
  return store.transaction(() => {
    if (!store.db.prepare("SELECT 1 FROM agent_devices WHERE id=? AND session=?").get(id, session)) return [];
    const rows = store.db
      .prepare(
        "SELECT id FROM agent_events WHERE device=? AND claim IS NULL AND expires>? AND status='pending' ORDER BY id LIMIT 1",
      )
      .all(id, Date.now());
    return rows.map(({ id: raw }) => {
      const event = eventRow(store, Number(raw));
      const thread = getThread(store, event.thread);
      const { call } = event.operation;
      if (thread.device !== id || thread.status !== "device" || call.name !== "control_device") throw denied();
      prepare(store, thread, call, "");
      store.db.prepare("UPDATE agent_events SET claim=? WHERE id=?").run(session, raw);
      return { id: Number(raw), ...call.args };
    });
  });
}
const ack = z.strictObject({
  id: z.number().int().positive(),
  device: uuidSchema,
  result: z.enum(["ok", "offline", "saved", "available", "conflict", "unavailable", "error"]),
});
export function finishDevice(store: Notes, session: string, raw: unknown) {
  const { id, device, result } = checked(ack, raw);
  return store.transaction(() => {
    const event = eventRow(store, id);
    const thread = getThread(store, event.thread);
    if (
      thread.status !== "device" ||
      event.status !== "pending" ||
      event.device !== device ||
      event.claim !== session ||
      Number(event.expires) <= Date.now() ||
      event.operation.call.name !== "control_device"
    )
      throw denied();
    threadAccess(store, thread);
    const labels = {
      ok: "Устройство подтвердило команду.",
      saved: "Синхронизация завершена.",
      available: "Сочетание свободно. Настройки сохранены без изменений.",
      offline: "Нет связи с сервером.",
      conflict: "Сочетание занято или зарезервировано.",
      unavailable: "Команда недоступна на этом устройстве.",
      error: "Устройство не выполнило команду.",
    };
    const ok = result === "ok" || result === "saved" || result === "available";
    store.db.prepare("UPDATE agent_events SET status=? WHERE id=?").run(ok ? "done" : "failed", id);
    addEvent(store, thread, { kind: ok ? "result" : "error", text: labels[result] });
    setStatus(store, thread, ok ? "queued" : "failed");
  });
}
export function undoEvent(store: Notes, id: number) {
  return store.transaction(() => {
    const row = eventRow(store, id);
    const changes = row.operation.changes;
    if (row.status !== "done" || !changes?.length || !JSON.parse(String(row.payload)).undo) throw denied();
    const thread = getThread(store, row.thread);
    for (const change of changes) {
      const current = store.get(change.note);
      if (!current) throw stale();
      const previous = store.db
        .prepare("SELECT payload FROM note_revisions WHERE note_id=? AND revision=?")
        .get(change.note, change.before);
      let restored: Note;
      if (current.revision === change.after) {
        if (!change.before) {
          if (
            store.db
              .prepare("SELECT 1 FROM notes WHERE json_extract(payload,'$.content.attrs.parentId')=? LIMIT 1")
              .get(change.note)
          )
            throw stale();
          restored = {
            ...current,
            content: {
              ...current.content,
              attrs: { ...current.content.attrs, trashedAt: new Date().toISOString(), trashKind: "note" },
            },
          };
        } else {
          if (!previous) throw stale();
          restored = JSON.parse(String(previous.payload));
          // Like a history restore, undoing a status adds a transition instead
          // of erasing the discussion or the original agent's transition.
          if (row.operation.call.name === "set_task" && activity(current.content).length) {
            restored.content = logStatus(current.content.attrs?.taskStatus, {
              ...restored.content,
              attrs: { ...restored.content.attrs, activity: activity(current.content) },
            });
          }
        }
      } else {
        const { before, after } = JSON.parse(String(row.payload));
        if (
          typeof before !== "string" ||
          typeof after !== "string" ||
          current.deletedAt ||
          current.content.attrs?.trashedAt
        )
          throw stale();
        const written = store.db
          .prepare("SELECT payload FROM note_revisions WHERE note_id=? AND revision=?")
          .get(change.note, change.after);
        if (!written || !previous) throw stale();
        restored = undoText(current, JSON.parse(String(previous.payload)), JSON.parse(String(written.payload)));
      }
      store.save(parseNote({ ...restored, updatedAt: new Date().toISOString() }, current.id), current.revision);
    }
    store.db
      .prepare("UPDATE agent_events SET payload=json_set(payload,'$.undo',json('false')) WHERE id=?")
      .run(id);
    addEvent(store, thread, {
      kind: "step",
      text: "Правка отменена владельцем.",
      noteId: changes[0].note,
      undo: false,
    });
  });
}
export function pendingService(store: Notes, threadId: string) {
  const row = store.db
    .prepare(
      "SELECT id FROM agent_events WHERE thread=? AND status='pending' AND device IS NULL AND expires>? ORDER BY id LIMIT 1",
    )
    .get(threadId, Date.now());
  if (!row) return null;
  const event = eventRow(store, Number(row.id));
  const { call } = event.operation;
  if (call.name !== "service_call" && call.name !== "service_tools") return null;
  const p = threadAccess(store, getThread(store, threadId));
  serviceAccess(p, call);
  const lease = randomUUID();
  if (
    !store.db.prepare("UPDATE agent_events SET claim=? WHERE id=? AND claim IS NULL").run(lease, row.id).changes
  )
    throw denied();
  return { id: Number(row.id), call, lease };
}
