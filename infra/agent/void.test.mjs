import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { claudeWork } from "./claude.mjs";
import { claudeLimits, codexLimits } from "./limits.mjs";
import { maintenance } from "./project.mjs";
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
    const turns = [],
      calls = [];
    const server = createServer(async (req, res) => {
      const parts = [];
      for await (const part of req) parts.push(part);
      if (!req.url.startsWith("/v1/messages") || req.url.startsWith("/v1/messages/count_tokens")) {
        res.writeHead(404);
        res.end();
        return;
      }
      const turn = JSON.parse(Buffer.concat(parts));
      turns.push(turn);
      const first = turns.length === 1;
      const tool = "mcp__doompile__list_notes";
      res.writeHead(200, { "content-type": "text/event-stream" });
      const event = (record) =>
        res.write("event: " + record.type + "\ndata: " + JSON.stringify(record) + "\n\n");
      event({
        type: "message_start",
        message: {
          id: "msg_" + turns.length,
          type: "message",
          role: "assistant",
          model: turn.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 4, output_tokens: 1 },
        },
      });
      event({
        type: "content_block_start",
        index: 0,
        content_block: first
          ? { type: "tool_use", id: "toolu_fixture", name: tool, input: {} }
          : { type: "text", text: "" },
      });
      event({
        type: "content_block_delta",
        index: 0,
        delta: first
          ? { type: "input_json_delta", partial_json: "{}" }
          : { type: "text_delta", text: "Готово" },
      });
      event({ type: "content_block_stop", index: 0 });
      event({
        type: "message_delta",
        delta: { stop_reason: first ? "tool_use" : "end_turn", stop_sequence: null },
        usage: { output_tokens: 6 },
      });
      event({ type: "message_stop" });
      res.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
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
      {
        ANTHROPIC_API_KEY: "fixture",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:" + server.address().port,
        ENABLE_TOOL_SEARCH: "false",
      },
    );
    assert.equal(result, "Готово");
    assert.deepEqual(
      turns[0].tools.map((t) => t.name),
      ["mcp__doompile__list_notes"],
    );
    assert.deepEqual(calls, ["list_notes"]);
    assert.match(JSON.stringify(turns[1].messages), /listed_notes_fixture/);
  },
);
