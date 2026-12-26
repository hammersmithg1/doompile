import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const messages = {
  claimed: "Заявку взяли в работу.",
  needs_info: "Для проверки нужны подробности.",
  testing: "Исправление на проверке.",
  released: "Исправление выпущено.",
  queued: "Заявка возвращена в очередь.",
};
const transitions = {
  queued: ["claimed"],
  claimed: ["testing", "needs_info", "queued"],
  testing: ["released", "claimed"],
  needs_info: ["claimed", "queued"],
  released: [],
};
function entries(db, ref, action, release) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_tickets'").get()) return [];
  const tickets = db
    .prepare(
      `SELECT t.id,t.thread,t.status,t.release,a.updated,
    json_extract(a.payload,'$.created') created FROM agent_tickets t JOIN agent_threads a ON a.id=t.thread
    WHERE (? IS NULL OR t.thread=?) AND (? IS NOT NULL OR t.status <> 'released') ORDER BY a.updated LIMIT 500`,
    )
    .all(ref, ref, ref);
  return tickets.map(({ id, ...ticket }) => {
    if (!ref) return ticket;
    // Never select notes, profiles, other conversations, connector results
    // or authentication records. Only explicit reports enter the queue.
    const threads = db
      .prepare(
        `SELECT id,payload FROM agent_threads WHERE json_extract(payload,'$.ticket')=?
      AND json_extract(payload,'$.channel')='support'`,
      )
      .all(id);
    if (!threads.some((t) => t.id === ref)) throw Error("missing");
    if (action === "show") {
      const reports = threads.flatMap((t) =>
        db
          .prepare(
            `SELECT time,json_extract(payload,'$.kind') kind,
        json_extract(payload,'$.text') text,json_extract(payload,'$.detail') diagnostic FROM agent_events
        WHERE thread=? AND json_extract(payload,'$.kind') IN ('user','assistant','ticket') ORDER BY time LIMIT 300`,
          )
          .all(t.id),
      );
      return { ...ticket, reports: reports.sort((a, b) => a.time - b.time) };
    }
    if (!transitions[ticket.status]?.includes(action)) throw Error("conflict");
    const timestamp = Date.now();
    const released = action === "released" ? release : null;
    const updated = db
      .prepare("UPDATE agent_tickets SET status=?,release=? WHERE thread=? AND status=?")
      .run(action, released, ref, ticket.status);
    if (updated.changes !== 1) throw Error("conflict");
    for (const t of threads) {
      const payload = JSON.stringify({
        kind: "ticket",
        text: messages[action],
        ...(released ? { detail: released } : {}),
      });
      db.prepare("INSERT INTO agent_events(thread,time,payload) VALUES(?,?,?)").run(t.id, timestamp, payload);
      db.prepare("UPDATE agent_threads SET updated=?,payload=json_set(payload,'$.updated',?) WHERE id=?").run(
        timestamp,
        timestamp,
        t.id,
      );
    }
    return { ...ticket, status: action, release: released, updated: timestamp };
  });
}
/**
 * @param {string} data
 * @param {string} [action]
 * @param {string|null} [ref]
 * @param {string|null} [release]
 * @param {string|null} [live]
 */
export function repair(data, action = "list", ref = null, release = null, live = null) {
  if (
    !data ||
    !["list", "show", ...Object.keys(messages)].includes(action) ||
    (action === "list" ? ref !== null : !uuid.test(ref)) ||
    (action === "released" && (!release || release !== live || !/^[a-z0-9-]{7,120}$/.test(release)))
  )
    throw Error("invalid");
  const directory = join(data, "users");
  const result = [];
  const writing = !["list", "show"].includes(action);
  if (existsSync(directory))
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (!item.isDirectory() || !uuid.test(item.name)) continue;
      const file = join(directory, item.name, "notes.sqlite");
      if (!existsSync(file)) continue;
      const db = new DatabaseSync(file, { readOnly: !writing });
      try {
        db.exec("PRAGMA busy_timeout=5000");
        if (writing) db.exec("BEGIN IMMEDIATE");
        result.push(...entries(db, ref, action, release));
        if (writing) db.exec("COMMIT");
      } finally {
        db.close();
      }
      if (ref && result.length) break;
    }
  if (ref && !result.length) throw Error("missing");
  return result.sort((a, b) => a.created - b.created);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , action, ref, release] = process.argv;
    const result = repair(process.env.DOOMPILE_DATA_DIR, action, ref, release, process.env.DOOMPILE_RELEASE);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (e) {
    const errors = {
      invalid: "Use list | show/claimed/needs_info/testing/queued <thread> | released <thread> <current-release>",
      missing: "Ticket unavailable.",
      conflict: "Ticket status has changed or transition is not allowed.",
    };
    console.error(errors[e.message] || "Queue unavailable.");
    process.exitCode = 1;
  }
}
