import { z } from "zod";
import {
  type AgentProfile,
  type AgentThread,
  type ScreenView,
  rights,
  viewPages,
  sectionNames,
} from "../../../../packages/app/src/agents";
import { screenTitle } from "../../../../packages/app/src/agent-policy";
import { dailyNoteId, validDateKey } from "../../../../packages/app/src/daily";
import { library, planTasks } from "../../../../packages/app/src/library";
import { agendaIndex } from "../../../../packages/app/src/agenda";
import { shortcutCommands } from "../../../../packages/editor/src/workspace-shortcuts";
import { scopeTree, scopeNode } from "./agent-access";
import { drivePage, ownerDrive } from "./agent-drive";
import { denied, planNotebook } from "./agent-notebook";
import { projectNote } from "./agent-text";
import { uuidSchema } from "./agent-tools";
import type { Notes } from "./notes";

const ids = z.array(uuidSchema).max(120);
const day = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine(validDateKey);
// A screen is a short cursor into the owner's data, never the DOM, editor
// contents, login fields, or raw settings. Resolve its IDs anew for every call.
export const viewSchema = z.strictObject({
  page: z.enum(viewPages),
  date: day,
  today: day.optional(),
  section: z.enum(sectionNames).optional(),
  note: uuidSchema.optional(),
  historical: uuidSchema.optional(),
  compare: z.boolean().optional(),
  folder: uuidSchema.optional(),
  selected: ids.optional(),
  rows: ids.optional(),
  tasks: z
    .array(
      z.strictObject({
        id: uuidSchema,
        path: z
          .string()
          .regex(/^(?:\d+(?:\.\d+)*)?$/)
          .max(180),
      }),
    )
    .max(120)
    .optional(),
  meetings: ids.optional(),
  tabs: ids.optional(),
  query: z.string().max(160).optional(),
  filter: z.string().max(100).optional(),
  theme: z.enum(["light", "dark", "system"]).optional(),
  dark: z.boolean().optional(),
  keys: z.partialRecord(z.enum(shortcutCommands), z.string().regex(/^[A-Za-z]$/)).optional(),
});
export function bindDevice(store: Notes, device?: string, session?: string) {
  if (
    !device ||
    !session ||
    !store.db.prepare("SELECT 1 FROM agent_devices WHERE id=? AND session=?").get(device, session)
  )
    throw denied();
  return device;
}
export function attachView(store: Notes, thread: AgentThread, view?: ScreenView) {
  if (!view) {
    delete thread.screenDevice;
    store.db.prepare("DELETE FROM agent_views WHERE thread=?").run(thread.id);
    return;
  }
  if (
    thread.channel !== "agent" ||
    thread.preview ||
    !thread.screenDevice ||
    thread.device !== thread.screenDevice
  )
    throw denied();
  store.db.prepare("INSERT OR REPLACE INTO agent_views VALUES(?,?)").run(thread.id, JSON.stringify(view));
}
export function attachedView(store: Notes, thread: AgentThread): ScreenView | undefined {
  if (
    thread.channel !== "agent" ||
    thread.preview ||
    !thread.screenDevice ||
    thread.screenDevice !== thread.device
  )
    return;
  const row = store.db.prepare("SELECT payload FROM agent_views WHERE thread=?").get(thread.id);
  if (row) return viewSchema.parse(JSON.parse(String(row.payload)));
}
export function viewHeading(store: Notes, p: AgentProfile, view: ScreenView) {
  if (view.note && view.page === "note") {
    const tree = scopeTree(store.db, p.id);
    const note = rights(p, tree, view.note).read === "allow" && store.get(view.note);
    if (note)
      return (
        projectNote(note, (id) => rights(p, tree, id).read === "allow", "deny").title.slice(0, 120) ||
        "Без названия"
      );
  }
  return screenTitle(view);
}

export function projectView(
  store: Notes,
  p: AgentProfile,
  view: ScreenView,
  origin: string,
  owner?: string,
  offset = 0,
) {
  if (p.channel !== "agent") throw denied();
  const tree = scopeTree(store.db, p.id);
  const grant = (id: string) => rights(p, tree, id);
  const visible = (id: string) => grant(id).read === "allow";
  const cache = new Map<string, ReturnType<typeof projectNote>>();
  const read = (id: string) => {
    if (!visible(id)) return;
    if (!cache.has(id)) {
      const n = store.get(id);
      if (!n) return;
      cache.set(id, projectNote(n, visible, grant(id).media));
    }
    return cache.get(id)!;
  };
  const brief = (id: string) => {
    const n = read(id);
    return n
      ? {
          id,
          title: n.title.slice(0, 200),
          revision: n.revision,
          status: n.status,
          deadline: n.deadline,
          meeting: n.meeting,
          day: n.day,
        }
      : undefined;
  };
  const page = (ids: string[]) => ids.filter(visible).slice(offset, offset + 20);
  const document = (id: string) => {
    const n = read(id);
    if (!n) return;
    const url = origin + "/notes/" + id;
    return {
      ...brief(id),
      url,
      text: n.text.slice(0, 12000),
      truncated: n.text.length > 12000,
      tasks: n.tasks.slice(0, 12),
      properties: n.properties
        .slice(0, 12)
        .map((f) => ({ ...f, value: typeof f.value === "string" ? f.value.slice(0, 230) : f.value })),
      files: n.attachments.slice(0, 12),
      links: n.links.slice(0, 20),
    };
  };
  const common = {
    page: view.page,
    label: screenTitle(view),
    date: view.date,
    today: view.today,
    tabs: view.tabs?.filter(visible).slice(0, 12).map(brief),
  };
  if (view.page === "history" && view.note) {
    const id = view.note;
    if (!visible(id) || grant(id).history !== "allow") return { ...common, needsAccess: "history" };
    const readHistory = (versionId?: string) =>
      planNotebook(store, p, { name: "note_history", args: { id, versionId } }, origin).run().data;
    const versions = readHistory();
    try {
      const historical = view.historical ? readHistory(view.historical) : undefined;
      return {
        ...common,
        versions,
        current: view.compare || !view.historical ? document(id) : undefined,
        historical,
        compare: view.compare,
      };
    } catch {
      // A device-only version may not exist on this server. Don't silently
      // substitute today's note for the version shown in the editor.
      return { ...common, unavailable: "Нет доступа к этой версии на сервере." };
    }
  }
  if (view.page === "activity" && view.note) {
    const id = view.note;
    if (!visible(id)) return { ...common, needsAccess: "read" };
    const note = document(id);
    return {
      ...common,
      note,
      activity: note?.status
        ? planNotebook(store, p, { name: "read_task_activity", args: { id, offset } }, origin).run().data
        : undefined,
    };
  }
  if (view.page === "trash") {
    // Only the visible titles. Never include a discarded note body or
    // reconstruct missing ancestors to expand a branch's scope.
    const rows = (view.rows ?? []).flatMap((id) => {
      const note = store.get(id);
      if (
        !note ||
        !note.content.attrs?.trashedAt ||
        note.deletedAt ||
        store.db.prepare("SELECT 1 FROM agent_blocks WHERE profile=? AND note=?").get(p.id, id)
      )
        return [];
      const access = rights(p, new Map(tree).set(id, scopeNode(note)), id);
      if (access.read !== "allow" || access.trash === "deny") return [];
      return [
        {
          title: projectNote(note, visible, "deny").title.slice(0, 200),
          trashedAt: note.content.attrs.trashedAt,
        },
      ];
    });
    return {
      ...common,
      rows: rows.slice(offset, offset + 20),
      nextOffset: offset + 20 < rows.length ? offset + 20 : undefined,
      needsAccess: rows.length !== (view.rows?.length ?? 0) ? "trash" : undefined,
    };
  }
  if (view.page === "profile") {
    const app = p.workspace?.app;
    return {
      ...common,
      section: view.section,
      ...(app && (app.open === "allow" || app.theme === "allow")
        ? { theme: view.theme, dark: view.dark }
        : { needsAccess: "app" }),
      shortcuts: app?.shortcut === "allow" ? view.keys : undefined,
    };
  }
  if (view.page === "files") {
    if (!p.workspace?.files.read || !owner) return { ...common, needsAccess: "files" };
    const items = ownerDrive(store, owner)
      .list()
      .filter((f) => !!f.trashedAt === (view.filter === "trash"));
    const byId = new Map(items.map((row) => [row.id, row]));
    const folder = view.folder ? byId.get(view.folder) : null;
    const rows =
      view.rows?.flatMap((id) => byId.get(id) ?? []) ??
      items.filter((f) => f.parentId === (view.folder ?? null));
    return {
      ...common,
      folder,
      query: view.query,
      filter: view.filter,
      selected: view.selected?.slice(0, 20).flatMap((id) => byId.get(id) ?? []),
      ...drivePage(rows, offset),
    };
  }
  const taskRows = (items: NonNullable<ScreenView["tasks"]>) => {
    const tasks = items.filter((t) => visible(t.id));
    return {
      tasks: tasks.slice(offset, offset + 20).flatMap(({ id, path }) => {
        const note = read(id);
        if (!note) return [];
        const row = path
          ? note.tasks.find((t) => t.item === path)
          : { text: note.title.slice(0, 500), status: note.status, deadline: note.deadline };
        return row ? [{ ...row, id, revision: note.revision }] : [];
      }),
      nextOffset: tasks.length > offset + 20 ? offset + 20 : undefined,
    };
  };
  if (view.page === "daily" || view.page === "calendar") {
    const id = dailyNoteId(view.date);
    const canRead =
      p.daily &&
      (p.workspace ? p.workspace.daily.read === "allow" : p.rules.some((r) => r.actions.read === "allow"));
    const daily = canRead ? document(id) : undefined;
    let { tasks, meetings } = view;
    if ((!tasks || !meetings) && (canRead || p.rules.some((r) => r.actions.read === "allow"))) {
      // A direct read_day uses the same grouping and recurrence logic as Daily.
      const notes = store.list().filter((n) => visible(n.id));
      tasks ??= planTasks(library(notes).tasks, view.date, id, view.today ?? "").map((t) => ({
        id: t.noteId,
        path: t.path,
      }));
      meetings ??= agendaIndex(notes)
        .on(view.date)
        .map((e) => e.note.id);
    }
    const plan = taskRows(tasks ?? []);
    const readable = meetings?.filter(visible) ?? [];
    return {
      ...common,
      daily,
      needsAccess: !canRead || (!daily && store.get(id)) ? "daily" : undefined,
      ...plan,
      meetings: page(readable).map(brief),
      nextOffset: readable.length > offset + 20 ? offset + 20 : plan.nextOffset,
    };
  }
  const allowed = p.rules.some((r) => r.actions.read === "allow") || p.workspace?.daily.read === "allow";
  if (view.page === "tasks" || (view.tasks && view.filter === "tasks")) {
    const tasks = view.tasks ?? [];
    return {
      ...common,
      ...taskRows(tasks),
      filter: allowed ? view.filter : undefined,
      query: allowed ? view.query : undefined,
      needsAccess: !allowed || tasks.some((t) => !visible(t.id)) ? "read" : undefined,
    };
  }
  const ids = view.rows?.filter(visible) ?? [];
  const note = view.note && document(view.note);
  return {
    ...common,
    query: allowed ? view.query : undefined,
    filter: allowed ? view.filter : undefined,
    note,
    rows: page(ids).map(brief),
    nextOffset: ids.length > offset + 20 ? offset + 20 : undefined,
    needsAccess:
      (view.note && !note) || ids.length !== (view.rows?.length ?? 0) || (!allowed && view.page !== "start")
        ? "read"
        : undefined,
  };
}
