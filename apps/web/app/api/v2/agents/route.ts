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
import { drive, stopJob } from "../../../../lib/server/agent-engine";
import { denied } from "../../../../lib/server/agent-notebook";
import {
  canConnect,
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
  getThread,
  previousSettings,
  readExposures,
  resolveExposure,
  saveInstructions,
  saveProfile,
  threads,
} from "../../../../lib/server/agent-store";
import { uuidSchema } from "../../../../lib/server/agent-tools";
import { submit, tickets } from "../../../../lib/server/agent-work";
import { publicOrigin } from "../../../../lib/server/auth";
import { api, options, readJSON, RequestError } from "../../../../lib/server/http";
import { notes, type Notes } from "../../../../lib/server/notes";
import { canApproveRequest, connectedClients, revokeConnection } from "../../../../lib/server/mcp-oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const OPTIONS = options;
const command = z.strictObject({ action: z.string().min(1).max(64), value: z.unknown().optional() });
const count = z.number().int().positive().max(500);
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
      .prepare("SELECT MAX(id) latest FROM agent_events WHERE json_extract(payload,'$.undo') IS NOT NULL")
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
    limit = 60,
    history = 60,
  } = checked(
    z.strictObject({
      selected: uuidSchema.optional(),
      limit: count.optional(),
      history: count.optional(),
    }),
    raw ?? {},
  );
  const current = selected && getThread(store, selected);
  if (current) store.db.prepare("UPDATE agent_threads SET seen=? WHERE id=?").run(current.updated, current.id);
  const rows = threads(store, limit + 1);
  const page = rows.slice(0, limit);
  if (current && !page.some((t) => t.id === current.id)) page.push(current);
  const log = selected ? events(store, selected, undefined, history + 1) : [];
  const profiles = agents(store.db);
  return {
    profiles,
    connections: connectedClients(userId, profiles),
    threads: page,
    moreThreads: rows.length > limit,
    moreEvents: log.length > history,
    selected,
    events: log.slice(-history),
    devices: deviceList(store),
    runtimes: runtimes(store),
    exposures: readExposures(store),
    canConnect: canRun,
    tickets: tickets(store),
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
    const { action, value } = checked(command, await readJSON(request, 192 * 1024));
    const store = notes(user.id);
    const origin = publicOrigin(request);
    const canRun = canConnect(user);
    if (["connect", "disconnect", "refresh", "status"].includes(action) && !canRun) throw denied();
    if (action === "connect") return yes(await connectAccount(store, value));
    if (action === "revokeMcp") {
      revokeConnection(user.id, checked(uuidSchema, value));
      return yes();
    }
    if (action === "disconnect") {
      const id = checked(uuidSchema, value);
      const old = activeThreads(store).filter((t) => t.runtime === id);
      const removal = disconnectAccount(store, id);
      for (const t of old) stopJob(t.id);
      await removal;
      return yes();
    }
    if (action === "status" || action === "refresh")
      return yes(await refreshAccount(store, checked(uuidSchema, value), action === "refresh"));
    if (action === "instructions") return yes(saveInstructions(store, value));
    if (action === "versions")
      return yes(previousSettings(store, checked(z.union([uuidSchema, z.literal("global")]), value)));
    if (action === "profile") {
      const active = activeThreads(store);
      const profile = store.transaction(() => {
        const p = saveProfile(store, value);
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
    if (action === "snapshot") return yes(snapshot(store, value, canRun, user.id));
    if (action === "older") {
      const { id, before } = checked(z.strictObject({ id: uuidSchema, before: eventId }), value);
      return yes(events(store, id, before, 60));
    }
    if (action === "threads") return yes(threads(store, 60, checked(z.number().int().nonnegative(), value)));
    let result: unknown = true;
    if (action === "send") result = submit(store, value, canRun);
    else if (action === "decision") {
      const { id, accept } = checked(z.strictObject({ id: eventId, accept: z.boolean() }), value);
      if (accept && !canApproveRequest(user.id, id)) throw denied();
      decide(store, id, accept, origin);
    } else if (action === "ack") finishDevice(store, auth.sessionHash, value);
    else throw new RequestError("Неизвестная команда.");
    drive(user, origin);
    return yes(result);
  });
}
