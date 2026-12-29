import { z } from "zod";
import type { AgentBadge, AgentSnapshot } from "../../../../../../packages/app/src/agents";
import { inProgress } from "../../../../../../packages/app/src/agents";
import { agents } from "../../../../lib/server/agent-access";
import {
  claimDevice,
  decide,
  deviceList,
  finishDevice,
  registerDevice,
  undoEvent,
} from "../../../../lib/server/agent-commands";
import { bbChats } from "../../../../lib/server/agent-bb";
import { answer, saveAccess, deleteAccess } from "../../../../lib/server/agent-dialog";
import { drive, stopJob, progress } from "../../../../lib/server/agent-engine";
import { denied } from "../../../../lib/server/agent-notebook";
import {
  canConnect,
  canUsePrimary,
  canUseContainers,
  finishClaudeLogin,
  refreshQuota,
  connectAccount,
  disconnectAccount,
  refreshAccount,
  runtimeById,
  runtimes,
} from "../../../../lib/server/agent-runtime";
import {
  activeThreads,
  cancelThread,
  checked,
  events,
  expireWork,
  getInstructions,
  thumbnail,
  saveIdentity,
  voidIdentity,
  getThread,
  previousSettings,
  readExposures,
  resolveExposure,
  saveInstructions,
  saveProfile,
  usedProfiles,
  threads,
} from "../../../../lib/server/agent-store";
import { uuidSchema } from "../../../../lib/server/agent-tools";
import { submit, tickets } from "../../../../lib/server/agent-work";
import { publicOrigin } from "../../../../lib/server/auth";
import { api, options, readJSON, RequestError } from "../../../../lib/server/http";
import { files } from "../../../../lib/server/files";
import { notes, type Notes } from "../../../../lib/server/notes";
import { canApproveRequest, connectedClients, revokeConnection } from "../../../../lib/server/mcp-oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
const command = z.strictObject({ action: z.string().min(1).max(64), value: z.unknown().optional() });
const count = z.number().int().positive().max(500);
const threadFilter = z.strictObject({
  filter: z.enum(["all", "active", "waiting"]),
  query: z.string().max(160),
});
const eventId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const yes = (value: unknown = true) => Response.json(value);
function badge(store: Notes, session: string, raw: unknown): AgentBadge {
  const { device, register } = checked(
    z.strictObject({ device: uuidSchema, register: z.unknown().optional() }),
    raw,
  );
  if (register && registerDevice(store, session, register).id !== device) throw denied();
  const data = store.db
    .prepare(
      `SELECT COUNT(*) FILTER(WHERE status IN ('queued','running','device')) active,
    COUNT(*) FILTER (WHERE status='waiting') waiting,
    COUNT(*) FILTER (WHERE seen IS NULL OR updated>seen) unread FROM agent_threads`,
    )
    .get()!;
  const pending = readExposures(store).length;
  const lastEdit = Number(
    store.db
      .prepare(
        "SELECT MAX(id) latest FROM agent_events WHERE json_extract(payload,'$.undo') IS NOT NULL OR (json_extract(payload,'$.tool') IN ('create_folder','organize_file') AND status='done')",
      )
      .get()?.latest,
  );
  return {
    active: Number(data.active),
    waiting: Number(data.waiting) + pending,
    unread: Number(data.unread),
    commands: claimDevice(store, session, device),
    lastEdit,
  };
}
function snapshot(store: Notes, raw: unknown, canRun: boolean, userId: string): AgentSnapshot {
  const {
    selected,
    list,
    limit = 60,
    history = 60,
  } = checked(
    z.strictObject({
      selected: uuidSchema.optional(),
      list: threadFilter.optional(),
      limit: count.optional(),
      history: count.optional(),
    }),
    raw ?? {},
  );
  const current = selected && getThread(store, selected);
  if (current)
    store.db.prepare("UPDATE agent_threads SET seen=? WHERE id=?").run(current.updated, current.id);
  const rows = threads(store, limit + 1, 0, list);
  const page = rows.slice(0, limit);
  if (current) {
    const item = page.find((t) => t.id === current.id);
    if (item) item.source = current.source;
    else page.push(current);
  }
  const log = selected ? events(store, selected, undefined, history + 1) : [];
  const profiles = agents(store.db);
  return {
    identity: voidIdentity(store),
    profiles,
    usedProfiles: usedProfiles(store),
    connections: connectedClients(userId, profiles),
    threads: page,
    threadCount: Number(store.db.prepare("SELECT COUNT(*) n FROM agent_threads").get()?.n),
    moreThreads: rows.length > limit,
    moreEvents: log.length > history,
    selected,
    events: log.slice(-history),
    devices: deviceList(store),
    runtimes: runtimes(store),
    exposures: readExposures(store),
    canConnect: canRun,
    tickets: tickets(store, current ? current.ticket : undefined),
    ...getInstructions(store),
  };
}

export function POST(request: Request) {
  return api(request, async (user, auth) => {
    if (
      request.headers.get("X-Doompile-User-ID") !== user.id ||
      request.headers.get("content-type")?.split(";")[0] !== "application/json"
    )
      throw denied();
    const photo = request.headers.get("X-Doompile-Avatar") === "1";
    const { action, value } = checked(command, await readJSON(request, photo ? 6 * 1024 * 1024 : 192 * 1024));
    if (photo !== (action === "avatar")) throw denied();
    const store = notes(user.id);
    const origin = publicOrigin(request);
    const canRun = canConnect(user);
    if (["connect", "disconnect", "refresh", "status"].includes(action) && !canRun) throw denied();
    if (action === "bb") return yes(await bbChats(store, user, value));
    if (action === "progress") return yes(progress(store, checked(uuidSchema, value)));
    if (action === "files")
      return yes(
        files(user.id)
          .list()
          .filter((f) => !f.trashedAt && f.kind === "file")
          .map((f) => ({ kind: "file", id: f.id, label: f.name })),
      );
    if (action === "avatar") return yes(await thumbnail(value));
    if (action === "identity") return yes(await saveIdentity(store, value));
    if (action === "overview")
      return yes({
        identity: voidIdentity(store),
        subscriptions: runtimes(store)
          .filter((r) => r.status === "ready")
          .map(({ id, name, provider, target, quota }) => ({ id, name, provider, target, quota })),
      });
    if (action === "quota") return yes(await refreshQuota(store, user, checked(uuidSchema, value)));
    if (action === "connect") return yes(await connectAccount(store, value, user));
    if (action === "authorize") {
      await finishClaudeLogin(store, user, value);
      return yes();
    }
    if (action === "revokeMcp") {
      revokeConnection(user.id, checked(uuidSchema, value));
      return yes();
    }
    if (action === "disconnect") {
      const id = checked(uuidSchema, value);
      const old = activeThreads(store).filter((t) => t.runtime === id);
      const removal = disconnectAccount(store, id, user);
      for (const t of old) stopJob(t.id);
      await removal;
      return yes();
    }
    if (action === "status" || action === "refresh")
      return yes(await refreshAccount(store, checked(uuidSchema, value), action === "refresh", user));
    if (action === "instructions") return yes(saveInstructions(store, value));
    if (action === "versions")
      return yes(previousSettings(store, checked(z.union([uuidSchema, z.literal("global")]), value)));
    if (action === "profile") {
      const active = activeThreads(store);
      const profile = store.transaction(() => {
        const p = saveProfile(store, value);
        if (p.workspace) throw denied();
        if (p.runtime) {
          if (!canRun) throw denied();
          const account = runtimeById(store, p.runtime);
          if (
            p.enabled &&
            p.services.some((g) => g.mode !== "deny" && !account.services.some((s) => s.id === g.name))
          )
            throw new RequestError("Обнови список сервисов подключения.", 409);
        } else if (p.services.length) throw denied();
        return p;
      });
      for (const t of active) if (t.profile === profile.id) stopJob(t.id);
      return yes(profile);
    }
    if (action === "exposure") {
      resolveExposure(store, value);
      return yes();
    }
    if (action === "stop") {
      const id = checked(uuidSchema, value);
      store.transaction(() => {
        const t = getThread(store, id);
        if (!inProgress(t.status)) throw denied();
        cancelThread(store, t);
      });
      stopJob(id);
      return yes();
    }
    if (action === "undo") {
      undoEvent(store, checked(eventId, value));
      return yes();
    }
    expireWork(store);
    if (action === "badge") return yes(store.transaction(() => badge(store, auth.sessionHash, value)));
    if (action === "snapshot")
      return yes({
        ...snapshot(store, value, canRun, user.id),
        primary: canUsePrimary(user),
        isolated: canUseContainers(user),
      });
    if (action === "older") {
      const { id, before } = checked(z.strictObject({ id: uuidSchema, before: eventId }), value);
      return yes(events(store, id, before, 60));
    }
    if (action === "threads") {
      const offset = z.number().int().nonnegative();
      const page = checked(z.union([offset, z.strictObject({ offset, list: threadFilter })]), value);
      return yes(
        typeof page === "number" ? threads(store, 60, page) : threads(store, 60, page.offset, page.list),
      );
    }
    let result: unknown = true;
    if (action === "send") {
      const thread = submit(store, value, canRun, user, auth.sessionHash);
      // The first render can use the accepted events immediately, including
      // their real IDs. Don't refresh the full account on a send.
      result = { ...thread, latest: events(store, thread.id, undefined, 3) };
    } else if (action === "answer") answer(store, value, auth.sessionHash);
    else if (action === "access" || action === "deleteAccess") {
      const active = activeThreads(store);
      result = action === "access" ? saveAccess(store, user, value) : deleteAccess(store, value);
      for (const t of active) if (getThread(store, t.id).status === "stopped") stopJob(t.id);
    } else if (action === "decision") {
      const { id, accept } = checked(z.strictObject({ id: eventId, accept: z.boolean() }), value);
      if (accept && !canApproveRequest(user.id, id)) throw denied();
      decide(store, id, accept, origin, user.id);
    } else if (action === "ack") finishDevice(store, auth.sessionHash, value);
    else throw new RequestError("Неизвестная команда.");
    drive(user, origin);
    return yes(result);
  });
}
