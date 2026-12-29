import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tsImport } from "tsx/esm/api";
import { work, callService, catalogSummary, services } from "./codex.mjs";

for (const codeMode of [false, true])
  test(
    "the pinned CLI dispatches only granted tools via " + (codeMode ? "Code Mode" : "direct function calls"),
    { timeout: 30000 },
    async (t) => {
      const home = await mkdtemp(join(tmpdir(), "doompile-cli-"));
      const turns = [];
      const server = createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const data = Buffer.concat(chunks).toString();
        if (!req.url.endsWith("/responses")) {
          res.writeHead(404);
          res.end();
          return;
        }
        turns.push(JSON.parse(data));
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        const event = (record) => res.write("data: " + JSON.stringify(record) + "\n\n");
        const id = "r_" + turns.length;
        event({ type: "response.created", response: { id, status: "in_progress" } });
        const call = turns.length === 1;
        const item =
          call && codeMode
            ? {
                id: "ct_1",
                type: "custom_tool_call",
                name: "exec",
                call_id: "call_1",
                // The Code Mode catalog can list apply_patch, but without an
                // execution environment it cannot change even a scratch file.
                input: [
                  "text(ALL_TOOLS.map(t => t.name));",
                  "text(await tools.list_notes({}));",
                  "text(await tools.apply_patch('*** Begin Patch\\n*** Add File: harness-test.txt\\n+fixture\\n*** End Patch'));",
                ].join("\n"),
                status: "completed",
              }
            : call
              ? {
                  id: "fc_1",
                  type: "function_call",
                  name: "list_notes",
                  arguments: "{}",
                  call_id: "call_1",
                  status: "completed",
                }
              : {
                  id: "msg_1",
                  type: "message",
                  role: "assistant",
                  phase: "final_answer",
                  status: "completed",
                  content: [{ type: "output_text", text: "Готово", annotations: [] }],
                };
        event({
          type: "response.output_item.added",
          output_index: 0,
          item: call ? item : { ...item, content: [] },
        });
        if (!call)
          event({
            type: "response.output_text.delta",
            output_index: 0,
            content_index: 0,
            item_id: item.id,
            delta: "Готово",
          });
        event({ type: "response.output_item.done", output_index: 0, item });
        event({
          type: "response.completed",
          response: {
            id,
            object: "response",
            status: "completed",
            output: [item],
            usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55 },
          },
        });
        res.end();
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      t.after(async () => {
        server.closeAllConnections();
        server.close();
        await rm(home, { recursive: true, force: true });
      });
      await writeFile(
        join(home, "config.toml"),
        `model_provider="fixture"
model="${codeMode ? "gpt-6.3-astra" : "gpt-5.4"}"
[model_providers.fixture]
name="Fixture"
base_url="http://127.0.0.1:${server.address().port}/v1"
wire_api="responses"
requires_openai_auth=false
`,
      );
      // Validate the actual generated schemas through the CLI and the model
      // transport, including free-form connector arguments and optional fields.
      const api = await tsImport("../../apps/web/lib/server/agent-tools.ts", import.meta.url);
      const { definitions, allTools } = api.default ?? api;
      const granted = definitions(Object.keys(allTools));
      const calls = [],
        partials = [];
      const final = await work(
        home,
        {
          input: "List my notes.",
          instructions: "Use granted tools.",
          tools: granted,
        },
        () => {},
        async (p) => {
          calls.push(p.tool);
          return { ok: true, data: { results: ["test-result"] } };
        },
        AbortSignal.timeout(20000),
        { partial: (v) => partials.push(v) },
      );
      assert.equal(partials.join(""), "Готово");
      assert.equal(final, "Готово");
      assert.deepEqual(calls, ["list_notes"]);
      assert.match(JSON.stringify(turns[1].input), /test-result/);
      if (codeMode) {
        const result = turns[1].input.findLast((entry) => entry.type === "custom_tool_call_output");
        assert.match(JSON.stringify(result), /No execution environment/);
        const names = JSON.parse(result.output.find((entry) => entry.text.startsWith("[")).text);
        for (const { name } of granted) assert.ok(names.includes(name), name);
        assert.deepEqual(
          names.filter(
            (name) =>
              !Object.hasOwn(allTools, name) &&
              !/^(?:apply_patch|clock__curr_time|list_mcp_resources|list_mcp_resource_templates|read_mcp_resource|message_user__request_user_input)$/.test(
                name,
              ),
          ),
          [],
        );
        return;
      }
      const toolNames = turns[0].tools.map((t) => t.name ?? t.type);
      for (const { name } of granted) assert.ok(toolNames.includes(name), name);
      // The SDK exposes its built-in planning and UI request namespaces even
      // with no environments. The bridge denies all such server requests.
      assert.deepEqual(
        toolNames.filter(
          (name) =>
            !Object.hasOwn(allTools, name) && !/^(?:update_plan|request_user_input|message_user)$/.test(name),
        ),
        [],
      );
    },
  );
test("catalog calls only reach a named tool on the selected granted connector", async () => {
  const catalog = new Map([
    [
      "safe",
      {
        name: "Safe",
        tools: new Map([["find", { name: "find", description: "Search", inputSchema: { type: "object" } }]]),
      },
    ],
  ]);
  assert.deepEqual(catalogSummary(catalog), [{ id: "safe", name: "Safe", tools: 1 }]);
  let called = 0;
  const run = async () => {
    called++;
    return { content: [{ type: "text", text: "result" }] };
  };
  const page = await callService(catalog, run, "service_tools", { service: "safe", query: "find" });
  assert.equal(page.results.length, 1);
  await assert.rejects(callService(catalog, run, "service_call", { service: "other", tool: "find" }));
  await assert.rejects(callService(catalog, run, "service_call", { service: "safe", tool: "send" }));
  assert.equal(
    await callService(catalog, run, "service_call", { service: "safe", tool: "find", args: {} }),
    "result",
  );
  assert.equal(called, 1);
});
test(
  "a managed CLI login discovers and calls exactly one enabled calendar through a local MCP fixture",
  { timeout: 45000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "doompile-calendar-"));
    const seen = [];
    const tool = {
      name: "calendar_today",
      description: "Today's schedule",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      _meta: { connector_id: "cal", connector_name: "Calendar" },
    };
    const server = createServer(async (req, res) => {
      let bytes = "";
      for await (const b of req) bytes += b;
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      const out = (body, status = 200) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (path.endsWith("/ps/mcp")) {
        if (req.method !== "POST") return out({}, 405);
        const msg = JSON.parse(bytes);
        const reply = (result) => out({ id: msg.id, jsonrpc: "2.0", result });
        if (msg.method === "initialize")
          return reply({
            protocolVersion: msg.params.protocolVersion,
            serverInfo: { name: "Mock", version: "0.1" },
            capabilities: { tools: {} },
          });
        if (msg.method === "tools/list") return reply({ tools: [tool] });
        if (msg.method === "tools/call") {
          seen.push(msg.params.name);
          return reply({ content: [{ type: "text", text: "Team sync at 10" }] });
        }
        if (msg.id === undefined) {
          res.writeHead(202);
          res.end();
          return;
        }
        return reply({});
      }
      if (path.includes("/connectors/directory"))
        return out({
          apps: [
            { id: "cal", name: "Calendar", isAccessible: false, isEnabled: true, pluginDisplayNames: [] },
          ],
          next_token: null,
        });
      if (path.endsWith("installed")) return out({ plugins: [], pagination: { next_page_token: null } });
      return out({}, 404);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    t.after(async () => {
      server.closeAllConnections();
      server.close();
      await rm(home, { recursive: true, force: true });
    });
    const local = "http://127.0.0.1:" + server.address().port;
    await writeFile(
      join(home, "config.toml"),
      `chatgpt_base_url="${local}"
model_provider="fixture"
model="gpt-5.4"
[model_providers.fixture]
name="Fixture"
base_url="${local}/v1"
wire_api="responses"
requires_openai_auth=false
`,
    );
    // Both the model provider and the applications backend above are loopback only.
    const testSession =
      "fixture." +
      Buffer.from(
        JSON.stringify({
          "https://api.openai.com/auth": { chatgpt_account_id: "fake", chatgpt_plan_type: "plus" },
          email: "agent@example.test",
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      ).toString("base64url") +
      ".test";
    await writeFile(
      join(home, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: {
          id_token: testSession,
          access_token: testSession,
          refresh_token: "fixture",
          account_id: "fake",
        },
        last_refresh: new Date().toISOString(),
      }),
      { mode: 0o600 },
    );
    const response = await services(home, async (catalog, run) => {
      assert.deepEqual(catalogSummary(catalog), [{ id: "cal", name: "Calendar", tools: 1 }]);
      assert.deepEqual(seen, []);
      return callService(catalog, run, "service_call", { service: "cal", tool: "calendar_today", args: {} });
    });
    assert.equal(response, "Team sync at 10");
    assert.deepEqual(seen, ["calendar_today"]);
  },
);
