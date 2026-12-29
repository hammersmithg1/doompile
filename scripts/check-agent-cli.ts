// Run from the repository root with the pinned infra/agent CLIs installed.
// No provider login or CLI configuration from the host is used by this probe.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { testEnvironment } from "../apps/web/lib/server/test-accounts";
import { identities, hash } from "../apps/web/lib/server/identity";
import { randomUUID } from "node:crypto";
import { connect } from "../infra/agent/codex.mjs";
import { claudeFixture } from "../infra/agent/claude-fixture.mjs";
import { parseNote, notes } from "../apps/web/lib/server/notes";
import { saveProfile } from "../apps/web/lib/server/agent-store";
import { accessPresets, emptyProfile } from "../packages/app/src/agents";
import { authorize, consent, discovery, registerClient, token } from "../apps/web/lib/server/mcp-oauth";
import { POST } from "../apps/web/app/mcp/route";
async function probe() {
  const env = testEnvironment();
  const { user } = env.account();
  const store = notes(user.id);
  function seed(title: string) {
    const id = randomUUID(),
      date = new Date().toISOString();
    store.save(
      parseNote(
        {
          id,
          title,
          createdAt: date,
          updatedAt: date,
          revision: 0,
          preview: "",
          deletedAt: null,
          content: {
            type: "doc",
            attrs: { editorVersion: 2 },
            content: [
              { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] },
              { type: "paragraph", content: [{ type: "text", text: "A small field guide" }] },
            ],
          },
        },
        id,
      ),
      0,
    );
    return id;
  }
  const visible = seed("Workshop Visible"),
    hidden = seed("Workshop Private");
  const p = saveProfile(store, {
    ...emptyProfile("agent"),
    rules: [{ root: visible, tree: true, actions: accessPresets.read.actions }],
  });

  const cookie = "doompile_session=" + identities().issue(user.id, "web").token;
  let catalog: string[] = [];
  const confirmed = new Set<string>();
  let origin = "",
    tokens = 0;
  const server = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const path = req.url!.split("?")[0];
      const request = new Request(origin + req.url, {
        method: req.method,
        headers: req.headers as HeadersInit,
        body: body || undefined,
      });
      const response = await (path.startsWith("/.well-known/oauth-protected")
        ? discovery(request, "resource")
        : path.startsWith("/.well-known/oauth-authorization-server")
          ? discovery(request, "issuer")
          : path === "/api/mcp/register"
            ? registerClient(request)
            : path === "/api/mcp/authorize"
              ? authorize(request)
              : path === "/api/mcp/token"
                ? token(request)
                : path === "/mcp" && req.method === "POST"
                  ? POST(request)
                  : new Response(null, { status: 405 }));
      if (path === "/api/mcp/token" && response.ok) tokens++;
      if (path === "/mcp" && req.method === "POST" && req.headers.authorization) {
        const rpc = JSON.parse(body);
        if (rpc.method === "tools/list") {
          const responseBody = await response.clone().json();
          catalog = responseBody.result.tools.map((t: { name: string }) => t.name).sort();
        }
        if (rpc.method === "tools/call" && rpc.params?.name === "search") {
          const result = await response.clone().text();
          if (result.includes(visible) && !result.includes(hidden) && !result.includes("Workshop Private"))
            confirmed.add(hash(req.headers.authorization));
        }
      }
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  process.env.DOOMPILE_PUBLIC_URL = origin;
  try {
    for (const program of ["codex", "claude"]) {
      const bin = resolve("infra/agent/node_modules/.bin");
      const cliEnv = {
        PATH: bin + ":" + process.env.PATH,
        HOME: env.directory,
        CODEX_HOME: env.directory,
        CLAUDE_CONFIG_DIR: join(env.directory, ".claude"),
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        BROWSER: "false",
      };
      const run = async (...args: string[]) => {
        const terminal = program === "claude" && args[1] === "login";
        // Claude Code requires a terminal on login. No user-controlled shell arguments.
        const proc = spawn(
          terminal ? "script" : join(bin, program),
          terminal ? ["-qec", "claude mcp login doompile", "/dev/null"] : args,
          {
            cwd: env.directory,
            env: cliEnv,
            timeout: 45000,
          },
        );
        let done = false,
          output = "";
        const data = async (chunk: Buffer) => {
          output += chunk.toString().replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
          const match = output
            .match(/https?:\/\/[^\s\x07\x1b]+/g)
            ?.find((v) => v.includes("/api/mcp/authorize"));
          if (!match) return;
          const url = match;
          if (!url || done) return;
          done = true;
          try {
            const target = new URL(url);
            if (target.origin !== origin || target.searchParams.get("code_challenge_method") !== "S256")
              throw Error();
            const location = authorize(new Request(url)).headers.get("location")!;
            const html = await (await consent(new Request(location, { headers: { cookie } }))).text();
            const binding = html.match(/name="binding" value="([^"]+)"/)![1];
            const approved = await consent(
              new Request(location, {
                method: "POST",
                headers: { cookie, origin },
                body: new URLSearchParams({ binding, choice: "yes", profile: p.id + "." + p.version }),
              }),
            );
            const redirect = new URL(approved.headers.get("location")!);
            if (!["127.0.0.1", "localhost"].includes(redirect.hostname)) throw Error();
            const result = await fetch(redirect, { redirect: "manual" });
            if (result.status >= 400) throw Error();
            await result.body?.cancel();
          } catch {
            proc.kill();
          }
        };
        proc.stdout.on("data", data);
        proc.stderr.on("data", data);
        const [exit] = await once(proc, "exit");
        assert.equal(exit, 0, program + " " + args[1] + " did not complete");
        return done;
      };
      const before = tokens;
      if (program === "codex") {
        if (!(await run("mcp", "add", "doompile", "--url", origin + "/mcp")))
          await run("mcp", "login", "doompile");
      } else {
        await run("mcp", "add", "--scope", "user", "--transport", "http", "doompile", origin + "/mcp");
        await run("mcp", "login", "doompile");
      }
      assert.equal(tokens, before + 1, program + " did not exchange its code");
      catalog = [];
      if (program === "codex") {
        const client = await connect(env.directory);
        try {
          const { thread } = await client.request("thread/start", {
            ephemeral: true,
            approvalPolicy: "never",
            sandbox: "read-only",
            environments: [],
          });
          const { data } = await client.request("mcpServerStatus/list", {
            threadId: thread.id,
            detail: "toolsAndAuthOnly",
            limit: 48,
          });
          const server = data.find((s: { name: string }) => s.name === "doompile");
          assert.equal(server?.authStatus, "oAuth");
          assert.ok(server.tools.search);
          const result = await client.request("mcpServer/tool/call", {
            threadId: thread.id,
            server: "doompile",
            tool: "search",
            arguments: { query: "Workshop" },
          });
          assert.ok(JSON.stringify(result).includes("Workshop Visible"));
        } finally {
          client.close();
        }
      } else {
        const model = await claudeFixture("mcp__doompile__search", { query: "Workshop" });
        try {
          const proc = spawn(
            join(bin, program),
            [
              "--print",
              "--output-format",
              "json",
              "--tools",
              "",
              "--permission-mode",
              "dontAsk",
              "--allowedTools",
              "mcp__doompile",
              "--disable-slash-commands",
              "--no-session-persistence",
            ],
            {
              cwd: env.directory,
              env: { ...cliEnv, ...model.environment },
              timeout: 33000,
              killSignal: "SIGKILL",
              stdio: ["pipe", "ignore", "ignore"],
            },
          );
          proc.stdin.end("Find Workshop in Doompile");
          const [exit] = await once(proc, "exit");
          assert.equal(exit, 0);
          assert.ok(JSON.stringify(model.turns[1]?.messages ?? []).includes("Workshop Visible"));
        } finally {
          model.close();
        }
      }
      assert.deepEqual(catalog, [
        "backlinks",
        "decision",
        "fetch",
        "list_notes",
        "read_task_activity",
        "search",
      ]);
      assert.equal(
        confirmed.size,
        before + 1,
        program + " must return only the granted note using its own login",
      );
      console.log(program + " MCP · PKCE, six read-only tools and scoped CLI search verified");
    }
  } finally {
    server.close();
    env.cleanup();
  }
}
void probe();
