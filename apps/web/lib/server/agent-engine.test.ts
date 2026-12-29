import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { POST } from "../../app/api/v2/agents/route";
import { preset, forWorkspace, levelTitle } from "../../../../packages/app/src/agent-policy";
import { accessPresets, emptyProfile } from "../../../../packages/app/src/agents";
import { notes, parseNote } from "./notes";
import { files } from "./files";
import { testEnvironment } from "./test-accounts";
import { events, expireWork, getThread, newThread, saveProfile, setStatus } from "./agent-store";
import { pendingService, perform } from "./agent-commands";
import { invocation } from "./agent-tools";
import { repair } from "../../../../infra/agent/repair.mjs";
import { submit, tickets } from "./agent-work";

const origin = "https://doompile.example.test";
async function fixture(t: TestContext) {
  const env = testEnvironment();
  const account = env.account();
  const store = notes(account.user.id);
  const old = { ...process.env };
  process.env.DOOMPILE_AGENT_SOCKET = join(env.directory, "test.sock");
  process.env.DOOMPILE_ADMIN_EMAIL = account.user.email;
  delete process.env.DOOMPILE_ADMIN_USER_ID;
  let external = 0;
  let runs = 0;
  let behavior = "service";
  const bbId = randomUUID();
  const requests: { input: string; instructions: string; id: string; tools: { name: string }[] }[] = [];
  const server = createServer((socket) => {
    socket.on("error", () => {});
    const send = (data: unknown) => socket.write(JSON.stringify(data) + "\n");
    createInterface({ input: socket }).on("line", (line) => {
      const msg = JSON.parse(line);
      if (msg.method === "bb_list")
        send({
          result: { cursor: null, items: [{ kind: "bb", label: "Встреча bb", id: bbId, revision: 123 }] },
        });
      if (msg.method === "bb_read")
        send({
          result: {
            kind: "bb",
            label: "Встреча bb",
            id: bbId,
            revision: 123,
            messages: [{ role: "user", text: "Задачи с обсуждения bb" }],
            truncated: false,
          },
        });
      if (msg.method === "login")
        send({
          result:
            msg.provider === "claude"
              ? { url: "https://claude.ai/oauth/authorize?fixture=1" }
              : { code: "DEMO-123", url: "https://auth.openai.com/codex/device" },
        });
      if (msg.method === "authorize") send({ result: true });
      if (msg.method === "quota")
        send({ result: { checkedAt: Date.now(), windows: [{ minutes: 300, used: 15 }] } });
      if (["status", "attach"].includes(msg.method))
        send({ result: { status: "ready", services: [{ id: "mail", name: "Mail", tools: 3 }] } });
      if (msg.method === "forget") send({ result: true });
      if (msg.method === "service") {
        external++;
        assert.equal(msg.call.args.tool, "create_draft");
        send({ result: { value: { draft: 37 } } });
      }
      if (msg.method === "run") {
        requests.push(msg);
        const input = JSON.parse(msg.input);
        runs++;
        assert.doesNotMatch(msg.input, /private context/);
        if (msg.develop) {
          send({
            result: {
              final: "Готово",
              proposal: { revision: "a".repeat(40), patch: "--- a/fixture\n+++ b/fixture\n" },
            },
          });
          return;
        }
        if (behavior === "clarify") {
          behavior = "privacy";
          send({
            ref: 1,
            tool: "ask_user",
            args: { question: "На какой день?", options: ["Сегодня", "Завтра"] },
          });
          return;
        }
        if (behavior === "privacy" || behavior === "requestScreen") {
          const scope = behavior === "privacy" ? "daily" : "screen";
          behavior = "finish";
          send({ ref: 1, tool: "request_access", args: { reason: "Для сводки за день", scope } });
          return;
        }
        if (behavior === "refreshView") {
          behavior = "finish";
          send({ ref: 1, tool: "inspect_view", args: { refresh: true } });
          return;
        }
        if (behavior === "hold") return;
        if (input.continuation) {
          if (behavior === "service") assert.equal(input.continuation.result.draft, 37);
          send({ result: { final: "Готово" } });
        } else if (behavior === "first") {
          assert.deepEqual(
            msg.tools.map((t: { name: string }) => t.name),
            ["capabilities", "ask_user", "update_plan", "request_access"],
          );
          assert.deepEqual(input.services, []);
          assert.equal(input.device, undefined);
          assert.equal(input.selection, undefined);
          send({ result: { final: "Готово" } });
        } else if (behavior === "preview") {
          assert.equal(input.preview, true);
          assert.equal(input.selection, undefined);
          assert.equal(input.device, undefined);
          assert.deepEqual(input.services, []);
          assert.deepEqual(msg.tools, []);
          assert.match(msg.instructions, /Короткие ответы/);
          send({ result: { final: "Пример ответа" } });
        } else if (behavior === "service") {
          send({ step: "Проверяю список" });
          send({ ref: 1, tool: "service_call", args: { service: "forbidden", tool: "send", args: {} } });
        } else if (behavior === "selection") {
          assert.deepEqual(input.selection, { text: "Original" });
          assert.deepEqual(
            msg.tools.map((t: { name: string }) => t.name),
            ["capabilities", "ask_user", "update_plan", "request_access", "edit_selection"],
          );
          send({ ref: 1, tool: "edit_selection", args: { replacement: "Revised" } });
        } else if (behavior === "device") {
          send({ ref: 1, tool: "control_device", args: { action: "theme", value: "dark" } });
          behavior = "finish";
        } else send({ result: { final: "Готово" } });
      } else if (msg.ref === 1 && behavior === "selection") {
        assert.equal(msg.ok, false);
        send({ result: { final: "Сравни варианты." } });
      } else if (msg.ref === 1) {
        assert.equal(msg.ok, false);
        send({
          ref: 2,
          tool: "service_call",
          args: { service: "mail", tool: "create_draft", args: { subject: "Meeting" } },
        });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(process.env.DOOMPILE_AGENT_SOCKET, resolve));
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await delay(20);
    for (const key of [
      "DOOMPILE_AGENT_SOCKET",
      "DOOMPILE_AGENT_PRIMARY_SOCKET",
      "DOOMPILE_AGENT_POOL_SOCKET",
      "DOOMPILE_ADMIN_EMAIL",
      "DOOMPILE_ADMIN_USER_ID",
    ]) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
    env.cleanup();
  });
  const call = async (action: string, value?: unknown, status = 200, who = account) => {
    const response = await POST(
      new Request(origin + "/api/v2/agents", {
        method: "POST",
        headers: {
          authorization: "Bearer " + who.token,
          ...(action === "avatar" ? { "x-doompile-avatar": "1" } : {}),
          "content-type": "application/json",
          "x-doompile-user-id": who.user.id,
        },
        body: JSON.stringify({ action, value }),
      }),
    );
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const { id: runtime } = await call("connect", "Личный");
  assert.doesNotMatch(JSON.stringify(await call("snapshot")), /DEMO-123/);
  await call("status", runtime);
  const until = async (id: string, state: string) => {
    for (let i = 0; i < 200 && getThread(store, id).status !== state; i++) await delay(10);
    assert.equal(getThread(store, id).status, state, JSON.stringify(events(store, id)));
    return events(store, id);
  };
  return {
    store,
    user: account.user,
    call,
    env,
    runtime,
    until,
    profile: { ...emptyProfile("agent"), runtime },
    requests,
    runCount: () => runs,
    external: () => external,
    mode: (s: string) => {
      behavior = s;
    },
  };
}

function stamp(p: { id: string; version: number }) {
  return { id: p.id, version: p.version };
}
test("a single owner policy replaces old grants by version without union, active jobs or loss of conversations", async (t) => {
  const { call, mode, profile, store, until, runtime } = await fixture(t);
  const old = await call("profile", { ...profile, name: "Личный", enabled: false });
  const prev = await call("profile", {
    ...profile,
    name: "Личный",
    rules: [{ root: "*", tree: true, actions: accessPresets.editor.actions }],
  });
  const outside = await call("profile", emptyProfile("mcp"));
  mode("hold");
  const task = await call("send", {
    profile: prev.id,
    version: prev.version,
    text: "Останется в истории",
    requestId: randomUUID(),
  });
  await until(task.id, "running");
  const next = preset("create", prev);
  await call("access", { policy: next, previous: [stamp(prev)] }, 409);
  await call("access", { policy: next, previous: [stamp(prev), { id: old.id, version: 55 }] }, 409);
  await call("profile", next, 403);
  const p = await call("access", { policy: next, previous: [stamp(prev), stamp(old)] });
  assert.equal(p.version, 2);
  assert.equal(levelTitle(p), "Только создание");
  assert.equal(getThread(store, task.id).status, "stopped");
  const { events: log, profiles } = await call("snapshot", { selected: task.id });
  assert.equal(log[0].text, "Останется в истории");
  assert.deepEqual(
    profiles.map((v: typeof p) => v.id),
    [prev.id, outside.id],
  );
  await call("deleteAccess", stamp(p), 409);
  await call("profile", profile, 409);
  await call(
    "send",
    { runtime, profile: prev.id, version: prev.version, text: "Дубль", requestId: randomUUID() },
    403,
  );
  await call("deleteAccess", stamp(outside));
  assert.equal((await call("snapshot")).profiles.length, 1);
});
test("asking, choosing, granting and continuing are distinct owner actions and re-evaluate the exact same turn", async (t) => {
  const { call, mode, requests, runtime, until } = await fixture(t);
  const p = await call("access", { policy: preset("create"), previous: [] });
  const device = randomUUID();
  await call("badge", { device, register: { id: device, name: "Mac", actions: ["open", "theme"] } });
  const message = {
    profile: p.id,
    version: p.version,
    runtime,
    text: "Собери сводку",
    requestId: randomUUID(),
    device,
    view: { page: "daily", date: "2026-12-29" },
  };
  await call("send", { ...message, view: { ...message.view, password: "no" } }, 400);
  mode("clarify");
  const { id } = await call("send", message);
  const question = (await until(id, "waiting")).at(-1)!;
  assert.equal(question.kind, "question");
  assert.deepEqual(question.options, ["Сегодня", "Завтра"]);
  assert.equal(JSON.parse(requests[0].input).screen.needsAccess, "daily");
  await call("decision", { id: question.id, accept: true }, 403);
  const policy = preset("full", p);
  await call("access", { policy, previous: [stamp(p)], resume: question.id }, 403);
  await call("answer", { id: question.id, text: "Завтра" });
  const access = (await until(id, "waiting")).at(-1)!;
  assert.equal(access.kind, "access");
  assert.equal(JSON.parse(requests[1].input).activity.at(-1).text, "Завтра");
  await call("answer", { id: question.id, text: "Повтор" }, 403);
  await call("answer", { id: access.id, text: "Да" }, 403);
  assert.equal((await call("snapshot")).profiles[0].version, p.version);
  const updated = await call("access", { policy, previous: [stamp(p)], resume: access.id });
  const log = await until(id, "done");
  assert.equal(log.filter((e) => e.kind === "answer").length, 2);
  assert.equal(log.find((e) => e.id === access.id)?.status, "accepted");
  assert.equal(
    requests[0].tools.some((t) => t.name === "read_day"),
    false,
  );
  assert.ok(requests.at(-1)?.tools.some((t) => t.name === "read_day"));
  assert.equal(JSON.parse(requests.at(-1)!.input).screen.needsAccess, undefined);
  await call("access", { policy, previous: [stamp(p)], resume: access.id }, 403);
  await call("send", { thread: id, version: updated.version, text: "Продолжи", requestId: randomUUID() });
  await until(id, "done");
  assert.equal(JSON.parse(requests.at(-1)!.input).screen, undefined);
});
test("only explicit view sharing supports refresh on the sending session and disappears on detach", async (t) => {
  const { call, mode, requests, runtime, until, store } = await fixture(t);
  const p = await call("access", { policy: preset("full"), previous: [] });
  const device = randomUUID();
  await call("badge", { device, register: { id: device, name: "Тест", actions: ["open"] } });
  const turn = {
    profile: p.id,
    version: p.version,
    runtime,
    device,
    text: "Что у меня открыто?",
    requestId: randomUUID(),
  };
  mode("requestScreen");
  const { id } = await call("send", turn);
  const ask = (await until(id, "waiting")).at(-1)!;
  assert.equal(ask.scope, "screen");
  assert.equal(
    requests.at(-1)?.tools.some((t) => t.name === "inspect_view"),
    false,
  );
  mode("refreshView");
  const view = {
    page: "profile",
    section: "appearance",
    theme: "dark",
    keys: { search: "S" },
    date: "2026-12-29",
  };
  await call("answer", { id: ask.id, view, device: randomUUID() }, 403);
  await call("answer", { id: ask.id, view, device });
  await until(id, "device");
  assert.equal(JSON.parse(requests.at(-1)!.input).screen.theme, "dark");
  const command = (await call("badge", { device })).commands[0];
  assert.equal(command.action, "view");
  await call("ack", {
    id: command.id,
    device,
    result: "ok",
    view: { page: "tasks", date: view.date, tasks: [] },
  });
  await until(id, "done");
  assert.equal(JSON.parse(requests.at(-1)!.input).screen.page, "tasks");
  assert.equal(store.db.prepare("SELECT 1 FROM agent_views").get(), undefined);
  mode("privacy");
  await call("send", { thread: id, text: "Заново", requestId: randomUUID(), device });
  const pending = (await until(id, "waiting")).at(-1)!;
  await call("answer", { id: pending.id });
  assert.equal((await until(id, "done")).find((e) => e.id === pending.id)?.status, "rejected");
  assert.equal(JSON.parse(requests.at(-1)!.input).screen, undefined);
});
test("bb is a selected host Codex attachment only, never persisted as text, browsed by the agent or shared with a second account", async (t) => {
  const { call, mode, requests, runtime, until, env } = await fixture(t);
  mode("finish");
  process.env.DOOMPILE_AGENT_PRIMARY_SOCKET = process.env.DOOMPILE_AGENT_SOCKET;
  const primary = await call("connect", { name: "Основной", provider: "codex", target: "primary" });
  const other = env.account("outside");
  const p = await call("access", { policy: forWorkspace(), previous: [] });
  await call("bb", { id: runtime }, 403);
  await call("bb", { id: primary.id }, 403, other);
  const refs = (await call("bb", { id: primary.id })).items;
  const turn = {
    runtime,
    text: "Сверь баги",
    profile: p.id,
    version: p.version,
    requestId: randomUUID(),
    references: refs,
  };
  await call("send", turn, 403);
  const { id } = await call("send", { ...turn, runtime: primary.id });
  const log = await until(id, "done");
  assert.doesNotMatch(JSON.stringify(log), /Задачи с обсуждения/);
  assert.match(requests.at(-1)!.input, /Задачи с обсуждения/);
  assert.equal(
    requests.at(-1)!.tools.some((t) => t.name.includes("bb")),
    false,
  );
  await call("send", { thread: id, text: "Спасибо", requestId: randomUUID() });
  await until(id, "done");
  assert.doesNotMatch(requests.at(-1)!.input, /Задачи с обсуждения/);
});
test("the primary subscription is admin-only and different verified users get only their own container", async (t) => {
  const { call, env, mode, requests, until } = await fixture(t);
  mode("finish");
  const other = env.account("another-owner");
  process.env.DOOMPILE_AGENT_PRIMARY_SOCKET = process.env.DOOMPILE_AGENT_SOCKET;
  process.env.DOOMPILE_AGENT_POOL_SOCKET = process.env.DOOMPILE_AGENT_SOCKET;
  const request = { name: "Сервер", provider: "codex", target: "primary" };
  const data = await call("snapshot", undefined, 200, other);
  assert.equal(data.primary, false);
  assert.equal(data.isolated, true);
  await call("connect", request, 403, other);
  const primary = await call("connect", request);
  await call("connect", { ...request, name: "Сервер 2" }, 400);
  assert.equal((await call("snapshot")).runtimes.at(-1).target, "primary");
  assert.equal((await call("quota", primary.id)).windows[0].used, 15);
  await call("quota", primary.id, 403, other);
  const external = await call("connect", { ...request, target: "isolated", provider: "claude" }, 200, other);
  assert.ok(external.url.startsWith("https://claude.ai/"));
  await call("authorize", { id: external.id, code: "test-confirmation" }, 403);
  await call("authorize", { id: external.id, code: "test-confirmation" }, 200, other);
  await call("status", external.id, 200, other);
  await call(
    "send",
    { text: "Новая панель", runtime: external.id, requestId: randomUUID(), support: true, develop: true },
    403,
    other,
  );
  await call(
    "send",
    { text: "Обычный чат", runtime: primary.id, requestId: randomUUID(), starter: true, develop: true },
    403,
  );
  const task = await call("send", {
    text: "Новая панель",
    runtime: primary.id,
    requestId: randomUUID(),
    support: true,
    develop: true,
  });
  const log = await until(task.id, "done");
  assert.equal(log.at(-2)?.kind, "ticket");
  assert.ok(log.at(-2)?.detail?.includes("--- a/"));
  assert.equal(requests.at(-1)?.tools.length, 0);
  assert.equal((await call("snapshot", undefined, 200, other)).runtimes.length, 1);
  await call("disconnect", primary.id);
  assert.equal((await call("status", external.id, 200, other)).status, "ready");
});
test("identity uses optimistic updates and applies to the same agent in tickets and tasks", async (t) => {
  const { call, mode, requests, until, runtime } = await fixture(t);
  mode("finish");
  const identity = (await call("overview")).identity;
  assert.equal(identity.name, "Void");
  const saved = await call("identity", { ...identity, name: "Шторм", avatar: "🪐" });
  assert.equal(saved.revision, 1);
  assert.deepEqual((await call("snapshot")).identity, saved);
  await call("identity", { ...identity, name: "Stale" }, 409);
  await call("identity", { ...saved, avatar: "https://bad.example/pixel.png" }, 400);
  await call("identity", { ...saved, avatar: "data:image/png;base64,dGVzdA==" }, 400);
  await call("avatar", "data:image/png;base64,iVBORw0KGgo=", 400);
  for (const support of [true, false]) {
    const task = await call("send", {
      support,
      runtime,
      text: "Проверь",
      requestId: randomUUID(),
      ...(!support ? { starter: true } : {}),
    });
    await until(task.id, "done");
    assert.equal(JSON.parse(requests.at(-1)!.input).agent, "Шторм");
  }
});
test("mentions verify ownership, revision and scope, and only the latest message attaches content", async (t) => {
  const { call, env, mode, requests, until, profile, store, runtime, user } = await fixture(t);
  mode("finish");
  const id = randomUUID(),
    other = randomUUID(),
    stamp = new Date().toISOString();
  for (const key of [id, other])
    store.save(
      parseNote(
        {
          id: key,
          title: "Пример",
          createdAt: stamp,
          updatedAt: stamp,
          content: {
            type: "doc",
            attrs: { editorVersion: 2, ...(key === other ? { person: true } : {}) },
            content: [
              { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Пример" }] },
              {
                type: "paragraph",
                content: [{ type: "text", text: key === id ? "строка заметки" : "описание человека" }],
              },
            ],
          },
        },
        key,
      ),
      0,
    );
  const owner = files(user.id);
  const outsider = files(env.account("elsewhere").user.id);
  t.after(() => {
    owner.close();
    outsider.close();
  });
  const upload = async (drive: typeof owner, name: string) => {
    const data = "файл для задачи";
    const file = randomUUID();
    await drive.upload(
      file,
      new Request(origin, {
        method: "PUT",
        headers: {
          "X-Doompile-Filename": encodeURIComponent(name),
          "content-type": "application/octet-stream",
          "content-length": String(Buffer.byteLength(data)),
        },
        body: data,
      }),
    );
    return { kind: "file", id: file };
  };
  const file = await upload(owner, "Бриф.md"),
    binary = await upload(owner, "Договор.pdf"),
    foreign = await upload(outsider, "Foreign.txt");
  assert.equal((await call("files")).length, 2);
  const note = { kind: "note", id, revision: 1 },
    person = { kind: "person", id: other, revision: 1 };
  const send = (references: unknown[], status = 200) =>
    call("send", { text: "Прочитай", requestId: randomUUID(), starter: true, runtime, references }, status);
  await send([foreign], 404);
  await send([{ ...note, revision: 4 }], 409);
  await send([{ ...note, label: "forged" }], 400);
  await send([note, note], 400);
  const thread = await send([note, person, file, binary]);
  const log = await until(thread.id, "done");
  assert.equal(log[0].references?.length, 4);
  assert.doesNotMatch(JSON.stringify(log), /строка заметки|файл для задачи/);
  const context = JSON.parse(requests.at(-1)!.input).references;
  assert.match(context[0].text, /строка заметки/);
  assert.match(context[1].text, /описание человека/);
  assert.equal(context[2].text, "файл для задачи");
  assert.equal(context[3].metadataOnly, true);
  assert.equal(context[0].id, undefined);
  await call("send", { text: "Ещё", requestId: randomUUID(), thread: thread.id });
  await until(thread.id, "done");
  assert.deepEqual(JSON.parse(requests.at(-1)!.input).references, []);
  const locked = await call("profile", {
    ...profile,
    name: "Согласование",
    rules: [{ root: id, tree: true, actions: { ...accessPresets.read.actions, read: "ask" } }],
  });
  const restricted = (target: unknown, status = 200) =>
    call(
      "send",
      {
        text: "Проверь",
        requestId: randomUUID(),
        runtime,
        profile: locked.id,
        version: locked.version,
        references: [target],
      },
      status,
    );
  await restricted(person, 403);
  const asked = await restricted(note);
  await until(asked.id, "done");
  assert.deepEqual(JSON.parse(requests.at(-1)!.input).references, [
    { id, kind: "note", requiresApproval: true, tool: "fetch" },
  ]);
  await call("send", { text: "Заявка", support: true, requestId: randomUUID(), references: [note] }, 403);
});

test("two sets of rights on one subscription never pool folders, service tools or conversation history", async (t) => {
  const { call, runtime, store, mode, profile, until, requests } = await fixture(t);
  mode("finish");
  const create = (title: string, parentId?: string) => {
    const id = randomUUID(),
      date = new Date().toISOString();
    store.save(
      parseNote(
        {
          id,
          title,
          createdAt: date,
          updatedAt: date,
          content: {
            type: "doc",
            attrs: { editorVersion: 2, ...(parentId ? { parentId } : {}) },
            content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] }],
          },
        },
        id,
      ),
      0,
    );
    return id;
  };
  const make = async (name: string, mail: boolean) => {
    const folder = create(name);
    const note = create("Запись " + name, folder);
    const assistant = await call("profile", {
      ...profile,
      name,
      instructions: "Инструкция " + name,
      rules: [{ root: folder, tree: true, actions: accessPresets.read.actions }],
      services: mail ? [{ name: "mail", mode: "ask" }] : [],
    });
    const thread = await call("send", {
      profile: assistant.id,
      version: assistant.version,
      requestId: randomUUID(),
      text: "Сообщение " + name,
    });
    await until(thread.id, "done");
    return { folder, note, name, assistant, thread };
  };
  const work = await make("Проекты", true);
  const diary = await make("Дневник", false);
  for (const [own, other] of [
    [work, diary],
    [diary, work],
  ]) {
    const read = (id: string) => perform(store, own.thread.id, invocation("fetch", { id }), origin);
    const result = perform(store, own.thread.id, invocation("search", { query: "Запись" }), origin);
    assert.deepEqual(
      (result.data as { results: { id: string }[] }).results.map((n) => n.id),
      [own.note],
    );
    assert.ok(JSON.stringify(read(own.note).data).includes(own.name));
    for (const id of [other.folder, other.note]) assert.throws(() => read(id), /недоступна/);
    await call(
      "send",
      { thread: own.thread.id, profile: other.assistant.id, text: "Продолжи", requestId: randomUUID() },
      403,
    );
    await call("send", { thread: own.thread.id, text: "Продолжи", requestId: randomUUID() });
    await until(own.thread.id, "done");
    const request = requests.at(-1)!;
    assert.equal(request.id, runtime);
    assert.ok(request.input.includes("Сообщение " + own.name));
    assert.ok(request.instructions.includes("Инструкция " + own.name));
    assert.ok(!JSON.stringify(request).includes(other.name));
    assert.equal(
      request.tools.some((tool) => tool.name === "service_call"),
      own === work,
    );
  }
  assert.throws(() =>
    perform(store, diary.thread.id, invocation("service_tools", { service: "mail" }), origin),
  );
  await call("profile", { ...work.assistant, enabled: false });
  assert.throws(() => perform(store, work.thread.id, invocation("fetch", { id: work.note }), origin));
  assert.ok(perform(store, diary.thread.id, invocation("fetch", { id: diary.note }), origin).data);
});

test("a legacy starter refuses disabled or duplicate policies and keeps external access separate", async (t) => {
  const { call, env, runtime, profile, mode, runCount, until } = await fixture(t);
  mode("first");
  const mcp = await call("profile", { ...emptyProfile("mcp"), instructions: "private context" });
  const disabled = await call("profile", { ...profile, enabled: false, instructions: "private context" });
  const stale = await call("profile", {
    ...profile,
    expires: Date.now() - 1,
    instructions: "private context",
  });
  const other = env.account("second");
  const first = { text: "Проверь идею", requestId: randomUUID(), runtime, starter: true };
  for (const extra of [
    { runtime: undefined },
    { version: 0 },
    { profile: mcp.id },
    { support: true },
    { preview: true },
    { thread: randomUUID() },
    { device: randomUUID() },
  ])
    await call("send", { ...first, ...extra }, 403);
  await call("send", first, 403, other);
  const { id: pending } = await call("connect", "Рабочий");
  await call("send", { ...first, runtime: pending }, 409);
  assert.equal((await call("snapshot")).profiles.length, 3);
  assert.equal(runCount(), 0);
  await call("send", first, 409);
  for (const old of [stale, disabled]) {
    assert.deepEqual(
      (await call("snapshot")).profiles.find((p: typeof old) => p.id === old.id),
      old,
    );
    await call("deleteAccess", { id: old.id, version: old.version });
  }
  const thread = await call("send", first);
  assert.equal(thread.runtime, runtime);
  assert.equal((await call("send", first)).id, thread.id);
  await until(thread.id, "done");
  const { profiles } = await call("snapshot");
  assert.equal(profiles.length, 2);
  for (const untouched of [mcp])
    assert.deepEqual(
      profiles.find((p: typeof mcp) => p.id === untouched.id),
      untouched,
    );
  assert.deepEqual(
    profiles.find((p: typeof mcp) => p.id === thread.profile),
    { ...profile, id: thread.profile, version: 1 },
  );
  await call("send", { ...first, requestId: randomUUID() }, 409);
  assert.equal(runCount(), 1);
  await call("status", pending);
  await call("send", { ...first, requestId: randomUUID(), runtime: pending }, 409);
  await call("send", { thread: thread.id, requestId: randomUUID(), text: "Продолжи" });
  await until(thread.id, "done");
  assert.equal(runCount(), 2);
});

test("a private draft cannot silently pick up permissions added on another device", async (t) => {
  const { call, runtime, profile, runCount } = await fixture(t);
  await call("profile", { ...profile, services: [{ name: "mail", mode: "allow" }] });
  await call("send", { requestId: randomUUID(), text: "Проверь идею", starter: true, runtime }, 409);
  assert.equal(runCount(), 0);
  assert.equal((await call("snapshot")).profiles.length, 1);
});

test("an isolated account can pause, approve an exact call and deliver its result only once", async (t) => {
  const { call, env, profile, external, runCount, until } = await fixture(t);
  const p = await call("profile", { ...profile, services: [{ name: "mail", mode: "ask" }] });
  const message = { profile: p.id, version: p.version, text: "Сделай черновик", requestId: randomUUID() };
  const thread = await call("send", message);
  assert.equal((await call("send", message)).id, thread.id);
  const log = await until(thread.id, "waiting");
  assert.ok(log.some((e) => e.kind === "error" && e.status === "failed"));
  assert.equal(external(), 0);
  const id = log.at(-1)!.id;
  assert.match(log.at(-1)!.detail!, /Meeting/);
  const other = env.account("second");
  await call("decision", { id, accept: true }, 403, other);
  await call("status", profile.runtime, 403, other);
  await call("decision", { id, accept: true });
  await call("decision", { id, accept: true }, 403);
  const done = await until(thread.id, "done");
  assert.equal(external(), 1);
  assert.equal(runCount(), 2);
  assert.equal(done.at(-1)?.text, "Готово");
  assert.ok(done.some((e) => e.kind === "result" && e.detail?.includes("37")));
  const view = await call("snapshot", { selected: thread.id });
  assert.equal(view.threads.length, 1);
  assert.equal(view.threads[0].unread, false);
  await call("disconnect", profile.runtime);
  assert.equal((await call("snapshot")).profiles[0].enabled, false);
});
test("instruction previews have no tools even when the profile normally edits notes and uses services", async (t) => {
  const { call, profile, store, mode, until, external } = await fixture(t);
  mode("preview");
  const p = await call("profile", {
    ...profile,
    instructions: "Короткие ответы",
    rules: [
      {
        root: "*",
        tree: true,
        actions: {
          read: "allow",
          suggest: "allow",
          create: "allow",
          own: "allow",
          edit: "allow",
          move: "allow",
          history: "allow",
          media: "allow",
          trash: "ask",
        },
      },
    ],
    services: [{ name: "mail", mode: "allow" }],
  });
  const request = {
    profile: p.id,
    version: p.version,
    text: "Покажи пример",
    preview: true,
    requestId: randomUUID(),
  };
  await call("send", { ...request, source: { id: randomUUID(), revision: 1, text: "Text" } }, 403);
  const thread = await call("send", request);
  await until(thread.id, "done");
  assert.throws(() => perform(store, thread.id, invocation("search", { query: "" }), origin));
  assert.throws(() => perform(store, thread.id, invocation("service_tools", { service: "mail" }), origin));
  await call("send", { thread: thread.id, text: "Продолжи", requestId: randomUUID() });
  await until(thread.id, "done");
  assert.equal(external(), 0);
});
test("fragment-only chat shares no surrounding text and review writes to the original document", async (t) => {
  const { call, store, profile, mode, until } = await fixture(t);
  mode("selection");
  const id = randomUUID(),
    date = new Date().toISOString();
  store.save(
    parseNote(
      {
        id,
        title: "private context",
        createdAt: date,
        updatedAt: date,
        content: {
          type: "doc",
          attrs: { editorVersion: 2 },
          content: [
            { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "private context" }] },
            { type: "paragraph", content: [{ type: "text", text: "Original" }] },
          ],
        },
      },
      id,
    ),
    0,
  );
  const p = await call("profile", profile);
  const thread = await call("send", {
    profile: p.id,
    version: p.version,
    text: "Сократи",
    source: { id, text: "Original", revision: 1 },
    requestId: randomUUID(),
  });
  const log = await until(thread.id, "waiting");
  assert.equal(log.at(-1)?.kind, "suggestion");
  assert.equal(store.get(id)?.revision, 1);
  // The pending annotation is older than a full page of completed work.
  store.transaction(() => {
    for (let i = 0; i < 66; i++) newThread(store, p, "Отчёт " + i, { runtime: p.runtime }, "done");
  });
  const first = await call("snapshot");
  assert.equal(first.threadCount, 67);
  assert.equal(first.threads.length, 60);
  assert.ok(first.threads.every((row: { id: string }) => row.id !== thread.id));
  const list = { filter: "waiting", query: "ЛИЧНЫЙ context" };
  const pending = await call("snapshot", { list });
  assert.equal(pending.threads.length, 1);
  assert.equal(pending.threads[0].summary.action, "Правка выделения");
  assert.equal(pending.threads[0].summary.account, "Личный");
  assert.equal(pending.threads[0].source, undefined);
  assert.doesNotMatch(JSON.stringify(pending), /Original/);
  const older = await call("threads", { list: { filter: "all", query: "отчет" }, offset: 60 });
  assert.equal(older.length, 6);
  assert.equal(older.at(-1).title, "Отчёт 0");
  const opened = await call("snapshot", { selected: thread.id });
  assert.equal(opened.threads.at(-1).source.text, "Original");
  await call("decision", { id: log.at(-1)?.id, accept: true });
  await until(thread.id, "done");
  assert.equal((await call("snapshot", { list })).threads.length, 0);
  assert.equal(store.get(id)?.revision, 2);
  assert.deepEqual(getThread(store, thread.id).source, { id, text: "Revised", revision: 2 });
  assert.match(JSON.stringify(store.get(id)?.content), /Revised/);
  // The owner changed the quote before a second task reached the agent.
  const conflicting = await call("send", {
    profile: p.id,
    version: p.version,
    text: "Сократи ещё",
    source: { id, text: "Original", revision: 1 },
    requestId: randomUUID(),
  });
  const conflict = (await until(conflicting.id, "done")).find((e) => e.kind === "suggestion");
  assert.equal(conflict?.status, "failed");
  assert.equal(conflict?.before, "Original");
  assert.equal(conflict?.after, "Revised");
  assert.equal(store.get(id)?.revision, 2);
  await call("decision", { id: conflict!.id, accept: true }, 403);
});
test("a device command requires the originating device session and resumes from acknowledgment", async (t) => {
  const { call, profile, mode, until } = await fixture(t);
  mode("device");
  const device = randomUUID();
  await call("badge", { device, register: { id: device, name: "Mac", actions: ["theme"] } });
  const p = await call("profile", {
    ...profile,
    devices: [
      { device, actions: { open: "deny", theme: "allow", sync: "deny", shortcut: "deny", update: "ask" } },
    ],
  });
  const thread = await call("send", {
    profile: p.id,
    version: p.version,
    device,
    text: "Тёмная тема",
    requestId: randomUUID(),
  });
  await until(thread.id, "device");
  const cmd = (await call("badge", { device })).commands[0];
  assert.equal(cmd.value, "dark");
  assert.deepEqual((await call("badge", { device })).commands, []);
  await call("ack", { id: cmd.id, device: randomUUID(), result: "ok" }, 403);
  await call("ack", { id: cmd.id, device, result: "ok" });
  await until(thread.id, "done");
});
test("stopping one turn releases the next queued turn without replay", async (t) => {
  const { call, profile, mode, until, runCount } = await fixture(t);
  mode("hold");
  const p = await call("profile", profile);
  const start = () =>
    call("send", { profile: p.id, version: p.version, text: "Задача", requestId: randomUUID() });
  const first = await start();
  for (let i = 0; i < 50 && !runCount(); i++) await delay(10);
  const second = await start();
  await until(second.id, "queued");
  mode("finish");
  await call("stop", first.id);
  await until(first.id, "stopped");
  await until(second.id, "done");
  assert.equal(runCount(), 2);
});
test("a service request claimed before a crash cannot be replayed after recovery", async (t) => {
  const { call, profile, external, store, runCount } = await fixture(t);
  const p = await call("profile", { ...profile, services: [{ name: "mail", mode: "allow" }] });
  const thread = newThread(store, p, "Draft", { runtime: p.runtime });
  setStatus(store, thread, "running");
  const operation = invocation("service_call", {
    service: "mail",
    tool: "create_draft",
    args: { subject: "Draft" },
  });
  const receipt = perform(store, thread.id, operation, origin);
  assert.equal(pendingService(store, thread.id)?.id, receipt.id);
  assert.throws(() => pendingService(store, thread.id));
  store.db.prepare("UPDATE agent_threads SET lease=?,expires=1 WHERE id=?").run(randomUUID(), thread.id);
  expireWork(store);
  assert.equal(getThread(store, thread.id).status, "failed");
  assert.equal(events(store, thread.id).find((e) => e.id === receipt.id)?.status, "cancelled");
  assert.equal(pendingService(store, thread.id), null);
  await call("decision", { id: receipt.id, accept: true }, 403);
  assert.equal(external(), 0);
  assert.equal(runCount(), 0);
});
test("separate ChatGPT connections keep their own queues and cannot be substituted", async (t) => {
  const { call, profile, mode, until, runCount } = await fixture(t);
  const { id: work } = await call("connect", "Работа");
  await call("status", work);
  const personal = await call("profile", profile);
  const other = await call("profile", { ...profile, name: "Рабочий", runtime: work });
  const start = (p: typeof personal, runtime: string, status = 200) =>
    call(
      "send",
      { profile: p.id, version: p.version, runtime, text: "Сводка", requestId: randomUUID() },
      status,
    );
  await start(personal, work, 403);
  mode("hold");
  const a = await start(personal, profile.runtime);
  for (let i = 0; i < 100 && !runCount(); i++) await delay(10);
  mode("finish");
  const b = await start(other, work);
  await until(b.id, "done");
  await until(a.id, "running");
  await call("disconnect", profile.runtime);
  await until(a.id, "stopped");
  await until(b.id, "done");
  assert.equal(runCount(), 2);
});
test("private complaints are deduplicated and telemetry rejects free text, URLs and notes", (t) => {
  const env = testEnvironment();
  t.after(() => env.cleanup());
  const store = notes(env.account().user.id);
  const report = {
    text: "Слетает тема",
    support: true,
    diagnostic: {
      platform: "web",
      version: "r20261226t112345z-1234abcdef56",
      os: "unknown",
      sync: "saved",
      recent: [{ name: "sync_ok", secondsAgo: 15 }],
    },
  };
  const send = (extra: object = {}) => submit(store, { ...report, ...extra, requestId: randomUUID() }, false);
  assert.throws(() => send({ diagnostic: { ...report.diagnostic, url: "https://private.test" } }));
  assert.throws(() => send({ diagnostic: { ...report.diagnostic, version: "private sentence" } }));
  assert.throws(() =>
    send({ diagnostic: { ...report.diagnostic, recent: [{ name: "secret", secondsAgo: 1 }] } }),
  );
  assert.throws(() => send({ source: { id: randomUUID(), text: "private", revision: 1 } }));
  const complaint = send();
  assert.equal(complaint.ticket, send().ticket);
  assert.equal(tickets(store).length, 1);
  assert.equal(events(store, complaint.id).at(-1)?.kind, "ticket");
  assert.throws(() => saveProfile(store, { ...emptyProfile("support"), daily: true }));
  const refs = repair(env.directory);
  assert.equal(refs.length, 1);
  assert.doesNotMatch(JSON.stringify(refs), /Слетает|sync_ok/);
  const ref = complaint.id;
  assert.match(JSON.stringify(repair(env.directory, "show", ref)), /Слетает тема/);
  repair(env.directory, "claimed", ref);
  assert.throws(() => repair(env.directory, "claimed", ref));
  assert.equal(tickets(store)[0].status, "claimed");
  repair(env.directory, "testing", ref);
  assert.throws(() => repair(env.directory, "released", ref, "old-build", "new-build"));
  repair(env.directory, "released", ref, "new-build", "new-build");
  assert.deepEqual(repair(env.directory), []);
  assert.equal(events(store, complaint.id).at(-1)?.detail, "new-build");
});
