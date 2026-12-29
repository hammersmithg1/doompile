import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const executable =
  process.env.DOOMPILE_CODEX_BIN || fileURLToPath(new URL("./node_modules/.bin/codex", import.meta.url));
export async function connect(home, apps = false, options = {}) {
  await mkdir(join(home, "empty"), { recursive: true, mode: 0o700 });
  const args = [
    "app-server",
    "--listen",
    "stdio://",
    "-c",
    'web_search="disabled"',
    "-c",
    'cli_auth_credentials_store="file"',
    "-c",
    "analytics.enabled=false",
    "-c",
    "check_for_update_on_startup=false",
    "-c",
    'history.persistence="none"',
    ...(apps
      ? ["--enable", "apps"]
      : ["--disable", "apps", "--disable", "plugins", "--disable", "remote_plugin"]),
    "--disable",
    "shell_tool",
    "--disable",
    "unified_exec",
    "--disable",
    "multi_agent",
    "--disable",
    "multi_agent_v2",
    "--disable",
    "shell_snapshot",
    "--disable",
    "code_mode",
    // Code Mode-only models run tool calls in this bundled host. Neither
    // the thread nor the turn has an execution environment.
    "--enable",
    "code_mode_host",
    "--disable",
    "goals",
    "--disable",
    "hooks",
    "--disable",
    "view_image",
    "--disable",
    "image_generation",
    "--disable",
    "sleep_tool",
    "--disable",
    "tool_suggest",
  ];
  const child = spawn(executable, args, {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      CODEX_HOME: process.env.DOOMPILE_PRIMARY_CODEX_HOME || home,
      LANG: "C.UTF-8",
      RUST_LOG: "off",
      NO_COLOR: "1",
      ...options.testEnv,
    },
    stdio: ["pipe", "pipe", "ignore"],
    detached: true,
    cwd: join(home, "empty"),
  });
  const calls = new Map();
  let sequence = 0,
    stopped = false;
  const send = (data) => {
    if (!stopped) child.stdin.write(JSON.stringify(data) + "\n");
  };
  const failed = () => {
    if (stopped) return;
    stopped = true;
    for (const waiting of calls.values()) waiting.reject(new Error("codex_closed"));
    calls.clear();
    options.closed?.();
  };
  child.once("error", failed);
  child.once("exit", failed);
  child.stdin.on("error", failed);
  const close = () => {
    try {
      if (!stopped) process.kill(-child.pid, "SIGKILL");
    } catch {}
    child.stdin.destroy();
    child.stdout.destroy();
    failed();
  };
  const request = (method, params = {}, timeout = 45000) =>
    new Promise((resolve, reject) => {
      if (stopped) return reject(new Error("codex_closed"));
      const id = ++sequence;
      const timer = setTimeout(() => {
        calls.delete(id);
        reject(new Error("codex_timeout"));
      }, timeout);
      calls.set(id, {
        resolve: (data) => {
          clearTimeout(timer);
          resolve(data);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      send({ id, method, params });
    });
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const msg = JSON.parse(line);
      if (msg.id !== undefined && !msg.method) {
        const waiting = calls.get(msg.id);
        calls.delete(msg.id);
        if (msg.error) waiting?.reject(new Error("codex_rpc_" + msg.error.code));
        else waiting?.resolve(msg.result);
      } else if (msg.id !== undefined) {
        if (msg.method === "item/tool/call" && options.call) {
          const result = (success, text) =>
            send({ id: msg.id, result: { success, contentItems: [{ type: "inputText", text }] } });
          Promise.resolve()
            .then(() => options.call(msg.params))
            .then(
              (r) => result(r.ok, JSON.stringify(r.data)),
              () => result(false, "Команда недоступна."),
            );
        } else send({ id: msg.id, error: { code: -32601, message: "Not available in Doompile" } });
      } else options.event?.(msg.method, msg.params);
    } catch {
      close();
    }
  });
  try {
    await request("initialize", {
      clientInfo: { name: "doompile", title: "Doompile", version: "1.0.0" },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized", params: {} });
    return { request, close };
  } catch (e) {
    close();
    throw e;
  }
}

// A provider login authenticates only to OpenAI. The application supplies
// the permission-checked actions afresh for each ephemeral turn.
export async function accountRequest(home, method) {
  const client = await connect(home);
  try {
    return await client.request(method, method === "account/read" ? { refreshToken: false } : {}, 20000);
  } finally {
    client.close();
  }
}
const isolated = { ephemeral: true, environments: [], sandbox: "read-only", approvalPolicy: "never" };
export async function work(home, job, sink, call, signal, options = {}) {
  let final = "",
    settled = false,
    ok,
    fail;
  const done = new Promise((yes, no) => {
    ok = yes;
    fail = no;
  });
  // During startup the request itself can fail before the loop starts.
  done.catch(() => {});
  const finish = (err) => {
    if (settled) return;
    settled = true;
    if (err) fail(err);
    else ok(final);
  };
  const codex = await connect(home, false, {
    ...options,
    event(method, params) {
      if (
        method === "item/completed" &&
        params.item?.type === "agentMessage" &&
        typeof params.item.text === "string"
      ) {
        const text = params.item.text.slice(0, 32000);
        if (params.item.phase === "commentary") sink(text);
        else final = text;
      }
      if (method === "turn/completed")
        finish(params.turn?.status === "completed" ? null : new Error("turn_failed"));
    },
    call,
    closed: () => finish(new Error("codex_closed")),
  });
  const abort = () => codex.close();
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) throw Error("cancelled");
    const start = await codex.request("thread/start", {
      ...isolated,
      baseInstructions: job.instructions,
      dynamicTools: job.tools.map(({ name, description, inputSchema }) => ({
        type: "function",
        name,
        description,
        inputSchema,
        deferLoading: false,
      })),
    });
    await codex.request("turn/start", {
      threadId: start.thread.id,
      environments: [],
      input: [{ type: "text", text: job.input, text_elements: [] }],
    });
    return await done;
  } finally {
    signal.removeEventListener("abort", abort);
    codex.close();
  }
}

// No model turn runs in this separate catalog process. The model sees only the
// dynamic Doompile tools and cannot call installed apps outside our dispatcher.
export async function services(home, callback, signal) {
  const codex = await connect(home, true);
  const abort = () => codex.close();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) throw Error("cancelled");
    const { thread } = await codex.request("thread/start", isolated);
    const threadId = thread.id;
    const apps = new Map(),
      catalog = new Map();
    let cursor;
    for (let i = 0; i < 10; i++) {
      const page = await codex.request("app/list", { threadId, limit: 100, cursor });
      for (const app of page.data) if (app.isEnabled && app.isAccessible) apps.set(app.id, app);
      if (!(cursor = page.nextCursor)) break;
    }
    cursor = undefined;
    for (let i = 0; i < 10; i++) {
      const page = await codex.request("mcpServerStatus/list", {
        threadId,
        limit: 100,
        cursor,
        detail: "toolsAndAuthOnly",
      });
      for (const server of page.data)
        if (server.name === "codex_apps")
          for (const [name, tool] of Object.entries(server.tools ?? {})) {
            const id = tool._meta?.connector_id ?? tool._meta?.connectorId;
            if (
              !id ||
              !apps.has(id) ||
              id.length > 200 ||
              name.length > 300 ||
              /plugin_management|safety_settings|automations|doompile/i.test(id + " " + name)
            )
              continue;
            if (!catalog.has(id)) catalog.set(id, { name: apps.get(id).name, tools: new Map() });
            catalog.get(id).tools.set(name, {
              name,
              description: tool.description?.slice(0, 1400),
              inputSchema: tool.inputSchema,
              server: server.name,
              environmentId: server.environmentId,
            });
          }
      if (!(cursor = page.nextCursor)) break;
    }
    return await callback(catalog, (tool, args) =>
      codex.request(
        "mcpServer/tool/call",
        {
          threadId,
          server: tool.server,
          environmentId: tool.environmentId,
          tool: tool.name,
          arguments: args,
        },
        120000,
      ),
    );
  } finally {
    signal?.removeEventListener("abort", abort);
    codex.close();
  }
}
export function catalogSummary(catalog) {
  return [...catalog.entries()]
    .map(([id, service]) => ({ id, name: service.name, tools: service.tools.size }))
    .filter((s) => s.tools > 0);
}
export async function callService(catalog, run, name, args) {
  const service = catalog.get(args.service);
  if (!service) throw Error("service_unavailable");
  if (name === "service_tools") {
    const query = (args.query || "").toLowerCase(),
      offset = args.offset ?? 0;
    const tools = [...service.tools.values()].filter((t) =>
      (t.name + " " + t.description).toLowerCase().includes(query),
    );
    return {
      results: tools
        .slice(offset, offset + 8)
        .map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      next: offset + 8 < tools.length ? offset + 8 : null,
    };
  }
  const exact = service.tools.get(args.tool);
  if (name !== "service_call" || !exact) throw Error("tool_unavailable");
  const result = await run(exact, args.args);
  if (result.isError) throw Error("external_failed");
  return (
    result.structuredContent ??
    result.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("\n")
  );
}
