import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeFixture } from "./claude-fixture.mjs";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { claudeWork } from "./claude.mjs";
import { claudeLimits, codexLimits } from "./limits.mjs";
import { bbHistory } from "./codex.mjs";
import { maintenance } from "./project.mjs";
test("host bb attachments request summary items only and exclude foreign sessions, agent workers and tool output", async () => {
  const header = {
    originator: "bb",
    source: "vscode",
    path: "/test/sessions/abc",
    id: "abcd1234-0000-0000-0000-000000000000",
    updatedAt: 1,
    preview: "Задача",
  };
  let metadata = header;
  const client = {
    async request(method, params) {
      if (method === "thread/list")
        return {
          data: [
            header,
            { ...header, originator: "other" },
            { ...header, parentThreadId: "parent" },
            { ...header, path: "/test/archived_sessions/abc" },
          ],
        };
      if (method === "thread/read") {
        assert.equal(params.includeTurns, false);
        return { thread: metadata };
      }
      assert.equal(method, "thread/turns/list");
      assert.equal(params.itemsView, "summary");
      return {
        data: [
          {
            items: [
              {
                type: "userMessage",
                content: [
                  { type: "text", text: "# AGENTS.md instructions secret" },
                  { type: "text", text: "Обнови" },
                  { type: "image", text: "secret" },
                ],
              },
              { type: "reasoning", text: "secret" },
              { type: "commandExecution", text: "secret" },
              { type: "agentMessage", phase: "commentary", text: "secret" },
              { type: "agentMessage", phase: "final_answer", text: "Готово" },
            ],
          },
        ],
      };
    },
  };
  const list = await bbHistory(client, { method: "bb_list" });
  assert.equal(list.items.length, 1);
  assert.doesNotMatch(JSON.stringify(list), /sessions/);
  const request = { method: "bb_read", threadId: header.id, revision: 1 };
  const { messages } = await bbHistory(client, request);
  assert.deepEqual(messages, [
    { role: "user", text: "Обнови" },
    { role: "assistant", text: "Готово" },
  ]);
  await assert.rejects(bbHistory(client, { ...request, revision: 2 }), /chat_changed/);
  metadata = { ...header, originator: "codex_cli_rs" };
  await assert.rejects(bbHistory(client, request), /chat_unavailable/);
});
const temporary = async (t) => {
  const home = await mkdtemp(join(tmpdir(), "doompile-void-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
};
test("subscription telemetry retains measured values and reset times only", () => {
  const seconds = Math.floor(Date.now() / 1000) + 3600;
  assert.deepEqual(
    codexLimits({
      rateLimits: {
        primary: { usedPercent: 72, windowDurationMins: 300, resetsAt: seconds, email: "hidden" },
      },
    }),
    [{ used: 72, minutes: 300, resetsAt: seconds * 1000 }],
  );
  const first = claudeLimits({
    rate_limit_info: { rateLimitType: "seven_day", utilization: 0.25, resetsAt: seconds },
  });
  assert.equal(first[0].used, 25);
  assert.deepEqual(claudeLimits({ rate_limit_info: { status: "allowed" } }, first), first);
  assert.deepEqual(
    claudeLimits({ rate_limits: { five_hour: { used_percentage: 86 } } }, first).map((w) => w.used),
    [86, 25],
  );
  assert.deepEqual(claudeLimits({}, [{ used: 82, minutes: 300, resetsAt: 1 }]), []);
});
test("maintenance produces an applicable patch from the main commit without changing any working files", async (t) => {
  const repo = await temporary(t);
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: repo, env: { PATH: process.env.PATH, HOME: repo } });
    assert.equal(r.status, 0, r.stderr.toString());
  };
  const path = "packages/app/code.ts";
  const source = "export const color='green';\n";
  await mkdir(join(repo, "packages/app"), { recursive: true });
  await writeFile(join(repo, path), source);
  await writeFile(join(repo, ".env"), "hidden");
  git("init", "-b", "main");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-m", "fixture");
  const work = await maintenance(repo, { tools: [], instructions: "" }, () => {}, AbortSignal.timeout(10000));
  const call = (tool, args) => work.call({ tool, arguments: args });
  assert.equal((await call("project_read", { path: "../../.env" })).ok, false);
  assert.equal((await call("project_read", { path: ".env" })).ok, false);
  assert.deepEqual((await call("project_search", { query: "color" })).data.results, [
    path + ":1:" + source.trim(),
  ]);
  assert.equal((await call("project_read", { path })).data.text, source);
  assert.equal((await call("project_edit", { path, before: "green", after: "red" })).ok, true);
  assert.match((await call("project_read", { path })).data.text, /red/);
  const proposal = await work.result();
  assert.match(proposal.revision, /^[0-9a-f]{40}$/);
  await writeFile(join(repo, "test.patch"), proposal.patch);
  git("apply", "--check", "test.patch");
  assert.equal(await readFile(join(repo, path), "utf8"), source);
});
test(
  "pinned Claude Code sends the granted MCP command through its private turn socket",
  { timeout: 40000 },
  async (t) => {
    const home = await temporary(t);
    const model = await claudeFixture("mcp__doompile__list_notes", {});
    const { turns } = model,
      calls = [];
    t.after(model.close);
    const partials = [];
    const result = await claudeWork(
      { home },
      {
        input: "{}",
        instructions: "Use granted tools.",
        tools: [
          {
            name: "list_notes",
            description: "List notes",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
          },
        ],
      },
      () => {},
      async (p) => {
        calls.push(p.tool);
        return { ok: true, data: "listed_notes_fixture" };
      },
      AbortSignal.timeout(27000),
      model.environment,
      (value) => partials.push(value),
    );
    assert.equal(partials.join(""), "Готово");
    assert.equal(result, "Готово");
    assert.deepEqual(
      turns[0].tools.map((t) => t.name),
      ["mcp__doompile__list_notes"],
    );
    assert.deepEqual(calls, ["list_notes"]);
    assert.match(JSON.stringify(turns[1].messages), /listed_notes_fixture/);
  },
);
