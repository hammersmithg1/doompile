import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { POST as mcp } from "../../app/mcp/route";
import { testEnvironment } from "./test-accounts";
import { notes, parseNote, type Note } from "./notes";
import { accessPresets, emptyProfile, type Scope } from "../../../../packages/app/src/agents";
import {
  getProfile,
  events,
  newThread,
  saveProfile,
  readExposures,
  resolveExposure,
  getThread,
  cancelThread,
  threadAccess,
  saveIdentity,
} from "./agent-store";
import { invocation } from "./agent-tools";
import {
  attachmentChunk,
  claimDevice,
  decide,
  finishDevice,
  perform,
  readDecision,
  registerDevice,
  undoEvent,
} from "./agent-commands";
import {
  authorize,
  mcpPrincipal,
  canApproveRequest,
  connectedClients,
  consent,
  discovery,
  registerClient,
  revoke,
  revokeConnection,
  token,
} from "./mcp-oauth";
import { identities, opaque } from "./identity";
import { safeReturnTo } from "./oauth";
import { principal } from "./auth";
import { media } from "./media";
import { activity } from "../../../../packages/app/src/activity";
import { rights } from "../../../../packages/app/src/agents";

const origin = "https://doompile.example.test";
function setup(t: TestContext) {
  const env = testEnvironment();
  const previous = process.env.DOOMPILE_PUBLIC_URL;
  process.env.DOOMPILE_PUBLIC_URL = origin;
  t.after(() => {
    if (previous === undefined) delete process.env.DOOMPILE_PUBLIC_URL;
    else process.env.DOOMPILE_PUBLIC_URL = previous;
    env.cleanup();
  });
  const { user, token } = env.account();
  const store = notes(user.id);
  const write = (note: Note) => store.save(parseNote(note, note.id), note.revision).note;
  const note = (title: string, parentId?: string) => {
    const date = new Date().toISOString();
    return write({
      id: randomUUID(),
      title,
      createdAt: date,
      updatedAt: date,
      revision: 0,
      preview: "",
      deletedAt: null,
      content: {
        type: "doc",
        attrs: { editorVersion: 2, ...(parentId ? { parentId } : {}) },
        content: [
          { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "First " },
              { type: "text", text: "line", marks: [{ type: "bold" }] },
            ],
          },
        ],
      },
    });
  };
  const root = note("Research"),
    reviews = note("Reports", root.id),
    hidden = note("Secret source", root.id),
    other = note("Hidden project");
  const rules: Scope[] = [
    { root: root.id, tree: true, actions: accessPresets.read.actions },
    { root: reviews.id, tree: true, actions: accessPresets.author.actions },
    { root: hidden.id, tree: true, actions: accessPresets.exclude.actions },
  ];
  const profile = saveProfile(store, { ...emptyProfile("mcp"), rules });
  const thread = newThread(store, profile, "MCP", { runtime: null }, "done");
  const call = (name: string, args: unknown, job = thread.id) =>
    perform(store, job, invocation(name, args), origin);
  return { env, user, token, store, write, note, root, reviews, hidden, other, profile, thread, call, rules };
}

test("scoped tools resolve ancestry before snippets, links, task data and property labels", (t) => {
  const { call, note, write, root, reviews, hidden, other, store } = setup(t);
  const nested = note("Secret nested", hidden.id);
  const sample = note("Visible", reviews.id);
  sample.content.content!.push({
    type: "paragraph",
    content: [
      {
        type: "text",
        text: "Secret source",
        marks: [{ type: "link", attrs: { href: origin + "/notes/" + hidden.id } }],
      },
    ],
  });
  sample.content.attrs!.properties = [
    { id: randomUUID(), name: "Protected reference", kind: "note", value: hidden.id },
  ];
  write(sample);
  for (const id of [hidden.id, nested.id, other.id, randomUUID()])
    assert.throws(() => call("fetch", { id }), /недоступна/);
  const results = JSON.stringify(call("search", { query: "" }).data);
  for (const key of ["Secret", "Hidden", nested.id, hidden.id, other.id])
    assert.equal(results.includes(key), false);
  assert.match(results, /Reports/);
  assert.deepEqual(call("search", { query: "secret" }).data, { results: [], next: null });
  const view = JSON.stringify(call("fetch", { id: sample.id }).data);
  assert.doesNotMatch(view, /Protected|Secret/);
  assert.equal(view.includes(hidden.id), false);
  assert.throws(
    () => call("create_note", { title: "No", parentId: root.id, requestId: "abc" }),
    /недоступно/,
  );
  assert.throws(() => call("control_device", { action: "sync" }), /недоступно/);
  assert.throws(() => call("note_history", { id: sample.id }), /недоступно/);
  assert.throws(
    () => call("edit_note", { id: sample.id, revision: 2, quote: "First", replacement: "New" }),
    /недоступно/,
  );
  assert.equal(store.list().length, 6);
});
test("own artifacts, markdown links and tasks, idempotency, exact edits and selective undo", (t) => {
  const { call, root, reviews, store, write } = setup(t);
  const draft = {
    parentId: reviews.id,
    title: "Digest",
    requestId: "once",
    body: "- [ ] Follow up\nFirst line\n[Source](" + origin + "/notes/" + root.id + ")",
  };
  const created = call("create_note", draft);
  assert.deepEqual(created, call("create_note", draft));
  assert.throws(() => call("create_note", { ...draft, title: "Different" }), /ключ/);
  const { id } = created.data as { id: string };
  const page = call("fetch", { id }).data as { tasks: { item: string }[]; links: string[]; revision: number };
  assert.ok(page.links.includes(root.id));
  call("set_task", { id, revision: page.revision, item: page.tasks[0].item, status: "done" });
  const edit = call("edit_note", { id, revision: 2, quote: "First", replacement: "Changed" });
  assert.throws(() => call("append_note", { id, revision: 2, body: "too late" }), /Текст изменился/);
  const changed = store.get(id)!;
  changed.content.content!.push({ type: "paragraph", content: [{ type: "text", text: "Owner revision" }] });
  write(changed);
  undoEvent(store, edit.id);
  const result = JSON.stringify(call("fetch", { id }).data);
  assert.match(result, /First line/);
  assert.match(result, /Owner revision/);
  assert.match(result, /done/);
  assert.throws(() => undoEvent(store, edit.id));
  assert.ok(store.history(id).versions.length >= 4);
});
test("task activity has a server-assigned author, scoped append, retry, and status history on undo", (t) => {
  const { call, reviews, store, profile, thread } = setup(t);
  const created = call("create_note", {
    title: "Meeting action",
    status: "todo",
    parentId: reviews.id,
    requestId: "task-1",
  }).data as { id: string };
  const id = created.id;
  const post = { id, revision: 1, requestId: "post-1", kind: "result", text: "Ready for review" };
  assert.throws(() => call("post_task_activity", { ...post, name: "Me" }));
  assert.throws(() => call("post_task_activity", { ...post, id: reviews.id }));
  const result = call("post_task_activity", post);
  assert.deepEqual(call("post_task_activity", post), result);
  assert.throws(() => call("post_task_activity", { ...post, text: "Changed" }), /ключ/);
  assert.throws(() => undoEvent(store, result.id));
  const changed = call("set_task", { id, revision: 2, status: "doing" });
  const history = activity(store.get(id)!.content);
  assert.deepEqual(
    history.map((e) => [e.kind, e.author, e.name]),
    [
      ["result", "agent", profile.name],
      ["status", "agent", profile.name],
    ],
  );
  undoEvent(store, changed.id);
  const log = call("read_task_activity", { id }).data as { entries: Record<string, string>[] };
  assert.deepEqual(
    log.entries.map((e) => e.kind),
    ["status", "status", "result"],
  );
  assert.equal(log.entries[0].author, "me");
  assert.equal(log.entries[0].to, "todo");
  assert.equal(log.entries[2].text, post.text);
  assert.equal(getThread(store, thread.id).status, "done");
});

test("an inline task follows both branches, even with library access and a second parent", (t) => {
  const { call, root, reviews, other, hidden, store, write, note } = setup(t);
  const profile = saveProfile(store, {
    ...emptyProfile("mcp"),
    rules: [
      { root: "*", tree: true, actions: accessPresets.editor.actions },
      { root: hidden.id, tree: true, actions: accessPresets.exclude.actions },
    ],
  });
  const job = newThread(store, profile, "MCP", { runtime: null }, "done").id;
  const task = note("Protected task", reviews.id);
  task.content.attrs = {
    ...task.content.attrs,
    taskSourceId: hidden.id,
    taskSourceItem: task.id,
    taskStatus: "todo",
  };
  write(task);
  assert.throws(() => call("fetch", { id: task.id }, job));
  assert.throws(() => call("read_task_activity", { id: task.id }, job));
  assert.doesNotMatch(JSON.stringify(call("search", { query: "" }, job)), /Protected task/);
  const moved = write({
    ...hidden,
    content: { ...hidden.content, attrs: { ...hidden.content.attrs, parentId: other.id } },
  });
  assert.throws(() => call("fetch", { id: task.id }, job));
  const linked = store.get(task.id)!;
  linked.content.attrs!.taskSourceId = root.id;
  write(linked);
  assert.ok(readExposures(store).some((r) => r.note === task.id && r.profile === profile.id));
  assert.throws(() => call("fetch", { id: task.id }, job));
  const cycle = new Map([
    [task.id, { id: task.id, parentId: root.id, taskSourceId: moved.id }],
    [root.id, { id: root.id }],
    [moved.id, { id: moved.id, parentId: task.id }],
  ]);
  assert.equal(rights({ ...profile, rules: profile.rules.slice(0, 1) }, cycle, task.id).read, "deny");
});

test("file names, discussion links and attachment data respect independent permissions", (t) => {
  const { call, store, hidden, note, root, write } = setup(t);
  const task = note("Visible task", root.id);
  const file = { fileId: randomUUID(), name: "brief-secret.txt", size: 15 };
  const attachment = { fileId: randomUUID(), name: "activity-secret.csv", size: 17 };
  task.content.content!.push({ type: "attachment", attrs: file });
  task.content.attrs = {
    ...task.content.attrs,
    taskStatus: "todo",
    activity: [
      {
        id: randomUUID(),
        at: new Date().toISOString(),
        kind: "comment",
        author: "me",
        files: [attachment],
        text: "Source " + origin + "/notes/" + hidden.id,
      },
    ],
  };
  write(task);
  const id = task.id;
  const log = JSON.stringify(call("read_task_activity", { id }).data);
  assert.ok(!log.includes(hidden.id) && !log.includes(attachment.name) && !log.includes(attachment.fileId));
  assert.doesNotMatch(JSON.stringify(call("fetch", { id }).data), /brief-secret/);
  assert.deepEqual(call("search", { query: "brief-secret" }).data, { results: [], next: null });
  assert.throws(() => call("read_attachment", { id, asset: file.fileId }));
  const p = saveProfile(store, {
    ...emptyProfile("mcp"),
    rules: [{ root: id, tree: false, actions: { ...accessPresets.read.actions, media: "allow" } }],
  });
  const job = newThread(store, p, "MCP", { runtime: null }, "done").id;
  assert.match(JSON.stringify(call("fetch", { id }, job).data), /brief-secret/);
  assert.match(JSON.stringify(call("read_task_activity", { id }, job).data), /activity-secret/);
  assert.throws(() => call("read_attachment", { id, asset: randomUUID() }, job));
  for (const asset of [file.fileId, attachment.fileId])
    assert.deepEqual(call("read_attachment", { id, asset }, job).data, { asset, offset: 0 });
});

test("moving an ancestor immediately hides cached file names and pauses in-flight downloads", async (t) => {
  const { call, note, write, root, reviews, store, user } = setup(t);
  const folder = note("Folder", reviews.id);
  const item = note("Unchanged page", folder.id);
  const file = { fileId: randomUUID(), name: "unpublished.txt", size: 5 };
  item.content.content!.push({ type: "attachment", attrs: file });
  const page = write(item);
  const files = media(user.id);
  t.after(() => files.close());
  await files.upload(
    file.fileId,
    new Request(origin, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: "draft",
    }),
  );
  const profile = saveProfile(store, {
    ...emptyProfile("mcp"),
    rules: [
      { root: root.id, tree: true, actions: { ...accessPresets.read.actions, media: "ask" } },
      { root: reviews.id, tree: true, actions: { ...accessPresets.read.actions, media: "allow" } },
    ],
  });
  const job = newThread(store, profile, "MCP", { runtime: null }, "done").id;
  const query = () => call("search", { query: "unpublished" }, job).data;
  const open = () => call("read_attachment", { id: page.id, asset: file.fileId }, job);
  assert.match(JSON.stringify(query()), /unpublished/);
  const inFlight = attachmentChunk(user.id, store, open(), origin);
  write({ ...folder, content: { ...folder.content, attrs: { ...folder.content.attrs, parentId: root.id } } });
  assert.equal(store.get(page.id)?.revision, page.revision);
  assert.doesNotMatch(JSON.stringify(call("fetch", { id: page.id }, job).data), /unpublished/);
  const [delivery] = await Promise.allSettled([inFlight]);
  assert.deepEqual(
    { search: query(), download: delivery.status },
    {
      search: { results: [], next: null },
      download: "rejected",
    },
  );
  const request = open();
  assert.ok(request.pending);
  decide(store, request.id, true, origin);
  const receipt = readDecision(store, job, request.id, origin);
  const result = await attachmentChunk(user.id, store, receipt, origin);
  assert.equal(Buffer.from(result.data, "base64").toString(), "draft");
});

test("syncing a missing parent before or after a child does not open existing orphans", (t) => {
  const { call, root, note, store, write, profile } = setup(t);
  const id = randomUUID();
  const earlier = note("Earlier", id);
  const nested = note("Nested", earlier.id);
  assert.throws(() => call("fetch", { id: earlier.id }));
  write({
    ...root,
    id,
    revision: 0,
    content: { ...root.content, attrs: { editorVersion: 2, parentId: root.id } },
  });
  const later = note("Later", id);
  assert.ok(call("fetch", { id: later.id }).data);
  assert.deepEqual(new Set(readExposures(store).map((e) => e.note)), new Set([earlier.id, nested.id]));
  for (const n of [earlier, nested]) {
    assert.throws(() => call("fetch", { id: n.id }));
    resolveExposure(store, {
      profile: profile.id,
      version: profile.version,
      note: n.id,
      revision: n.revision,
      allow: true,
    });
    assert.ok(call("fetch", { id: n.id }).data);
  }
});

test("a rolled-back revision cannot remain in search when the next write reuses its number", (t) => {
  const { call, root, note, store, write } = setup(t);
  const page = note("Original", root.id);
  const setTitle = (text: string) => {
    page.content.content![0].content![0].text = text;
    return write({ ...page, title: text });
  };
  const search = (query: string) => JSON.stringify(call("search", { query }).data);
  assert.throws(
    () =>
      store.transaction(() => {
        assert.equal(setTitle("Unsaved").revision, 2);
        assert.match(search("unsaved"), /Unsaved/);
        throw new Error("cancel");
      }),
    /cancel/,
  );
  assert.equal(setTitle("Saved").revision, 2);
  assert.doesNotMatch(search("unsaved"), /Unsaved/);
  assert.match(search("saved"), /Saved/);
});

test("search rechecks linked labels when only the target moves in or out of a visible branch", (t) => {
  const { call, root, hidden, note, store, write, profile } = setup(t);
  const target = note("Target", root.id);
  const ref = note("Source", root.id);
  ref.content.content!.push({
    type: "paragraph",
    content: [
      {
        type: "text",
        text: "MentionLabel",
        marks: [{ type: "link", attrs: { href: origin + "/notes/" + target.id } }],
      },
    ],
  });
  write(ref);
  const search = () => call("search", { query: "MentionLabel" }).data;
  assert.match(JSON.stringify(search()), /MentionLabel/);
  const update = (item: Note, parentId: string) =>
    write({ ...item, content: { ...item.content, attrs: { ...item.content.attrs, parentId } } });
  const moved = update(target, hidden.id);
  assert.deepEqual(search(), { results: [], next: null });
  const back = update(moved, root.id);
  assert.deepEqual(search(), { results: [], next: null });
  resolveExposure(store, {
    profile: profile.id,
    version: profile.version,
    note: back.id,
    revision: back.revision,
    allow: true,
  });
  assert.match(JSON.stringify(search()), /MentionLabel/);
});

test("offline moves never widen grants until the owner reviews the current revision", (t) => {
  const { call, root, write, other, profile, store, note } = setup(t);
  const child = note("Child project", other.id);
  const moved = write({
    ...other,
    content: { ...other.content, attrs: { ...other.content.attrs, parentId: root.id } },
  });
  const blocks = readExposures(store);
  assert.equal(blocks.length, 2);
  assert.throws(() => call("fetch", { id: other.id }));
  assert.throws(() => call("fetch", { id: child.id }));
  const request = { profile: profile.id, note: other.id, version: profile.version, allow: true };
  assert.throws(() => resolveExposure(store, { ...request, revision: other.revision }));
  resolveExposure(store, { ...request, revision: moved.revision });
  assert.ok(call("fetch", { id: other.id }).data);
  assert.throws(() => call("fetch", { id: child.id }));
});
test("suggestions require a single approval, preserve marks and fail closed on concurrent changes", (t) => {
  const { store, call, reviews, write, thread } = setup(t);
  const incoming = call("suggest_edit", { id: reviews.id, revision: 1, quote: "First", replacement: "New" });
  assert.equal(incoming.pending, true);
  assert.equal(store.get(reviews.id)!.revision, 1);
  decide(store, incoming.id, true, origin);
  assert.throws(() => decide(store, incoming.id, true, origin));
  const current = store.get(reviews.id)!;
  assert.equal(current.content.content![1].content![1].marks![0].type, "bold");
  const next = call("suggest_edit", { id: reviews.id, revision: 2, quote: "New", replacement: "Replace" });
  write({ ...current, content: { ...current.content, attrs: { ...current.content.attrs, favorite: true } } });
  assert.throws(() => decide(store, next.id, true, origin), /Текст изменился/);
  decide(store, next.id, false, origin);
  assert.equal(getThread(store, thread.id).status, "done");
});
test("revoking a profile cancels waiting calls, prevents account mixing, and invalidates a single-use lease", (t) => {
  const { store, call, reviews, profile, thread, env } = setup(t);
  const result = call("suggest_edit", { id: reviews.id, revision: 1, quote: "First", replacement: "Next" });
  const second = notes(env.account("other").user.id);
  assert.throws(() => getProfile(second, profile.id));
  assert.throws(() => decide(second, result.id, true, origin));
  saveProfile(store, { ...profile, enabled: false });
  assert.throws(() => decide(store, result.id, true, origin));
  assert.throws(() => call("fetch", { id: reviews.id }));
  assert.equal(getThread(store, thread.id).status, "stopped");
  const single = saveProfile(store, { ...emptyProfile("agent"), once: true });
  const job = newThread(store, single, "Once", { runtime: null });
  assert.throws(() => newThread(store, single, "Twice", { runtime: null }));
  cancelThread(store, job);
  assert.throws(() => threadAccess(store, job));
});
test("device commands bind to the selected device and live session, with approval, ack and expiry", (t) => {
  const { store, call } = setup(t);
  const id = randomUUID();
  registerDevice(store, "session", { id, name: "Laptop", actions: ["open", "theme"] });
  assert.throws(() => registerDevice(store, "foreign", { id, name: "Other", actions: ["open"] }));
  const profile = saveProfile(store, {
    ...emptyProfile("agent"),
    devices: [
      {
        device: id,
        actions: {
          open: "allow",
          theme: "ask",
          sync: "deny",
          shortcut: "deny",
          update: "deny",
        },
      },
    ],
  });
  const thread = newThread(store, profile, "Theme", { runtime: null, device: id });
  const ticket = call("control_device", { action: "theme", value: "dark" }, thread.id);
  assert.deepEqual(claimDevice(store, "session", id), []);
  decide(store, ticket.id, true, origin);
  assert.deepEqual(claimDevice(store, "foreign", id), []);
  const commands = claimDevice(store, "session", id);
  assert.equal(commands[0].value, "dark");
  assert.deepEqual(claimDevice(store, "session", id), []);
  const ack = { id: commands[0].id, device: id, result: "ok" };
  assert.throws(() => finishDevice(store, "foreign", ack));
  finishDevice(store, "session", ack);
  assert.throws(() => finishDevice(store, "session", ack));
  assert.equal(events(store, thread.id).at(-1)?.kind, "result");
});

test("reviewed search binds one exact page to approval and never includes excluded branches", (t) => {
  const { root, reviews, hidden, call, rules, profile, store, note } = setup(t);
  const ask = saveProfile(store, {
    ...profile,
    rules: rules.map((rule) =>
      rule.root === reviews.id ? { ...rule, actions: { ...rule.actions, read: "ask" } } : rule,
    ),
  });
  const job = newThread(store, ask, "MCP", { runtime: null }, "done");
  const query = { query: "", limit: 6 };
  const safe = JSON.stringify(call("search", query, job.id).data);
  assert.ok(safe.includes(root.id));
  assert.ok(!safe.includes(reviews.id) && !safe.includes(hidden.id));
  const first = call("search", { ...query, withApproval: true }, job.id);
  assert.equal(first.pending, true);
  assert.equal(first.data, undefined);
  assert.match(events(store, job.id).at(-1)?.detail ?? "", /До 6/);
  decide(store, first.id, true, origin);
  const page = JSON.stringify(readDecision(store, job.id, first.id, origin).data);
  assert.ok(page.includes(reviews.id) && !page.includes(hidden.id));
  assert.ok(!JSON.stringify(call("search", query, job.id).data).includes(reviews.id));
  assert.throws(() => call("search", { ...query, root: hidden.id, withApproval: true }, job.id));
  const again = call("list_notes", { parentId: reviews.id }, job.id);
  assert.equal(again.pending, true);
  note("New page", reviews.id);
  assert.throws(() => decide(store, again.id, true, origin));
  assert.throws(() => readDecision(store, job.id, first.id, origin));
});

test("moving across scopes names the recipient and keeps the new disclosure closed until owner review", (t) => {
  const { root, other, profile, store, call } = setup(t);
  const editor = saveProfile(store, {
    ...emptyProfile("agent"),
    rules: [{ root: "*", tree: true, actions: accessPresets.editor.actions }],
  });
  const thread = newThread(store, editor, "Sort notes", { runtime: null });
  const receipt = call(
    "move_note",
    {
      id: other.id,
      revision: other.revision,
      targetId: root.id,
      position: "inside",
    },
    thread.id,
  );
  assert.equal(receipt.pending, true);
  assert.deepEqual(events(store, thread.id).at(-1)?.recipients, [profile.name]);
  assert.equal(store.get(other.id)?.content.attrs?.parentId, undefined);
  decide(store, receipt.id, true, origin);
  const moved = store.get(other.id)!;
  assert.equal(moved.content.attrs?.parentId, root.id);
  assert.throws(() => call("fetch", { id: other.id }));
  resolveExposure(store, {
    note: other.id,
    profile: profile.id,
    revision: moved.revision,
    version: profile.version,
    allow: true,
  });
  assert.ok(call("fetch", { id: other.id }).data);
});

test("a shortcut preflight is read-only and a browser reload always waits for approval", (t) => {
  const { store, call } = setup(t);
  const device = randomUUID();
  registerDevice(store, "here", {
    id: device,
    name: "Web",
    platform: "web",
    actions: ["open", "shortcut", "update"],
  });
  const profile = saveProfile(store, {
    ...emptyProfile("agent"),
    devices: [
      { device, actions: { open: "allow", theme: "deny", sync: "deny", shortcut: "allow", update: "allow" } },
    ],
  });
  const issue = (args: object) => {
    const thread = newThread(store, profile, "Control", { runtime: null, device });
    return call("control_device", args, thread.id);
  };
  issue({ action: "open", page: "daily", date: "2026-12-25" });
  assert.equal(claimDevice(store, "here", device)[0].date, "2026-12-25");
  assert.throws(() => issue({ action: "open", page: "notes", date: "2026-12-25" }));
  issue({ action: "shortcut", command: "capture", value: "t", checkOnly: true });
  const check = claimDevice(store, "here", device)[0];
  assert.ok(check.checkOnly);
  finishDevice(store, "here", { id: check.id, device, result: "available" });
  const update = issue({ action: "update" });
  assert.deepEqual(claimDevice(store, "here", device), []);
  decide(store, update.id, true, origin);
  assert.equal(claimDevice(store, "here", device)[0].action, "update");
});

test("separate consent, PKCE, refresh rotation, MCP calls, confirmations and revocation", async (t) => {
  const { store, user, profile, root, reviews, token: device } = setup(t);
  const redirect_uri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const resource = origin + "/mcp";
  const reg = (uri: string) =>
    registerClient(
      new Request(origin + "/api/mcp/register", {
        method: "POST",
        body: JSON.stringify({ redirect_uris: [uri] }),
      }),
    );
  assert.equal((await reg("https://evil.example/redirect")).status, 400);
  const { client_id } = await (await reg(redirect_uri)).json();
  assert.ok(client_id);
  const issuer = await discovery(new Request(origin), "issuer").json();
  const cookie = "doompile_session=" + identities().issue(user.id, "web").token;
  const post = (path: string, data: Record<string, string>) =>
    new Request(path, { method: "POST", headers: { origin, cookie }, body: new URLSearchParams(data) });
  const verifier = opaque(),
    code_challenge = createHash("sha256").update(verifier).digest("base64url");
  const auth = {
    client_id,
    redirect_uri,
    resource,
    state: opaque(),
    code_challenge,
    code_challenge_method: "S256",
    response_type: "code",
    scope: "notes offline_access",
  };
  const start = (args = auth) =>
    authorize(new Request(issuer.authorization_endpoint + "?" + new URLSearchParams(args)));
  assert.equal(start({ ...auth, resource: origin }).status, 400);
  assert.equal(start({ ...auth, code_challenge_method: "plain" }).status, 400);
  const finish = async (scope = auth.scope) => {
    const location = start({ ...auth, scope }).headers.get("location")!;
    assert.notEqual(safeReturnTo(location.slice(origin.length)), "/");
    const html = await (await consent(new Request(location, { headers: { cookie } }))).text();
    const binding = html.match(/name="binding" value="([^"]+)"/)![1];
    const fields = { choice: "yes", profile: profile.id + "." + profile.version, binding };
    assert.equal((await consent(post(location, { ...fields, binding: "wrong" }))).status, 403);
    const approved = await consent(post(location, fields));
    assert.equal(approved.status, 303);
    assert.equal((await consent(post(location, fields))).status, 400);
    const callback = new URL(approved.headers.get("location")!);
    assert.equal(callback.searchParams.get("state"), auth.state);
    assert.equal(callback.searchParams.get("iss"), origin);
    return callback.searchParams.get("code")!;
  };
  const exchange = (code: string, code_verifier = verifier) =>
    token(
      post(issuer.token_endpoint, {
        client_id,
        grant_type: "authorization_code",
        redirect_uri,
        resource,
        code,
        code_verifier,
      }),
    );
  assert.equal((await exchange(await finish(), opaque())).status, 400);
  const code = await finish();
  const grant = await (await exchange(code)).json();
  assert.ok(grant.access_token);
  assert.equal((await exchange(code)).status, 400);
  const rpc = (method: string, bearer?: string, name?: string, args?: unknown) =>
    mcp(
      new Request(resource, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie,
          ...(bearer ? { authorization: "Bearer " + bearer } : {}),
        },
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params: { name, arguments: args } }),
      }),
    );
  const catalog = await (await rpc("tools/list")).json();
  assert.equal(
    catalog.result.tools.some((x: { name: string }) => x.name === "control_device"),
    false,
  );
  const challenge = await rpc("tools/call", undefined, "fetch", { id: root.id });
  assert.equal(challenge.status, 401);
  assert.equal(
    challenge.headers.get("www-authenticate"),
    `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="notes offline_access"`,
  );
  assert.equal((await rpc("tools/call", device, "fetch", { id: root.id })).status, 401);
  assert.equal(
    principal(new Request(origin, { headers: { authorization: "Bearer " + grant.access_token, cookie } })),
    null,
  );
  const invoke = async (name: string, args: unknown) =>
    (await (await rpc("tools/call", grant.access_token, name, args)).json()).result;
  assert.equal((await invoke("control_device", { action: "sync" })).isError, true);
  const sessionId = connectedClients(user.id, [profile]).find((c) => events(store, c.id).length)?.id;
  assert.ok(sessionId);
  assert.equal(events(store, sessionId)[0].status, "failed");
  assert.equal((await invoke("fetch", { id: root.id })).structuredContent.title, "Research");
  const stopped = await invoke("suggest_edit", {
    id: reviews.id,
    revision: 1,
    quote: "First",
    replacement: "Discard this",
  });
  cancelThread(store, getThread(store, sessionId));
  assert.throws(() => decide(store, stopped.structuredContent.request, true, origin));
  assert.equal((await invoke("fetch", { id: root.id })).structuredContent.title, "Research");
  const request = (
    await invoke("suggest_edit", { id: reviews.id, revision: 1, quote: "First", replacement: "Improved" })
  ).structuredContent.request;
  decide(store, request, true, origin);
  assert.equal((await invoke("decision", { request })).structuredContent.status, "accepted");
  const refresh = () =>
    token(
      post(issuer.token_endpoint, {
        grant_type: "refresh_token",
        client_id,
        refresh_token: grant.refresh_token,
        resource,
      }),
    );
  const renewed = await (await refresh()).json();
  assert.ok(renewed.refresh_token);
  assert.equal((await refresh()).status, 400);
  assert.equal((await rpc("tools/call", grant.access_token, "search", { query: "" })).status, 401);
  const extra = await (await exchange(await finish("notes"))).json();
  assert.equal(extra.refresh_token, undefined);
  assert.equal(extra.scope, "notes");
  assert.equal(connectedClients(user.id, [profile]).length, 2);
  const pending = (
    await (
      await rpc("tools/call", renewed.access_token, "suggest_edit", {
        id: reviews.id,
        revision: 2,
        quote: "Improved",
        replacement: "Another",
      })
    ).json()
  ).result.structuredContent.request;
  assert.ok(pending);
  assert.equal(canApproveRequest(user.id, pending), true);
  await revoke(post(issuer.revocation_endpoint, { token: renewed.access_token }));
  assert.equal(canApproveRequest(user.id, pending), false);
  assert.throws(() => decide(store, pending, true, origin));
  const left = connectedClients(user.id, [profile]);
  assert.equal(left.length, 1);
  assert.equal(left[0].client, "ChatGPT");
  revokeConnection(randomUUID(), left[0].id);
  assert.equal((await rpc("tools/call", extra.access_token, "search", { query: "" })).status, 200);
  revokeConnection(user.id, left[0].id);
  assert.equal((await rpc("tools/call", extra.access_token, "search", { query: "" })).status, 401);
  assert.equal((await rpc("tools/call", renewed.access_token, "search", { query: "" })).status, 401);
  const last = await (await exchange(await finish())).json();
  saveProfile(store, { ...profile, rules: [] });
  assert.equal((await rpc("tools/call", last.access_token, "search", { query: "" })).status, 401);
});

test("the search index follows both edits and branch permissions and backlinks respect exclusions", (t) => {
  const { call, note, write, root, other, hidden, reviews, store } = setup(t);
  const report = note("Встреча за ёлкой", reviews.id);
  const text = (s: string) => JSON.stringify(call("search", { query: s }).data);
  assert.match(text("елкой"), /Встреча/);
  const entry = write({
    ...report,
    content: {
      ...report.content,
      content: [
        report.content.content![0],
        { type: "paragraph", content: [{ type: "text", text: "Горизонт" }] },
      ],
    },
  });
  assert.match(text("горизонт"), /Встреча/);
  assert.match(JSON.stringify(call("backlinks", { id: reviews.id }).data), /Встреча/);
  assert.throws(() => call("backlinks", { id: hidden.id }));
  const moved = write({
    ...entry,
    content: { ...entry.content, attrs: { ...entry.content.attrs, parentId: other.id } },
  });
  assert.doesNotMatch(text("горизонт"), /Встреча/);
  const back = write({
    ...moved,
    content: { ...moved.content, attrs: { ...moved.content.attrs, parentId: root.id } },
  });
  assert.doesNotMatch(text("горизонт"), /Встреча/);
  assert.equal(readExposures(store).length, 1);
  write({ ...back, content: { ...back.content, attrs: { ...back.content.attrs, parentId: other.id } } });
  assert.equal(readExposures(store).length, 0);
});
test("history credits the profile, undo keeps unrelated owner changes and never targets a duplicate", (t) => {
  const { call, store, write, reviews, profile } = setup(t);
  const draft = call("create_note", {
    title: "Эскиз",
    parentId: reviews.id,
    body: "Первая строка",
    requestId: "s1",
  });
  const id = (draft.data as { id: string }).id;
  const edit = call("edit_note", { id, revision: 1, quote: "Первая", replacement: "Свежая" });
  assert.equal(store.history(id).versions.find((v) => v.current)?.agent, profile.name);
  const current = store.get(id)!;
  current.content.content![1].content = [{ type: "text", text: "Правка автора" }];
  current.content.content!.push({ type: "paragraph", content: [{ type: "text", text: "Свежая строка" }] });
  write(current);
  assert.throws(() => undoEvent(store, edit.id), /изменился/);
  assert.equal(store.history(id).versions.find((v) => v.current)?.agent, undefined);
  assert.match(JSON.stringify(store.get(id)), /Правка автора/);
});

test("native clients reuse one notebook grant without inheriting services, devices or subscriptions", async (t) => {
  const { store, user, reviews } = setup(t);
  const scope = saveProfile(store, {
    ...emptyProfile("agent"),
    runtime: randomUUID(),
    instructions: "Private behavior",
    skills: [{ name: "Internal", text: "Private", enabled: true }],
    services: [{ name: "calendar", mode: "allow" }],
    devices: [
      {
        device: randomUUID(),
        actions: { open: "allow", theme: "ask", shortcut: "deny", sync: "deny", update: "deny" },
      },
    ],
    rules: [{ root: reviews.id, tree: true, actions: accessPresets.read.actions }],
  });
  const internal = newThread(store, scope, "Чат", { runtime: scope.runtime }, "done");
  const resource = origin + "/mcp";
  const cookie = "doompile_session=" + identities().issue(user.id, "web").token;
  const post = (url: string, body: Record<string, string>) =>
    new Request(url, { method: "POST", headers: { cookie, origin }, body: new URLSearchParams(body) });
  for (const [client_id, redirect_uri, client] of [
    ["https://chatgpt.com/oauth/codex/client.json", "http://127.0.0.1:38001/callback", "Codex"],
    ["https://claude.ai/oauth/claude-code-client-metadata", "http://localhost:4218/callback", "Claude Code"],
  ]) {
    const code_verifier = opaque();
    const start = (uri: string, id = client_id) =>
      authorize(
        new Request(
          origin +
            "/api/mcp/authorize?" +
            new URLSearchParams({
              redirect_uri: uri,
              client_id: id,
              resource,
              state: opaque(),
              response_type: "code",
              scope: "notes offline_access",
              code_challenge_method: "S256",
              code_challenge: createHash("sha256").update(code_verifier).digest("base64url"),
            }),
        ),
      );
    for (const bad of [
      "http://127.0.0.1.example.org:38001/callback",
      "http://localhost:621/callback",
      "http://localhost:65536/callback",
      "http://localhost:4001/other",
      "http://0.0.0.0:4001/callback",
      redirect_uri + "?next=remote",
      redirect_uri + "#fragment",
      redirect_uri.replace("//", "//user@"),
    ])
      assert.equal(start(bad).status, 400);
    assert.equal(start(redirect_uri, client_id + "?bad").status, 400);
    const location = start(redirect_uri).headers.get("location")!;
    const html = await (await consent(new Request(location, { headers: { cookie } }))).text();
    assert.ok(html.includes(client));
    assert.doesNotMatch(html, /Private behavior/);
    const binding = html.match(/name="binding" value="([^"]+)"/)![1];
    const accepted = await consent(
      post(location, { binding, choice: "yes", profile: scope.id + "." + scope.version }),
    );
    const callback = new URL(accepted.headers.get("location")!);
    assert.equal(callback.origin + callback.pathname, redirect_uri);
    const response = await token(
      post(origin + "/api/mcp/token", {
        grant_type: "authorization_code",
        code: callback.searchParams.get("code")!,
        client_id,
        redirect_uri,
        resource,
        code_verifier,
      }),
    );
    assert.equal(response.status, 200);
    const authorization = "Bearer " + (await response.json()).access_token;
    const req = new Request(resource, { headers: { authorization } });
    const session = mcpPrincipal(req)!;
    assert.deepEqual(session.profile, {
      ...scope,
      channel: "mcp",
      runtime: null,
      instructions: "",
      skills: [],
      devices: [],
      services: [],
    });
    const invoke = async (method: string, name?: string) =>
      mcp(
        new Request(resource, {
          method: "POST",
          headers: { authorization, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { name, arguments: {} } }),
        }),
      );
    const list = await (await invoke("tools/list")).json();
    assert.deepEqual(
      list.result.tools.map((v: { name: string }) => v.name),
      ["search", "fetch", "backlinks", "list_notes", "read_task_activity", "decision"],
    );
    const result = await (await invoke("tools/call", "list_notes")).json();
    assert.ok(!result.result.isError);
    assert.deepEqual(threadAccess(store, getThread(store, session.id)), session.profile);
    assert.equal(connectedClients(user.id, [scope])[0].client, client);
    revokeConnection(user.id, session.id);
    assert.ok(!mcpPrincipal(req));
    assert.equal((await invoke("tools/call", "list_notes")).status, 401);
    assert.deepEqual(threadAccess(store, internal), scope);
  }
});
test("editing from an internal chat credits the chosen name while retaining grant ownership", async (t) => {
  const { store, reviews, rules, call } = setup(t);
  const profile = saveProfile(store, { ...emptyProfile("agent"), name: "Work", rules });
  const thread = newThread(store, profile, "Void", { runtime: null }, "done");
  await saveIdentity(store, { revision: 0, avatar: "", name: "Шторм" });
  const edit = call("create_note", { title: "Идеи", parentId: reviews.id, requestId: "draft" }, thread.id);
  const { id } = edit.data as { id: string };
  assert.equal(store.history(id).versions.find((v) => v.current)?.agent, "Шторм");
  assert.equal(
    store.db.prepare("SELECT profile FROM agent_owners WHERE note=?").get(id)?.profile,
    profile.id,
  );
});
