import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import {
  dailyNoteDate,
  dailyNoteId,
  emptyDailyDocument,
  noteParentId,
  quickCaptureNode,
} from "../../../../packages/app/src/daily";
import { planMove } from "../../../../packages/app/src/note-order";
import { activity, withActivity } from "../../../../packages/app/src/activity";
import { isTaskNote, taskStatus } from "../../../../packages/app/src/task-pages";
import { planAttrs } from "../../../../packages/app/src/agenda";
import { noteProperties, propertyNameKey } from "../../../../packages/app/src/properties";
import { inTrash } from "../../../../packages/app/src/trash";
import {
  rights,
  widened,
  type AgentProfile,
  type Anchor,
  type Mode,
  type ScopeNode,
} from "../../../../packages/app/src/agents";
import { noteDocument } from "../../../../packages/editor/src/content";
import { RequestError } from "./http";
import { parseNote, type Notes, type Note } from "./notes";
import { scopeTree, scopeNode, agents, voidIdentity } from "./agent-access";
import { versionKey } from "../../../../packages/app/src/merge";
import { search } from "./agent-search";
import { hash } from "./identity";
import { bodyBlocks, projectActivity, projectNote, replaceQuote, stale } from "./agent-text";
import { type Invocation, notebookTools } from "./agent-tools";

export const denied = () => new RequestError("Это действие недоступно с выбранными правами.", 403);
const missing = () => new RequestError("Заметка недоступна.", 404);
export function requireModes(...modes: Mode[]): Mode {
  if (modes.includes("deny")) throw denied();
  return modes.includes("ask") ? "ask" : "allow";
}
const best = (a: Mode, b: Mode): Mode =>
  [a, b].includes("allow") ? "allow" : [a, b].includes("ask") ? "ask" : "deny";
export type Change = { note: string; before: number; after: number };
export type ToolPlan = {
  mode: Mode;
  text: string;
  detail?: string;
  before?: string;
  after?: string;
  noteId?: string;
  recipients?: string[];
  // Bind approvals to all pages that could affect this operation.
  snapshot?: string;
  // Execute synchronously within the caller's notebook transaction.
  run: () => { data: unknown; changes?: Change[] };
};
const visibleNote = (note?: Note | null): note is Note => !!note && !note.deletedAt && !inTrash(note);
export function descendant(tree: Map<string, ScopeNode>, id: string, root: string) {
  const seen = new Set([id]);
  for (const key of seen) {
    if (key === root) return true;
    const node = tree.get(key);
    if (node?.parentId) seen.add(node.parentId);
    if (node?.taskSourceId) seen.add(node.taskSourceId);
  }
  return false;
}
function taskPatch(note: Note, item: string, status: string, deadline: string | null | undefined) {
  const body = structuredClone(note.content);
  let current: JSONContent | undefined = body;
  for (const index of item.split(".")) current = current?.content?.[Number(index)];
  if (current?.type !== "taskItem") throw stale();
  if (current.attrs?.checkOnly && (status === "doing" || deadline != null))
    throw new RequestError("Пункт чек-листа поддерживает только отметку выполнения.");
  current.attrs = {
    ...current.attrs,
    checked: status === "done",
    inProgress: status === "doing",
    ...(deadline !== undefined ? { dueDate: deadline } : {}),
  };
  return { ...note, content: body };
}
function withAttrs(note: Note, attrs: Record<string, unknown>) {
  return { ...note, content: { ...note.content, attrs: { ...note.content.attrs, ...attrs } } };
}
const authorName = (store: Notes, profile: AgentProfile) =>
  profile.channel === "agent" ? voidIdentity(store).name : profile.name;

export function commitEdit(store: Notes, profile: AgentProfile, change: Note): Change {
  const incoming = parseNote({ ...change, updatedAt: new Date().toISOString() }, change.id);
  if (Buffer.byteLength(JSON.stringify(incoming)) > 2 * 1024 * 1024)
    throw new RequestError("Превышен размер документа.", 413);
  const old = store.get(change.id);
  if ((old?.revision ?? 0) !== change.revision) throw stale();
  const saved = store.save(incoming, change.revision).note;
  if (!old) store.db.prepare("INSERT INTO agent_owners VALUES(?,?)").run(change.id, profile.id);
  if (saved.revision !== change.revision)
    store.db
      .prepare("INSERT INTO agent_edits VALUES(?,?,?,?,?)")
      .run(change.id, saved.revision, profile.id, authorName(store, profile), hash(versionKey(saved)));
  return { note: change.id, before: change.revision, after: saved.revision };
}
export function planNotebook(
  store: Notes,
  profile: AgentProfile,
  call: Invocation,
  origin: string,
  source?: Anchor,
): ToolPlan {
  const tree = scopeTree(store.db, profile.id);
  const grants = new Map<string, ReturnType<typeof rights>>();
  const access = (id: string) => {
    if (!grants.has(id)) grants.set(id, rights(profile, tree, id));
    return grants.get(id)!;
  };
  const canSee = (id: string) => access(id).read === "allow";
  const get = (id: string) => {
    if (access(id).read === "deny") throw missing();
    const note = store.get(id);
    if (!visibleNote(note)) throw missing();
    return note;
  };
  const url = (id: string) => origin + "/notes/" + id;
  const read = (note: Note) => ({
    ...projectNote(note, canSee, access(note.id).media),
    url: url(note.id),
  });
  const owns = (id: string) =>
    store.db.prepare("SELECT profile FROM agent_owners WHERE note=?").get(id)?.profile === profile.id;
  const edit = (id: string) => {
    const allowed = access(id);
    return requireModes(allowed.read, owns(id) ? best(allowed.edit, allowed.own) : allowed.edit);
  };
  const blank = (id = String(randomUUID())): Note => {
    const now = new Date().toISOString();
    return {
      id,
      createdAt: now,
      updatedAt: now,
      title: "",
      content: { type: "doc" },
      revision: 0,
      preview: "",
      deletedAt: null,
    };
  };
  const text = Object.hasOwn(notebookTools, call.name)
    ? notebookTools[call.name as keyof typeof notebookTools].label
    : "Правка выделения";
  function write(mode: Mode, note: Note, detail?: string, others: Note[] = []): ToolPlan {
    return {
      mode,
      text,
      noteId: note.revision ? note.id : undefined,
      detail,
      snapshot: others.length ? hash(JSON.stringify(others.map((n) => [n.id, n.revision]))) : undefined,
      run: () => {
        const changes = [note, ...others].map((item) => commitEdit(store, profile, item));
        return {
          data:
            profile.workspace &&
            ((call.name === "daily_capture" && profile.workspace.daily.read === "deny") ||
              (call.name === "create_note" &&
                !call.args.parentId &&
                profile.rules.some((r) => r.root === "*" && r.actions.read === "deny")))
              ? { saved: true }
              : { id: note.id, revision: changes[0].after, url: url(note.id) },
          changes: changes.filter((c) => c.before !== c.after),
        };
      },
    };
  }
  if (call.name === "search" || call.name === "list_notes" || call.name === "backlinks") {
    const root =
      call.name === "list_notes"
        ? call.args.parentId
        : call.name === "backlinks"
          ? call.args.id
          : call.args.root;
    if (root && access(root).read === "deny") throw missing();
    const hasReviewed =
      profile.rules.some((r) => r.actions.read === "ask") || profile.workspace?.daily.read === "ask";
    const review =
      hasReviewed &&
      (call.args.withApproval ||
        (!!root && !canSee(root)) ||
        !profile.rules.some((r) => r.actions.read === "allow"));
    const visible = review ? (id: string) => access(id).read !== "deny" : canSee;
    const query = call.name === "search" ? call.args : undefined;
    const description = [
      query ? (query.query ? "Поиск · " + query.query : "Недавние заметки") : undefined,
      query?.kind,
      query?.since,
      query?.until,
      review
        ? "Включая ветки с подтверждением. До " + (query?.limit ?? (query ? 15 : 40)) + " фрагментов."
        : undefined,
      call.args.offset ? "Пропустить · " + call.args.offset : undefined,
    ]
      .filter(Boolean)
      .join("\n");
    return {
      mode: review ? "ask" : "allow",
      text,
      noteId: root,
      detail: description || undefined,
      snapshot: review
        ? hash(JSON.stringify([...tree.values()].filter((n) => visible(n.id)).map((n) => [n.id, n.revision])))
        : undefined,
      run: () => {
        const media = (id: string) => access(id).media;
        const result = search(store.db, profile, tree, visible, media, call, root, origin);
        return hasReviewed && !review ? { data: { ...result.data, withApprovalAvailable: true } } : result;
      },
    };
  }
  if (call.name === "fetch") {
    const { id, offset = 0, length = 12000 } = call.args;
    const note = get(id);
    return {
      mode: requireModes(access(id).read),
      text,
      noteId: id,
      run: () => {
        const view = read(note);
        return {
          data: {
            ...view,
            text: view.text.slice(offset, offset + length),
            next: offset + length < view.text.length ? offset + length : null,
          },
        };
      },
    };
  }
  if (call.name === "note_history") {
    const { id, versionId, before } = call.args;
    get(id);
    return {
      mode: requireModes(access(id).read, access(id).history),
      text,
      noteId: id,
      run: () => {
        if (versionId) {
          const old = store.version(id, versionId).note;
          const atVersion = new Map(tree).set(id, scopeNode(old));
          if (rights(profile, atVersion, id).history !== access(id).history || !visibleNote(old))
            throw missing();
          const view = read(old);
          return { data: { ...view, text: view.text.slice(0, 32000) } };
        }
        const page = store.history(id, before);
        return {
          data: {
            versions: page.versions.map((v) => ({ id: v.id, recordedAt: v.recordedAt, current: v.current })),
            before: page.before,
          },
        };
      },
    };
  }
  if (call.name === "read_task_activity") {
    const { id, offset = 0 } = call.args;
    const note = get(id);
    if (!isTaskNote(note)) throw missing();
    return {
      mode: requireModes(access(id).read),
      text,
      noteId: id,
      detail: "До 5 записей, начиная с " + (offset + 1) + "-й от конца.",
      run: () => ({ data: projectActivity(note, canSee, access(id).media, offset) }),
    };
  }
  if (call.name === "read_attachment") {
    const { id, asset, offset = 0 } = call.args;
    const note = get(id);
    const mode = requireModes(access(id).read, access(id).media);
    const attached = read(note).attachments.some((f) => f.id === asset);
    const inActivity =
      isTaskNote(note) &&
      activity(note.content).some(
        (entry) => entry.kind !== "status" && entry.files?.some((file) => file.fileId === asset),
      );
    if (!attached && !inActivity) throw missing();
    return { mode, text, noteId: id, run: () => ({ data: { asset, offset } }) };
  }
  if (call.name === "create_note") {
    const { title, parentId, body, status, deadline } = call.args;
    if (parentId) get(parentId);
    const note = blank();
    note.content = {
      type: "doc",
      attrs: {
        editorVersion: 2,
        ...(parentId ? { parentId } : {}),
        ...(status || deadline ? { taskStatus: status ?? "todo", taskDeadline: deadline ?? null } : {}),
      },
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] },
        ...bodyBlocks(body ?? "", canSee),
      ],
    };
    const inherited = rights(profile, new Map(tree).set(note.id, scopeNode(note)), note.id);
    // A create-only grant never permits probing existing parents or notes.
    const blind = !parentId && profile.workspace && profile.rules.find((r) => r.root === "*")?.actions;
    const mode =
      blind && blind.read === "deny"
        ? requireModes(blind.create)
        : requireModes(
            inherited.read,
            inherited.create,
            ...(parentId ? [access(parentId).read, access(parentId).create] : []),
          );
    return write(
      mode,
      note,
      [
        parentId ? "Вложить в «" + get(parentId).title + "»" : "Корень библиотеки",
        title,
        body,
        status && "Задача · " + status,
        deadline,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  if (call.name === "daily_capture") {
    const { date, text } = call.args;
    const id = dailyNoteId(date);
    const existing = store.get(id);
    if (existing && (!visibleNote(existing) || dailyNoteDate(existing) !== date)) throw missing();
    const note = existing ?? { ...blank(id), content: emptyDailyDocument(date) };
    const scope = existing ? access(id) : rights(profile, new Map(tree).set(id, scopeNode(note)), id);
    return write(
      requireModes(profile.workspace && scope.read === "deny" ? "allow" : scope.read, scope.create),
      {
        ...note,
        content: {
          ...note.content,
          content: [
            ...(note.content.content ?? []),
            quickCaptureNode(randomUUID(), text, new Date().toISOString()),
          ],
        },
      },
      date + "\n" + text,
    );
  }
  if (call.name === "edit_selection") {
    if (!source || profile.channel !== "agent") throw denied();
    const note = store.get(source.id);
    if (!visibleNote(note)) throw missing();
    const allowed = access(note.id);
    const explicit = !!profile.workspace || profile.rules.length !== 0;
    if (explicit && (allowed.read === "deny" || (allowed.suggest === "deny" && allowed.edit === "deny")))
      throw denied();
    const suggestion = explicit && allowed.read === "allow" && allowed.edit === "allow" ? "allow" : "ask";
    // A changed revision may still contain the quote at a different position.
    // Rebase only unambiguous text and require a fresh decision in that case.
    const changed = note.revision !== source.revision;
    const draft = replaceQuote(
      note,
      source.text,
      call.args.replacement,
      undefined,
      changed ? undefined : source.from,
    );
    return {
      ...write(changed ? "ask" : suggestion, draft),
      before: source.text,
      after: call.args.replacement,
    };
  }
  if (!("id" in call.args && "revision" in call.args)) throw denied();
  const note = get(call.args.id);
  const allowed = access(note.id);
  if (note.revision !== call.args.revision) throw stale();
  switch (call.name) {
    case "append_note": {
      const content = noteDocument(note);
      return write(
        edit(note.id),
        {
          ...note,
          content: {
            ...content,
            content: [...(content.content ?? []), ...bodyBlocks(call.args.body, canSee)],
          },
        },
        call.args.body,
      );
    }
    case "suggest_edit":
    case "edit_note": {
      const { quote, replacement, occurrence } = call.args;
      const mode =
        call.name === "suggest_edit" ? requireModes(allowed.read, allowed.suggest, "ask") : edit(note.id);
      if (!read(note).text.includes(quote)) throw stale();
      const draft = replaceQuote(note, quote, replacement, occurrence);
      return { ...write(mode, draft), before: quote, after: replacement };
    }
    case "set_property": {
      const { name, kind, value } = call.args;
      if (kind === "note" && value !== null && !canSee(String(value))) throw missing();
      const entries = [...noteProperties(note)];
      const index = entries.findIndex((f) => propertyNameKey(f.name) === propertyNameKey(name));
      const prev = entries[index];
      if (prev?.kind === "note" && prev.value && !canSee(prev.value)) throw missing();
      const field = { id: prev?.id ?? randomUUID(), name, kind, value };
      const properties = index < 0 ? [...entries, field] : entries.map((f, i) => (i === index ? field : f));
      return write(edit(note.id), withAttrs(note, { properties }), name + " → " + String(value));
    }
    case "post_task_activity": {
      const { kind, text: message } = call.args;
      const mode = edit(note.id);
      if (!isTaskNote(note)) throw missing();
      const content = withActivity(note.content, {
        id: randomUUID(),
        at: new Date().toISOString(),
        author: "agent",
        name: authorName(store, profile),
        kind,
        text: message,
      });
      if (!content) throw new RequestError("Лента задачи заполнена.", 413);
      return write(
        mode,
        { ...note, content },
        (kind === "result" ? "Результат" : "Комментарий") + "\n" + message,
      );
    }
    case "set_task": {
      const { item, status, deadline } = call.args;
      const linked = (owner: string, key: string) =>
        store.db
          .prepare(
            `SELECT id FROM notes
        WHERE json_extract(payload,'$.content.attrs.taskSourceId')=? AND json_extract(payload,'$.content.attrs.taskSourceItem')=?
        AND json_extract(payload,'$.deletedAt') IS NULL AND json_extract(payload,'$.content.attrs.trashedAt') IS NULL`,
          )
          .get(owner, key);
      const attrs = { taskStatus: status, ...(deadline !== undefined ? { taskDeadline: deadline } : {}) };
      const changes: Note[] = [];
      const changeStatus = (page: Note) => {
        const from = page.content.attrs?.taskStatus;
        const next = withAttrs(page, attrs);
        if (!taskStatus(from) || from === status) return next;
        const content = withActivity(next.content, {
          id: randomUUID(),
          at: new Date().toISOString(),
          author: "agent",
          name: authorName(store, profile),
          kind: "status",
          from,
          to: status,
        });
        if (!content) throw new RequestError("Лента задачи заполнена.", 413);
        return { ...next, content };
      };
      const draft = item ? taskPatch(note, item, status, deadline) : changeStatus(note);
      if (item) {
        const row = item
          .split(".")
          .reduce<JSONContent | undefined>((node, i) => node?.content?.[Number(i)], note.content);
        const key = !row?.attrs?.checkOnly && row?.attrs?.taskId;
        const page = key && linked(note.id, key);
        if (page) changes.push(changeStatus(get(String(page.id))));
      } else if (note.content.attrs?.taskSourceId) {
        const owner = get(note.content.attrs.taskSourceId);
        let path: string | undefined;
        function find(n: JSONContent, p: number[]) {
          if (n.type === "taskItem" && n.attrs?.taskId === note.content.attrs?.taskSourceItem)
            path = p.join(".");
          n.content?.forEach((c, i) => find(c, [...p, i]));
        }
        find(owner.content, []);
        if (!path) throw stale();
        changes.push(taskPatch(owner, path, status, deadline));
      }
      return write(
        requireModes(edit(note.id), ...changes.map((n) => edit(n.id))),
        draft,
        [status, deadline].filter(Boolean).join(" · "),
        changes,
      );
    }
    case "plan_meeting":
      return write(
        edit(note.id),
        withAttrs(note, planAttrs({ ...call.args, repeat: call.args.repeat ?? "none" })),
        call.args.date + " · " + call.args.time,
      );
    case "favorite":
      return write(
        edit(note.id),
        withAttrs(note, { favorite: call.args.pinned }),
        call.args.pinned ? "Закрепить" : "Открепить",
      );
    case "trash_note": {
      if (
        dailyNoteDate(note) ||
        note.content.attrs?.taskSourceId ||
        note.content.attrs?.inboxOriginId ||
        note.content.attrs?.seriesId ||
        read(note).tasks.length ||
        [...scopeTree(store.db).values()].some((n) => n.parentId === note.id)
      ) {
        throw new RequestError("Связанную заметку можно удалить в приложении.", 409);
      }
      return write(
        requireModes(allowed.read, allowed.trash),
        withAttrs(note, { trashedAt: new Date().toISOString(), trashKind: "note" }),
      );
    }
    case "move_note": {
      const target = get(call.args.targetId);
      if (dailyNoteDate(target) || dailyNoteDate(note)) throw denied();
      const full = scopeTree(store.db);
      const entries = store.db
        .prepare(
          `SELECT id,json_extract(payload,'$.content.attrs.treeOrder') treeOrder,
        json_extract(payload,'$.createdAt') createdAt FROM notes`,
        )
        .all()
        .filter((row) => full.has(String(row.id)))
        .map((row) => ({
          ...full.get(String(row.id))!,
          createdAt: String(row.createdAt),
          treeOrder: typeof row.treeOrder === "number" ? row.treeOrder : undefined,
        }));
      const moves = planMove(entries, note.id, { position: call.args.position, targetId: target.id });
      if (!moves?.length) throw stale();
      const modes = [allowed.read, allowed.move, access(target.id).read, access(target.id).move];
      const recipients = new Set<string>();
      const next = new Map(tree);
      const drafts = moves.map((m) => {
        const old = get(m.id);
        modes.push(access(m.id).read, access(m.id).move);
        const draft = withAttrs(old, {
          parentId: m.parentId,
          treeOrder: m.treeOrder,
          ...(m.id === note.id && old.content.attrs?.taskOnly && { taskOnly: false }),
        });
        next.set(m.id, scopeNode(draft));
        return draft;
      });
      const parent = next.get(note.id)?.parentId;
      if (parent !== tree.get(note.id)?.parentId) {
        if (parent) modes.push(access(parent).read, access(parent).create);
        else modes.push(profile.rules.find((r) => r.root === "*")?.actions.create ?? "deny");
        const after = new Map(full).set(note.id, next.get(note.id)!);
        const profiles = agents(store.db);
        for (const id of full.keys())
          if (descendant(full, id, note.id)) {
            modes.push(
              access(id).read,
              access(id).move,
              rights(profile, next, id).read,
              rights(profile, next, id).move,
            );
            for (const viewer of profiles)
              if (widened(rights(viewer, full, id), rights(viewer, after, id))) {
                modes.push("ask");
                recipients.add(viewer.name);
              }
          }
      }
      const plan = write(
        requireModes(...modes),
        drafts.find((n) => n.id === note.id)!,
        { inside: "Внутрь", before: "Перед", after: "После" }[call.args.position] +
          " · " +
          read(target).title,
        drafts.filter((n) => n.id !== note.id),
      );
      return recipients.size ? { ...plan, recipients: [...recipients] } : plan;
    }
    default:
      throw denied();
  }
}
