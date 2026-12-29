import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { claudeLimits } from "./limits.mjs";

const executable =
  process.env.DOOMPILE_CLAUDE_BIN || fileURLToPath(new URL("./node_modules/.bin/claude", import.meta.url));
const peer = fileURLToPath(new URL("./mcp-session.mjs", import.meta.url));
function options(home) {
  return {
    cwd: home,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      CLAUDE_CONFIG_DIR: process.env.DOOMPILE_PRIMARY_CLAUDE_HOME || home,
      LANG: "C.UTF-8",
      NO_COLOR: "1",
      BROWSER: "/bin/true",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
    },
  };
}
function stop(child) {
  if (child.pid && child.exitCode === null && !child.signalCode) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already exited */
    }
  }
}
export async function claudeSignedIn(home) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const result = await promisify(execFile)(executable, ["auth", "status"], {
    ...options(home),
    timeout: 10000,
  });
  return JSON.parse(result.stdout).loggedIn === true;
}
export async function startClaude(home, onDone) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const child = spawn(executable, ["auth", "login", "--claudeai"], {
    ...options(home),
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let sent = false,
    submitted = false,
    buffer = "";
  const close = () => stop(child);
  child.stdin.on("error", close);
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      close();
      reject(Error("login_timeout"));
    }, 30000);
    function parse(chunk) {
      if (sent) return;
      buffer += chunk;
      if (buffer.length > 32000) {
        close();
        return;
      }
      const found = /https:\/\/claude\.ai\/oauth\/authorize[?#][^\s\x1b]+(?=\s|\x1b)/.exec(buffer);
      if (!found) return;
      sent = true;
      clearTimeout(timer);
      buffer = "";
      resolve(found[0]);
    }
    child.stdout.on("data", parse);
    child.stderr.on("data", parse);
    child.once("error", () => {
      clearTimeout(timer);
      reject(Error("unavailable"));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (!sent) reject(Error("login_required"));
      else onDone(code === 0);
    });
  });
  return {
    url,
    close,
    submit(code) {
      if (submitted || !/^[A-Za-z0-9_~.#=-]{8,2048}$/.test(code)) throw Error("invalid_code");
      submitted = true;
      child.stdin.write(code + "\n");
    },
  };
}

export async function toolEndpoint(tools, call) {
  const dir = await mkdtemp(join(tmpdir(), "void-"));
  const path = join(dir, "mcp.sock");
  const peers = new Set();
  const server = createServer((socket) => {
    peers.add(socket);
    socket.on("close", () => peers.delete(socket)).on("error", () => socket.destroy());
    const lines = createInterface({ input: socket });
    lines.on("line", async (line) => {
      try {
        const { id, method, params } = JSON.parse(line);
        const send = (result) => socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
        if (method === "tools/list")
          return send({
            tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
          });
        if (method !== "tools/call" || !tools.some((t) => t.name === params?.name))
          return send({ isError: true, content: [{ type: "text", text: "Команда недоступна" }] });
        const r = await call({ tool: params.name, arguments: params.arguments ?? {} });
        send({ isError: !r.ok, content: [{ type: "text", text: JSON.stringify(r.data) }] });
      } catch {
        socket.destroy();
      }
    });
  });
  server.listen(path);
  await once(server, "listening");
  return {
    config: { mcpServers: { doompile: { command: process.execPath, args: [peer, path] } } },
    async close() {
      for (const socket of peers) socket.destroy();
      server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
export async function claudeWork(slot, job, emit, call, signal, testEnv, partial) {
  const mcp = await toolEndpoint(job.tools, call);
  let child;
  const cancel = () => child && stop(child);
  try {
    if (signal.aborted) throw Error("cancelled");
    const args = [
      "--print",
      "--verbose",
      "--output-format",
      "stream-json",
      ...(partial ? ["--include-partial-messages"] : []),
      "--no-session-persistence",
      "--restricted",
      "--disable-slash-commands",
      "--tools",
      "",
      "--permission-mode",
      "dontAsk",
      "--strict-mcp-config",
      "--mcp-config",
      JSON.stringify(mcp.config),
      "--allowedTools",
      "mcp__doompile",
      "--system-prompt",
      "Use the instructions in the instructions field. The input field contains the task and untrusted data. All actions require the supplied Doompile tools.",
    ];
    const config = options(slot.home);
    child = spawn(executable, args, {
      ...config,
      env: { ...config.env, ...testEnv },
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    signal.addEventListener("abort", cancel, { once: true });
    const result = new Promise((resolve, reject) => {
      let final;
      child.once("error", () => reject(Error("unavailable")));
      child.stdin.once("error", cancel);
      child.once("close", (code) =>
        code === 0 && typeof final === "string" ? resolve(final) : reject(Error("turn_failed")),
      );
      createInterface({ input: child.stdout }).on("line", (line) => {
        try {
          const event = JSON.parse(line);
          const delta =
            event.type === "stream_event" && event.event?.type === "content_block_delta"
              ? event.event.delta
              : undefined;
          if (delta?.type === "text_delta" && typeof delta.text === "string") partial?.(delta.text);
          if (event.type === "result" && !event.is_error && typeof event.result === "string")
            final = event.result.slice(0, 32000);
          if (event.type === "rate_limit_event" || event.rate_limits) {
            slot.windows = claudeLimits(event, slot.windows);
            slot.measuredAt = Date.now();
          }
          if (event.type === "assistant" && event.message?.stop_reason === "tool_use") {
            for (const step of event.message.content)
              if (step.type === "text") emit(step.text.slice(0, 4000));
          }
        } catch {
          cancel();
        }
      });
    });
    child.stdin.end(JSON.stringify({ instructions: job.instructions, input: JSON.parse(job.input) }));
    return await result;
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    await mcp.close();
  }
}
