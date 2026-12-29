import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { accessPresets, closed, rights } from "../../../../packages/app/src/agents";
import { accessLevel, preset } from "../../../../packages/app/src/agent-policy";
import { dailyNoteId } from "../../../../packages/app/src/daily";
import { decide, perform } from "./agent-commands";
import { scopeTree } from "./agent-access";
import { readDriveFile } from "./agent-drive";
import { events, externalAccess, getThread, newThread, saveProfile, threadAccess } from "./agent-store";
import { invocation, notebookCatalog } from "./agent-tools";
import { projectView } from "./agent-view";
import { files } from "./files";
import { notes } from "./notes";
import { testEnvironment } from "./test-accounts";

const date = "2026-12-29",
  origin = "https://test.example";
function setup(t: TestContext) {
  const env = testEnvironment();
  t.after(() => env.cleanup());
  const { user } = env.account();
  const store = notes(user.id);
  const drive = files(user.id);
  const access = (p = preset("full")) => {
    const policy = saveProfile(store, p);
    const thread = newThread(store, policy, "Проверка", { runtime: null }, "running");
    const run = (name: string, args: unknown = {}) =>
      perform(store, thread.id, invocation(name, args), origin, undefined, user.id);
    return { policy, thread, run };
  };
  return { env, user, store, drive, access };
}
test("create-only access cannot enumerate, fetch or infer the previous daily revision, even on retry", (t) => {
  const { store, access } = setup(t);
  const { run: seed, policy } = access();
  seed("daily_capture", { date, text: "Старая запись", requestId: "seed" });
  const { run, policy: limited } = access(preset("create", policy));
  assert.equal(accessLevel(limited), "create");
  assert.deepEqual(notebookCatalog(limited), ["create_note", "daily_capture"]);
  const add = () => run("daily_capture", { date, text: "Новая запись", requestId: "one" });
  const response = add();
  assert.deepEqual(response.data, { saved: true });
  assert.deepEqual(add(), response);
  assert.equal(store.get(dailyNoteId(date))!.revision, 2);
  assert.deepEqual(run("create_note", { title: "Идея", requestId: "note" }).data, { saved: true });
  assert.deepEqual(run("create_folder", { name: "Архив", requestId: "folder" }).data, { created: true });
  assert.throws(() => run("fetch", { id: dailyNoteId(date) }));
  assert.throws(() => run("list_files"));
  assert.throws(() => run("read_day", { date }));
  const projected = projectView(store, limited, { page: "daily", date }, origin);
  assert.ok("needsAccess" in projected && projected.needsAccess === "daily");
  assert.doesNotMatch(JSON.stringify(projected), /запись|revision/);
  const { run: read, policy: writer } = access(preset("write", limited));
  assert.equal(accessLevel(writer), "write");
  assert.match(JSON.stringify(read("read_day", { date }).data), /Старая запись.*Новая запись/);
  assert.throws(() => read("append_note", { id: dailyNoteId(date), revision: 2, body: "правка" }));
});
test("projection filters tabs, source tasks, settings and file metadata separately and does not trust a client list", (t) => {
  const { store, user, access, drive } = setup(t);
  const { run, policy } = access();
  const create = (title: string) =>
    (
      run("create_note", { title, body: "- [ ] " + title + " в работе", requestId: randomUUID() }).data as {
        id: string;
      }
    ).id;
  const open = create("Разрешено"),
    hidden = create("Закрыто");
  drive.change({ action: "folder", name: "Тайная папка", parentId: null });
  const limited = preset("write", policy);
  limited.rules = [{ root: open, tree: true, actions: accessPresets.read.actions }];
  limited.workspace!.files.read = false;
  limited.workspace!.daily = { ...closed };
  const { policy: p } = access(limited);
  const base = { date, tabs: [hidden, open], note: hidden, rows: [hidden, open] };
  const choices = [
    projectView(store, p, { ...base, page: "note" }, origin),
    projectView(store, p, { ...base, page: "files" }, origin, user.id),
    projectView(store, p, { ...base, page: "profile", theme: "dark", keys: { search: "S" } }, origin),
    projectView(
      store,
      p,
      {
        ...base,
        page: "tasks",
        tasks: [
          { id: hidden, path: "1.0" },
          { id: open, path: "1.0" },
        ],
      },
      origin,
    ),
  ];
  assert.doesNotMatch(JSON.stringify(choices), new RegExp(hidden + "|Закрыто|Тайная|dark|shortcuts"));
  assert.match(JSON.stringify(choices), /Разрешено в работе/);
  assert.equal(rights(p, scopeTree(store.db, p.id), hidden).read, "deny");
  assert.throws(() => invocation("inspect_view", {}, true));
  assert.throws(() => invocation("ask_user", { question: "?" }, true));
  assert.equal(externalAccess(p).workspace?.files.create, false);
});
test("file reads are owner scoped, folder approvals cover descendants and file effects roll back with the receipt", async (t) => {
  const { user, env, drive, store, access } = setup(t);
  const { run, thread } = access();
  const folder = run("create_folder", { requestId: "key", name: "В работе" }).data as {
    id: string;
    updatedAt: string;
  };
  const id = randomUUID();
  await drive.upload(
    id,
    new Request(origin, {
      method: "PUT",
      headers: { "X-Doompile-Filename": "info.txt", "X-Doompile-Folder": folder.id, "content-length": "6" },
      body: "abcdef",
    }),
  );
  const read = invocation("read_file", { id, offset: 2 });
  if (read.name !== "read_file") throw Error();
  const accessNow = () => threadAccess(store, getThread(store, thread.id));
  const bytes = await readDriveFile(store, user.id, accessNow, read);
  assert.ok("text" in bytes && bytes.text === "cdef");
  await assert.rejects(readDriveFile(store, env.account("another").user.id, accessNow, read));
  assert.throws(
    () =>
      store.transaction(() => {
        run("create_folder", { requestId: "rollback", name: "Ошибка" });
        throw new Error("cancel");
      }),
    /cancel/,
  );
  assert.equal(drive.list().length, 2);
  const action = { id: folder.id, action: "trash", updatedAt: folder.updatedAt };
  const before = run("organize_file", action);
  assert.ok(before.pending);
  drive.change({ action: "rename", id, name: "readme.md" });
  assert.throws(() => decide(store, before.id, true, origin, user.id));
  assert.equal(events(store, thread.id).at(-1)?.status, "pending");
  decide(store, before.id, false, origin, user.id);
  const fresh = newThread(store, accessNow(), "Корзина", { runtime: null }, "running");
  const after = perform(store, fresh.id, invocation("organize_file", action), origin, undefined, user.id);
  decide(store, after.id, true, origin, user.id);
  assert.equal(drive.list()[0].id, folder.id);
  assert.ok(drive.list()[0].trashedAt);
});

test("file ranges keep multi-byte text intact at page boundaries", async (t) => {
  const { store, user, access, drive } = setup(t);
  const { policy } = access();
  const id = randomUUID();
  const body = "я".repeat(7999) + "💚Код";
  await drive.upload(
    id,
    new Request(origin, {
      method: "PUT",
      headers: { "X-Doompile-Filename": "split.txt", "content-length": String(Buffer.byteLength(body)) },
      body,
    }),
  );
  const read = (offset: number) =>
    readDriveFile(store, user.id, () => policy, { name: "read_file", args: { id, offset } });
  const first = await read(0);
  assert.ok("text" in first && first.nextOffset === 15998);
  const next = await read(first.nextOffset);
  assert.ok("text" in next && !next.nextOffset);
  assert.equal(first.text + next.text, body);
});

test("the selected historical version stays behind history permission and cannot replace today's note", (t) => {
  const { store, user, access } = setup(t);
  const { run, policy } = access();
  const id = (
    run("create_note", { title: "История", body: "Первая версия", requestId: "seed" }).data as { id: string }
  ).id;
  const note = store.get(id)!;
  const version = store.archive(note, randomUUID());
  const view = { page: "history" as const, date, note: id, historical: version.id };
  const shown = projectView(store, policy, view, origin, user.id);
  assert.ok("historical" in shown);
  assert.match(JSON.stringify(shown.historical), /Первая версия/);
  const current = preset("write", policy);
  const denied = projectView(store, current, view, origin, user.id);
  assert.ok("needsAccess" in denied && denied.needsAccess === "history");
  assert.doesNotMatch(JSON.stringify(denied), /Первая версия/);
  const local = projectView(store, policy, { ...view, historical: randomUUID() }, origin, user.id);
  assert.ok("unavailable" in local);
  assert.doesNotMatch(JSON.stringify(local), /Первая версия/);
});
test("daily presets never expand an explicit exception on an old date", (t) => {
  const id = randomUUID();
  const limited = preset("full");
  limited.rules.push({ root: id, tree: true, actions: accessPresets.read.actions });
  assert.equal(rights(limited, new Map([[id, { id, dailyDate: date }]]), id).edit, "deny");
});
