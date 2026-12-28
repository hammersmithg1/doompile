import { createServer, createConnection } from "node:net";
import { mkdir, readFile, writeFile, rm, statfs, chmod, unlink } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { callService, catalogSummary, connect, services, work } from "./codex.mjs";

// Only unix sockets: the web process never gets a Codex access or refresh
// token. A new login has its own RAM-only home. No workstation state is read.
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
function vault(id, action, auth) {
  if (!vaultPath) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const client = createConnection(vaultPath);
    client.setTimeout(30000, () => client.destroy());
    client.once("connect", () => client.write(JSON.stringify({ id, action, auth }) + "\n"));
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
function save(slot) {
  return serialized(slot.id, async () => {
    if (!vaultPath || slots.get(slot.id) !== slot) return;
    const auth = await readFile(join(slot.home, "auth.json"), "utf8");
    if (auth === slot.saved) return;
    await vault(slot.id, "save", auth);
    slot.saved = auth;
  });
}
async function signOut(id) {
  const slot = slots.get(id);
  if (slot) {
    slots.delete(id);
    clearTimeout(slot.timer);
    slot.client?.close();
    slot.running?.abort();
    slot.service?.abort();
    slot.scan?.abort();
  }
  await rm(join(memory, id), { force: true, recursive: true });
  await vault(id, "forget");
}
async function inventory(slot) {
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
async function startLogin(id) {
  if (slots.has(id) || slots.size >= 12) throw Error("busy");
  const home = join(memory, id);
  const slot = { id, home, status: "login", services: [] };
  slots.set(id, slot);
  const expire = () => {
    if (slots.get(id) !== slot) return;
    slot.client?.close();
    slots.delete(id);
    rm(home, { force: true, recursive: true }).catch(() => {});
  };
  slot.timer = setTimeout(expire, 15 * 60000);
  try {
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
async function load(id) {
  if (slots.has(id)) return slots.get(id);
  if (!vaultPath || slots.size >= 12) return;
  const auth = await vault(id, "get");
  if (!auth) return;
  if (slots.has(id)) return slots.get(id);
  const home = join(memory, id);
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(join(home, "auth.json"), auth, { mode: 0o600 });
  const slot = { id, home, saved: auth, status: "ready", services: [] };
  slots.set(id, slot);
  slot.scanning = inventory(slot).finally(() => {
    slot.scanning = null;
  });
  return slot;
}
async function dispatch(request, controller, emit, call) {
  const { id, method } = request;
  if (method === "health") return { ready: true };
  if (!valid.test(id)) throw Error("invalid_slot");
  if (method === "login") return serialized(id, () => startLogin(id));
  if (method === "forget") {
    await serialized(id, () => signOut(id));
    return true;
  }
  const slot = await serialized(id, () => load(id));
  if (!slot && (method === "status" || method === "refresh")) return { status: "offline", services: [] };
  if (!slot) throw Error("login_required");
  if (method === "status" || method === "refresh") {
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
      volatile: !vaultPath,
    };
  }
  if (slot.status !== "ready" || slots.get(id) !== slot) throw Error("login_required");
  if (controller.signal.aborted) throw Error("cancelled");
  if (method === "service") {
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
    const final = await work(slot.home, request, emit, call, controller.signal);
    await save(slot);
    return { final };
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
      dispatch(message, controller, (step) => send({ step }), call)
        .then(
          (result) => send({ result }),
          (err) =>
            send({
              error: [
                "login_required",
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
  void chmod(socketPath, 0o600);
});
