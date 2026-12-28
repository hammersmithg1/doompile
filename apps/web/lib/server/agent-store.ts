import { randomUUID } from "node:crypto";
import { z } from "zod";
import { agents, scopeTree } from "./agent-access";
import { denied } from "./agent-notebook";
import { RequestError } from "./http";
import type { Notes } from "./notes";
import { uuidSchema } from "./agent-tools";
import {
  accessPresets,
  rights,
  type AgentEvent,
  type AgentProfile,
  type AgentStatus,
  type AgentThread,
  type ThreadFilter,
  type Exposure,
} from "../../../../packages/app/src/agents";

const mode = z.enum(["allow", "ask", "deny"]);
const name = z.string().trim().min(1).max(64);
const version = z.number().int().min(0);
const instructions = z.string().max(8000);
const actions = z.strictObject({
  read: mode,
  suggest: mode,
  create: mode,
  own: mode,
  edit: mode,
  move: mode,
  trash: mode,
  history: mode,
  media: mode,
});
const profileSchema = z.strictObject({
  id: z.union([uuidSchema, z.literal("")]),
  version,
  name,
  channel: z.enum(["mcp", "agent", "support"]),
  enabled: z.boolean(),
  expires: z.number().int().positive().nullable(),
  once: z.boolean(),
  instructions,
  skills: z.array(z.strictObject({ name, text: instructions, enabled: z.boolean() })).max(12),
  rules: z
    .array(z.strictObject({ root: z.union([uuidSchema, z.literal("*")]), tree: z.boolean(), actions }))
    .max(200),
  devices: z
    .array(
      z.strictObject({
        device: uuidSchema,
        actions: z.strictObject({
          open: mode,
          theme: mode,
          shortcut: mode,
          sync: mode,
          update: mode,
        }),
      }),
    )
    .max(30),
  services: z.array(z.strictObject({ name: z.string().min(1).max(200), mode })).max(100),
  daily: z.boolean(),
  runtime: uuidSchema.nullable(),
});
export function checked<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new RequestError("Проверь поля запроса.");
  return result.data;
}
const conflict = () => new RequestError("Настройки изменились. Обнови данные и попробуй снова.", 409);
export function getProfile(store: Notes, id: string) {
  const row = store.db.prepare("SELECT payload FROM agent_profiles WHERE id=?").get(id);
  if (!row) throw denied();
  return JSON.parse(String(row.payload)) as AgentProfile;
}
export function activeProfile(store: Notes, id: string, revision: number, job?: string) {
  const profile = getProfile(store, id);
  if (
    !profile.enabled ||
    profile.version !== revision ||
    (profile.expires !== null && profile.expires <= Date.now())
  )
    throw denied();
  if (profile.once && job) {
    const changed = store.db
      .prepare("UPDATE agent_profiles SET used_by=? WHERE id=? AND (used_by IS NULL OR used_by=?)")
      .run(job, id, job);
    if (!changed.changes) throw denied();
  }
  return profile;
}
export function getInstructions(store: Notes) {
  const row = store.db
    .prepare("SELECT payload,version FROM agent_settings WHERE key='global' ORDER BY version DESC LIMIT 1")
    .get();
  return {
    instructions: row ? (JSON.parse(String(row.payload)) as string) : "",
    instructionVersion: Number(row?.version ?? 0),
  };
}
export function saveInstructions(store: Notes, data: unknown) {
  const value = checked(z.strictObject({ instructions, version }), data);
  return store.transaction(() => {
    if (getInstructions(store).instructionVersion !== value.version) throw conflict();
    store.db
      .prepare("INSERT INTO agent_settings VALUES('global',?,?)")
      .run(value.version + 1, JSON.stringify(value.instructions));
    return getInstructions(store);
  });
}
export function previousSettings(store: Notes, key: string) {
  if (key !== "global") getProfile(store, key);
  return store.db
    .prepare("SELECT version,payload FROM agent_settings WHERE key=? ORDER BY version DESC LIMIT 20")
    .all(key)
    .map((row) => {
      const value = JSON.parse(String(row.payload));
      return {
        version: Number(row.version),
        instructions: key === "global" ? value : value.instructions,
        skills: value.skills ?? [],
      };
    });
}
export function saveProfile(store: Notes, raw: unknown) {
  const value = checked(profileSchema, raw);
  return store.transaction(() => {
    const old = value.id ? getProfile(store, value.id) : null;
    if ((old?.version ?? 0) !== value.version || (old && old.channel !== value.channel)) throw conflict();
    if (!old && agents(store.db).length >= 50) throw new RequestError("Можно создать до 50 профилей.");
    if (
      (value.channel !== "agent" && (value.devices.length || value.services.length)) ||
      (value.channel === "support" && (value.rules.length || value.daily)) ||
      (value.channel === "mcp" && (value.runtime || value.once))
    )
      throw denied();
    if (
      new Set(value.rules.map((r) => r.root)).size !== value.rules.length ||
      new Set(value.devices.map((d) => d.device)).size !== value.devices.length ||
      new Set(value.services.map((s) => s.name)).size !== value.services.length
    )
      throw conflict();
    for (const rule of value.rules) {
      if (rule.root !== "*" && !store.get(rule.root)) throw conflict();
      if (rule.root === "*" && !rule.tree) throw conflict();
      if (rule.actions.read === "deny" && Object.values(rule.actions).some((m) => m !== "deny")) throw conflict();
    }
    const profile: AgentProfile = { ...value, id: value.id || randomUUID(), version: value.version + 1 };
    const payload = JSON.stringify(profile);
    if (Buffer.byteLength(payload) > 96 * 1024) throw new RequestError("Слишком большой профиль.");
    store.db
      .prepare(
        `INSERT INTO agent_profiles(id,version,payload) VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET version=excluded.version,payload=excluded.payload,used_by=NULL`,
      )
      .run(profile.id, profile.version, payload);
    store.db.prepare("INSERT INTO agent_settings VALUES(?,?,?)").run(profile.id, profile.version, payload);
    if (old)
      for (const thread of activeThreads(store, old.id)) cancelThread(store, thread, "Права профиля изменились.");
    return profile;
  });
}
export function readExposures(store: Notes): Exposure[] {
  return store.db
    .prepare(
      `SELECT b.profile,b.note,json_extract(n.payload,'$.revision') revision,
    json_extract(p.payload,'$.name') name FROM agent_blocks b JOIN notes n ON n.id=b.note
    JOIN agent_profiles p ON p.id=b.profile WHERE json_extract(p.payload,'$.enabled') = 1
    AND json_extract(n.payload,'$.deletedAt') IS NULL AND json_extract(n.payload,'$.content.attrs.trashedAt') IS NULL LIMIT 100`,
    )
    .all() as unknown as Exposure[];
}
export function resolveExposure(store: Notes, raw: unknown) {
  const {
    profile,
    note,
    revision,
    version: expectedVersion,
    allow,
  } = checked(
    z.strictObject({ profile: uuidSchema, note: uuidSchema, revision: version, version, allow: z.boolean() }),
    raw,
  );
  return store.transaction(() => {
    const p = getProfile(store, profile);
    if (p.version !== expectedVersion || store.get(note)?.revision !== revision) throw conflict();
    const removed = store.db.prepare("DELETE FROM agent_blocks WHERE profile=? AND note=?").run(profile, note);
    if (!removed.changes) throw conflict();
    if (!allow) {
      saveProfile(store, {
        ...p,
        rules: [
          ...p.rules.filter((r) => r.root !== note),
          { root: note, tree: true, actions: accessPresets.exclude.actions },
        ],
      });
    }
  });
}

export type EventDraft = Omit<AgentEvent, "id" | "thread" | "time">;
export function getThread(store: Notes, id: string): AgentThread {
  const row = store.db.prepare("SELECT payload FROM agent_threads WHERE id=?").get(id);
  if (!row) throw new RequestError("Диалог недоступен.", 404);
  return JSON.parse(String(row.payload));
}
export function threadAccess(store: Notes, thread: AgentThread) {
  const p = activeProfile(store, thread.profile, thread.version, thread.id);
  if (p.channel !== thread.channel || (p.runtime && p.runtime !== thread.runtime)) throw denied();
  if (thread.source && p.rules.length && rights(p, scopeTree(store.db, p.id), thread.source.id).read === "deny")
    throw denied();
  if (thread.status === "stopped") throw denied();
  return p;
}
export function newThread(
  store: Notes,
  profile: AgentProfile,
  title: string,
  fields: Pick<AgentThread, "runtime" | "source" | "device" | "preview">,
  status: AgentStatus = "queued",
  id = String(randomUUID()),
) {
  const time = Date.now();
  const thread: AgentThread = {
    id,
    profile: profile.id,
    version: profile.version,
    channel: profile.channel,
    title: title.replace(/\s+/g, " ").trim().slice(0, 100),
    name: profile.name,
    status,
    created: time,
    updated: time,
    ...fields,
  };
  threadAccess(store, thread);
  store.db
    .prepare(`INSERT INTO agent_threads(id,profile,version,status,updated,payload) VALUES(?,?,?,?,?,?)`)
    .run(id, profile.id, profile.version, status, time, JSON.stringify(thread));
  return thread;
}
export function setStatus(store: Notes, thread: AgentThread, status: AgentStatus) {
  thread.status = status;
  thread.updated = Date.now();
  store.db
    .prepare("UPDATE agent_threads SET status=?,updated=?,payload=? WHERE id=?")
    .run(status, thread.updated, JSON.stringify(thread), thread.id);
}
export function addEvent(
  store: Notes,
  thread: AgentThread,
  event: EventDraft,
  operation?: unknown,
  device?: string,
) {
  const now = Date.now();
  const { status, ...payload } = event;
  const row = store.db
    .prepare(
      `INSERT INTO agent_events(thread,time,payload,status,operation,device,expires)
    VALUES(?,?,?,?,?,?,?)`,
    )
    .run(
      thread.id,
      now,
      JSON.stringify(payload),
      status ?? null,
      operation ? JSON.stringify(operation) : null,
      device ?? null,
      status === "pending" ? now + (device ? 120000 : 86400000) : null,
    );
  setStatus(store, thread, thread.status);
  return Number(row.lastInsertRowid);
}
export function events(store: Notes, id: string, before = Number.MAX_SAFE_INTEGER, limit = 120): AgentEvent[] {
  return store.db
    .prepare(
      "SELECT id,thread,time,payload,status FROM agent_events WHERE thread=? AND id<? ORDER BY id DESC LIMIT ?",
    )
    .all(id, before, limit)
    .reverse()
    .map(({ payload, ...row }) => ({ ...row, ...JSON.parse(String(payload)) }));
}
export function threads(store: Notes, limit = 80, offset = 0, criteria?: ThreadFilter): AgentThread[] {
  const normalize = (s: string) => s.toLowerCase().replace(/ё/g, "е");
  const words = normalize(criteria?.query.trim() ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const where =
    criteria?.filter === "waiting"
      ? "WHERE t.status='waiting'"
      : criteria?.filter === "active"
        ? "WHERE t.status IN ('waiting','running','device','queued')"
        : "";
  // Return the selected quote only when the owner opens that conversation.
  // Search all matching rows before paginating, including Cyrillic names.
  const rows = store.db
    .prepare(
      `
    SELECT json_remove(t.payload,'$.source') payload,t.seen,t.updated,
      substr(json_extract(n.payload,'$.title'),1,160) note,
      json_extract(a.payload,'$.name') account, k.status ticketStatus,
      (SELECT substr(json_extract(e.payload,'$.text'),1,160) FROM agent_events e
        WHERE e.thread=t.id AND json_extract(e.payload,'$.kind') IN ('tool','approval','suggestion','step','result','error')
        ORDER BY e.id DESC LIMIT 1) action
    FROM agent_threads t
    LEFT JOIN notes n ON n.id=json_extract(t.payload,'$.source.id')
    LEFT JOIN agent_runtimes a ON a.id=json_extract(t.payload,'$.runtime')
    LEFT JOIN agent_tickets k ON k.id=json_extract(t.payload,'$.ticket')
    ${where}
    ORDER BY t.updated DESC,t.rowid DESC`,
    )
    .iterate();
  const list: AgentThread[] = [];
  for (const row of rows) {
    const thread = JSON.parse(String(row.payload)) as AgentThread;
    if (words.length) {
      const label = normalize(
        [
          thread.title,
          thread.name,
          thread.channel,
          thread.ticket && "№" + thread.ticket,
          row.note,
          row.account,
          row.action,
        ].join(" "),
      );
      if (!words.every((word) => label.includes(word))) continue;
    }
    if (offset > 0) {
      offset--;
      continue;
    }
    thread.unread = !row.seen || Number(row.seen) < Number(row.updated);
    thread.summary = {
      note: row.note ? String(row.note) : undefined,
      account: row.account ? String(row.account) : undefined,
      action: row.action ? String(row.action) : undefined,
      ticketStatus: row.ticketStatus ? String(row.ticketStatus) : undefined,
    };
    list.push(thread);
    if (list.length >= limit) break;
  }
  return list;
}
export function activeThreads(store: Notes, profile?: string): AgentThread[] {
  return store.db
    .prepare(
      `SELECT payload FROM agent_threads WHERE status IN ('queued','running','device','waiting')
    AND (? IS NULL OR profile=?) ORDER BY updated`,
    )
    .all(profile ?? null, profile ?? null)
    .map((row) => JSON.parse(String(row.payload)));
}
export function cancelThread(
  store: Notes,
  thread: AgentThread,
  reason = "Остановлено владельцем.",
  status: AgentStatus = "stopped",
) {
  store.db
    .prepare("UPDATE agent_events SET status='cancelled' WHERE thread=? AND status='pending'")
    .run(thread.id);
  store.db.prepare("UPDATE agent_threads SET lease=NULL,expires=NULL WHERE id=?").run(thread.id);
  setStatus(store, thread, status);
  addEvent(store, thread, { kind: status === "failed" ? "error" : "step", text: reason });
}
export function expireWork(store: Notes) {
  for (const thread of activeThreads(store)) {
    try {
      threadAccess(store, thread);
    } catch {
      cancelThread(store, thread, "Срок доступа истёк.");
      continue;
    }
    if (
      store.db
        .prepare("SELECT 1 FROM agent_events WHERE thread=? AND status='pending' AND expires<=?")
        .get(thread.id, Date.now())
    ) {
      cancelThread(
        store,
        thread,
        thread.status === "device" ? "Устройство не подтвердило команду." : "Время подтверждения истекло.",
        "failed",
      );
    } else if (
      thread.status === "running" &&
      store.db.prepare("SELECT 1 FROM agent_threads WHERE id=? AND expires<=?").get(thread.id, Date.now())
    ) {
      // A crashed tool can have external effects. Never silently replay.
      cancelThread(
        store,
        thread,
        "Исполнение прервалось. Проверь последние действия до повторного запуска.",
        "failed",
      );
    }
  }
}
