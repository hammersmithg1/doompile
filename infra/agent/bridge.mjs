import { createServer, createConnection } from "node:net";
import { mkdir, readFile, writeFile, rm, statfs, chmod, unlink, chown } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { claudeWork, startClaude, claudeSignedIn } from "./claude.mjs";
import { maintenance } from "./project.mjs";
import { codexLimits } from "./limits.mjs";
import { bbHistory, accountRequest, callService, catalogSummary, connect, services, work } from "./codex.mjs";

// Only the primary service can use an existing host login. Isolated workers
// receive one immutable subscription id and a socket bound to that id.
const primary = process.env.DOOMPILE_PRIMARY === "1";
const worker = process.env.DOOMPILE_SUBSCRIPTION;
const providerForWorker = process.env.DOOMPILE_SUBSCRIPTION_PROVIDER;
if (worker && (primary || !["codex", "claude"].includes(providerForWorker)))
  throw Error("Invalid worker configuration");
const socketPath = process.env.DOOMPILE_AGENT_SOCKET || "/run/doompile/agent.sock";
const memory = process.env.DOOMPILE_AGENT_MEMORY || "/tmp/agents";
await mkdir(memory, { recursive: true, mode: 0o700 });
if ((await statfs(memory)).type !== 0x01021994) throw Error("Agent runtime must be on tmpfs");
const slots = new Map();
const lifecycle = new Map();
// Serialize reads, credential rotations and disconnects for a single login.
// In particular a late token refresh must never restore a disconnected session.
function serialized(id, work) {
  const previous = lifecycle.get(id) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  lifecycle.set(id, next);
  const cleanup = () => {
    if (lifecycle.get(id) === next) lifecycle.delete(id);
  };
  next.then(cleanup, cleanup);
  return next;
}
const valid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const vaultPath = process.env.DOOMPILE_AGENT_VAULT;
function vault(id, action, auth, provider) {
  if (!vaultPath) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const client = createConnection(vaultPath);
    client.setTimeout(30000, () => client.destroy());
    client.once("connect", () => client.write(JSON.stringify({ id, action, auth, provider }) + "\n"));
    client.once("error", () => reject(Error("vault_unavailable")));
    client.once("close", () => reject(Error("vault_closed")));
    createInterface({ input: client }).once("line", (line) => {
      try {
        const response = JSON.parse(line);
        if (!response.ok) throw Error();
        resolve(response.auth ?? null);
      } catch {
        reject(Error("vault_invalid"));
      }
      client.destroy();
    });
  });
}
const credentialFile = (slot) =>
  join(slot.home, slot.provider === "claude" ? ".credentials.json" : "auth.json");
function save(slot) {
  return serialized(slot.id, async () => {
    if (!vaultPath || slots.get(slot.id) !== slot) return;
    const auth = await readFile(credentialFile(slot), "utf8");
    if (auth === slot.saved) return;
    await vault(slot.id, "save", auth, slot.provider);
    slot.saved = auth;
  });
}
async function signOut(id, provider) {
  const slot = slots.get(id);
  if (slot) {
    slots.delete(id);
    clearTimeout(slot.timer);
    slot.client?.close();
    slot.running?.abort();
    slot.service?.abort();
    slot.scan?.abort();
    slot.history?.abort();
  }
  await rm(join(memory, id), { force: true, recursive: true });
  if (!primary && (slot?.status !== "login" || slot.saved)) await vault(id, "forget", undefined, provider);
}
async function inventory(slot) {
  if (slot.provider === "claude") return;
  const controller = (slot.scan = new AbortController());
  try {
    slot.services = await services(slot.home, (c) => catalogSummary(c), controller.signal);
    slot.limited = false;
    await save(slot);
  } catch {
    slot.services = [];
    slot.limited = true;
  } finally {
    slot.scan = null;
  }
}
async function startLogin(id, provider) {
  if (slots.has(id) || slots.size >= 12) throw Error("busy");
  const home = join(memory, id);
  const slot = { id, provider, home, status: "login", services: [] };
  slots.set(id, slot);
  const expire = () => {
    if (slots.get(id) !== slot) return;
    slot.client?.close();
    slots.delete(id);
    rm(home, { force: true, recursive: true }).catch(() => {});
  };
  slot.timer = setTimeout(expire, 15 * 60000);
  try {
    if (provider === "claude") {
      slot.client = await startClaude(home, (ok) => {
        clearTimeout(slot.timer);
        if (!ok) {
          expire();
          return;
        }
        void save(slot)
          .then(() => {
            if (slots.get(id) === slot) {
              slot.client = null;
              slot.status = "ready";
            }
          })
          .catch(expire);
      });
      return { url: slot.client.url };
    }
    slot.client = await connect(home, false, {
      event(method, info) {
        if (method !== "account/login/completed") return;
        clearTimeout(slot.timer);
        if (!info.success) {
          expire();
          return;
        }
        void (async () => {
          await save(slot);
          if (slots.get(id) !== slot) return;
          slot.client.close();
          slot.status = "ready";
          slot.scanning = inventory(slot).finally(() => {
            slot.scanning = null;
          });
        })().catch(expire);
      },
    });
    const result = await slot.client.request("account/login/start", { type: "chatgptDeviceCode" });
    if (
      result.verificationUrl !== "https://auth.openai.com/codex/device" ||
      !/^[A-Za-z0-9-]{4,24}$/.test(result.userCode)
    )
      throw Error("bad_device_flow");
    return { code: result.userCode, url: result.verificationUrl };
  } catch (e) {
    expire();
    throw e;
  }
}
async function load(id, provider) {
  const current = slots.get(id);
  if (current && current.provider !== provider) throw Error("invalid_slot");
  if (current) return current;
  if ((!vaultPath && !primary) || slots.size >= 12) return;
  const home = join(memory, id);
  const slot = { id, home, provider, status: "ready", services: [] };
  if (primary) {
    const signedIn = await (
      provider === "claude"
        ? claudeSignedIn(home)
        : accountRequest(home, "account/read").then((r) => r.account?.type === "chatgpt")
    ).catch(() => false);
    if (!signedIn) throw Error("login_required");
  } else {
    const auth = await vault(id, "get", undefined, provider);
    if (!auth) return;
    await mkdir(home, { recursive: true, mode: 0o700 });
    await writeFile(credentialFile(slot), auth, { mode: 0o600 });
    slot.saved = auth;
  }
  slots.set(id, slot);
  slot.scanning = inventory(slot).finally(() => {
    slot.scanning = null;
  });
  return slot;
}
async function dispatch(request, controller, emit, call, partial) {
  const { id, method, provider = "codex" } = request;
  if (method === "health") return { ready: true };
  if (
    typeof id !== "string" ||
    !valid.test(id) ||
    (worker && (worker !== id || providerForWorker !== provider)) ||
    !["codex", "claude"].includes(provider) ||
    (provider === "claude" && !worker && !primary) ||
    (primary && ["login", "authorize"].includes(method)) ||
    (["bb_list", "bb_read"].includes(method) && (!primary || provider !== "codex")) ||
    (!primary && method === "attach")
  )
    throw Error("invalid_slot");
  if (method === "login") return serialized(id, () => startLogin(id, provider));
  if (method === "forget") {
    await serialized(id, () => signOut(id, provider));
    return true;
  }
  const slot = await serialized(id, () => load(id, provider));
  if (!slot && (method === "status" || method === "refresh")) return { status: "offline", services: [] };
  if (!slot) throw Error("login_required");
  if (method === "authorize") {
    if (provider !== "claude" || slot.status !== "login" || !slot.client?.submit) throw Error("invalid_code");
    slot.client.submit(request.code);
    return true;
  }
  if (method === "status" || method === "refresh" || method === "attach") {
    if (method === "refresh" && slot.status === "ready" && !slot.scanning && !slot.running) {
      slot.scanning = inventory(slot).finally(() => {
        slot.scanning = null;
      });
    }
    return {
      status: slot.status,
      services: slot.services,
      scanning: !!slot.scanning,
      limited: !!slot.limited,
      volatile: !primary && !vaultPath,
    };
  }
  if (slot.status !== "ready" || slots.get(id) !== slot) throw Error("login_required");
  if (controller.signal.aborted) throw Error("cancelled");
  if (method === "bb_list" || method === "bb_read") {
    if (slot.history) throw Error("busy");
    slot.history = controller;
    let client;
    const stop = () => client?.close();
    try {
      client = await connect(slot.home);
      if (controller.signal.aborted) throw Error("cancelled");
      controller.signal.addEventListener("abort", stop, { once: true });
      const data = await bbHistory(client, request);
      if (controller.signal.aborted || slots.get(id) !== slot) throw Error("cancelled");
      return data;
    } finally {
      controller.signal.removeEventListener("abort", stop);
      stop();
      slot.history = null;
    }
  }
  if (method === "quota") {
    if (slot.quota && Date.now() - slot.quota.checkedAt < 60000) return slot.quota;
    if (provider === "codex") {
      slot.windows = codexLimits(await accountRequest(slot.home, "account/rateLimits/read"));
      await save(slot);
    }
    slot.quota = {
      // Claude sends observations during turns. Polling its last observation
      // does not make an old measurement current.
      checkedAt: provider === "claude" ? (slot.measuredAt ?? Date.now()) : Date.now(),
      windows: (slot.windows ?? []).filter((w) => !w.resetsAt || w.resetsAt > Date.now()),
    };
    return slot.quota;
  }
  if (method === "service" && provider === "codex") {
    if (slot.service) throw Error("busy");
    slot.service = controller;
    try {
      const { name, args } = request.call;
      const value = await services(
        slot.home,
        (catalog, run) => {
          if (controller.signal.aborted || slots.get(id) !== slot) throw Error("cancelled");
          return callService(catalog, run, name, args);
        },
        controller.signal,
      );
      await save(slot);
      const data = JSON.stringify(value);
      return { value: data.length > 49000 ? data.slice(0, 49000) + "…" : value };
    } finally {
      slot.service = null;
    }
  }
  if (method !== "run" || slot.running) throw Error("busy");
  slot.running = controller;
  try {
    if (request.develop && !primary) throw Error("unavailable");
    const proposal = request.develop
      ? await maintenance(process.env.DOOMPILE_PROJECT, request, emit, controller.signal)
      : undefined;
    const runTool = proposal?.call ?? call;
    const final =
      provider === "claude"
        ? await claudeWork(slot, request, emit, runTool, controller.signal, undefined, partial)
        : await work(slot.home, request, emit, runTool, controller.signal, { partial });
    slot.quota = null;
    await save(slot);
    return { final, proposal: await proposal?.result() };
  } finally {
    slot.running = null;
  }
}

const server = createServer((socket) => {
  let started = false,
    seq = 0,
    bytes = 0;
  const controller = new AbortController(),
    pending = new Map();
  const lines = createInterface({ input: socket });
  const send = (message) => {
    if (!socket.destroyed) socket.write(JSON.stringify(message) + "\n");
  };
  const timer = setTimeout(() => socket.destroy(), 12 * 60000);
  socket.on("error", () => socket.destroy());
  socket.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes > 8 * 1024 * 1024) socket.destroy();
  });
  socket.on("close", () => {
    clearTimeout(timer);
    controller.abort();
    for (const reject of pending.values()) reject({ ok: false, data: "Остановлено" });
    pending.clear();
  });
  const call = (params) =>
    new Promise((resolve) => {
      const ref = ++seq;
      pending.set(ref, resolve);
      send({ ref, tool: params.tool, args: params.arguments });
    });
  lines.on("line", (line) => {
    try {
      const message = JSON.parse(line);
      if (started) {
        const resolve = pending.get(message.ref);
        if (!resolve) return socket.destroy();
        pending.delete(message.ref);
        resolve(message);
        return;
      }
      started = true;
      dispatch(
        message,
        controller,
        (step) => send({ step }),
        call,
        (delta) => send({ delta }),
      )
        .then(
          (result) => send({ result }),
          (err) =>
            send({
              error: [
                "chat_changed",
                "chat_unavailable",
                "login_required",
                "invalid_code",
                "busy",
                "service_unavailable",
                "tool_unavailable",
                "vault_unavailable",
              ].includes(err?.message)
                ? err.message
                : "unavailable",
            }),
        )
        .finally(() => socket.end());
    } catch {
      socket.destroy();
    }
  });
});
await unlink(socketPath).catch((e) => {
  if (e.code !== "ENOENT") throw e;
});
server.listen(socketPath, () => {
  if (primary) void chown(socketPath, 0, 1000).then(() => chmod(socketPath, 0o660));
  else void chmod(socketPath, 0o600);
});
