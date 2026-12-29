import { AgentScreen } from "./agent-screen";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, NativeModules, Platform, useWindowDimensions } from "react-native";
import { changedShortcut, type Shortcuts } from "../../editor/src/workspace-shortcuts";
import { defaultIdentity, type AgentQuota, type AgentOverview, type AgentSnapshot } from "./agents";
import type { AgentBadge, Anchor, DeviceAction, DeviceCommand, Diagnostic, diagnosticEvents } from "./agents";
import type { Draft } from "./AgentComposer";
import { uuid } from "./model";
import type { NotesRepository, Snapshot } from "./repository";
import type { RecordingEnvironment } from "./recording-types";

const native = Platform.OS === "web" ? undefined : NativeModules.DPInbox;
const platform = Platform.OS as string;
const label = platform === "macos" ? "Mac" : platform === "ios" ? "iPhone" : "Браузер";
type Result = "saved" | "ok" | "offline" | "error" | "conflict" | "unavailable" | "available";
type Destination =
  "connect" | "threads" | "new" | "settings" | "support" | "identity" | "access" | "global" | "mcp";
type Panel = { view: Destination; key: string; source?: Anchor };
const front = () =>
  Platform.OS === "web" ? document.visibilityState !== "hidden" : AppState.currentState === "active";
const emptyBadge: AgentBadge = { active: 0, waiting: 0, unread: 0, commands: [], lastEdit: 0 };
class ClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
async function request<T>(environment: RecordingEnvironment, action: string, value?: unknown): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 52000);
  const cancel = () => controller.abort();
  if (Platform.OS === "web") window.addEventListener("pagehide", cancel, { once: true });
  try {
    const response = await fetch(environment.apiOrigin + "/api/v2/agents", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(action === "avatar" ? { "X-Doompile-Avatar": "1" } : {}),
        "X-Doompile-User-ID": environment.userId,
        ...(environment.token ? { Authorization: "Bearer " + environment.token } : {}),
      },
      signal: controller.signal,
      credentials: environment.token ? "omit" : "same-origin",
      body: JSON.stringify({ action, value }),
    });
    const data = await response.json();
    if (!response.ok) throw new ClientError(data.error || "Команда не выполнена.", response.status);
    return data;
  } catch (e) {
    if (e instanceof ClientError) throw e;
    throw new ClientError("Нет связи с сервером Doompile.", 0);
  } finally {
    clearTimeout(timeout);
    if (Platform.OS === "web") window.removeEventListener("pagehide", cancel);
  }
}
export function useAgents(
  repository: NotesRepository,
  environment: RecordingEnvironment | undefined,
  state: Snapshot,
) {
  const { width } = useWindowDimensions();
  const desktop = platform === "macos" || (platform === "web" && width >= 900);
  const drafts = useRef(new Map<string, Draft>());
  useEffect(() => {
    drafts.current.clear();
  }, [repository]);
  const [panel, setPanel] = useState<Panel>();
  const [anchor, setAnchor] = useState<Anchor>();
  const [workspace] = useState(() => new AgentScreen());
  const [badge, setBadge] = useState(emptyBadge);
  // A browser storage key is shared across tabs. Commands and refreshes
  // belong to the exact window that sent the user's message.
  const [device, setDevice] = useState(() => (platform === "web" ? uuid() : ""));
  const [shortcuts, setShortcuts] = useState<Shortcuts>({});
  const [shortcutsReady, setShortcutsReady] = useState(platform === "ios");
  const [previousShortcuts, setPreviousShortcuts] = useState<Shortcuts>();
  const savingShortcuts = useRef(false);
  const currentKeys = useRef<Shortcuts>({});
  const handle = useRef<(cmd: DeviceCommand) => boolean>(() => false);
  const opened = useRef(false);
  const [generation, wake] = useState(0);
  const prefs = "doompile:prefs:agents:" + repository.key;
  const online = !!environment && !environment.offline;
  const env = useMemo(
    () => environment,
    [environment?.apiOrigin, environment?.userId, environment?.offline, environment?.token],
  );
  const send = useCallback(
    <T>(action: string, value?: unknown) => {
      if (!env || env.offline) return Promise.reject<T>(new ClientError("Подключись к серверу Doompile.", 0));
      return request<T>(env, action, value);
    },
    [env],
  );
  const [overview, setOverview] = useState<AgentOverview>({ identity: defaultIdentity, subscriptions: [] });
  const [runtime, setRuntime] = useState("");
  useEffect(() => {
    let live = true;
    setRuntime("");
    setOverview({ identity: defaultIdentity, subscriptions: [] });
    void repository.storage
      .getItem(prefs + ":subscription")
      .then((id) => {
        if (live && id) setRuntime((prev) => prev || id);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [prefs, repository]);
  const chooseSubscription = useCallback(
    (id: string) => {
      setRuntime(id);
      void repository.storage.setItem(prefs + ":subscription", id).catch(() => {});
    },
    [prefs, repository],
  );
  const summarize = useCallback((data: AgentSnapshot) => {
    const identity = data.identity ?? defaultIdentity;
    const subscriptions = data.runtimes
      .filter((r) => r.status === "ready")
      .map(({ id, name, provider, target, quota }) => ({ id, name, provider, target, quota }));
    setOverview((prev) =>
      prev.identity.revision === identity.revision &&
      JSON.stringify(prev.subscriptions) === JSON.stringify(subscriptions)
        ? prev
        : { identity, subscriptions },
    );
  }, []);
  const subscription =
    overview.subscriptions.find((item) => item.id === runtime) ?? overview.subscriptions[0];
  const subscriptionId = subscription?.id;
  useEffect(() => {
    if (!online || !state.ready) return;
    let live = true,
      loading = false;
    const refresh = async () => {
      if (!front() || !live || loading) return;
      loading = true;
      try {
        const summary = await send<AgentOverview>("overview");
        if (!live) return;
        setOverview(summary);
        if (!subscriptionId || !summary.subscriptions.some((s) => s.id === subscriptionId)) return;
        const quota = await send<AgentQuota>("quota", subscriptionId);
        if (live)
          setOverview((prev) => ({
            ...prev,
            subscriptions: prev.subscriptions.map((r) => (r.id === subscriptionId ? { ...r, quota } : r)),
          }));
      } catch {
        /* Unavailable limits don't block note editing. */
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 180000);
    const listener = AppState.addEventListener("change", (status) => {
      if (status === "active") void refresh();
    });
    return () => {
      live = false;
      clearInterval(timer);
      listener.remove();
    };
  }, [online, state.ready, subscriptionId, send, generation]);
  const recent = useRef<{ name: (typeof diagnosticEvents)[number]; time: number }[]>([]);
  const record = useCallback((name: (typeof diagnosticEvents)[number]) => {
    if (recent.current.at(-1)?.name === name) return;
    recent.current = [...recent.current.slice(-19), { name, time: Date.now() }];
  }, []);
  useEffect(() => {
    const name = (
      { saved: "sync_ok", saving: "sync_pending", offline: "offline", error: "sync_error" } as const
    )[state.status];
    record(name);
  }, [state.status, record]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      record(state === "active" ? "app_active" : "app_background"),
    );
    return () => subscription.remove();
  }, [record]);
  const diagnostic = async (): Promise<Diagnostic> => {
    let version = "unknown";
    try {
      if (Platform.OS === "web") {
        const response = await fetch("/api/health", { cache: "no-store" });
        version = (await response.json()).commit;
      } else version = await native.appBuild();
    } catch {}
    const os = platform === "web" ? "unknown" : String(Platform.Version);
    return {
      version: /^(?:r\d{8}t\d{6}z-[a-f0-9]{12,40}|[a-f0-9]{7,40}|[0-9.()+ -]{1,36}|development)$/.test(
        version,
      )
        ? version
        : "unknown",
      platform: ["ios", "macos", "web", "android"].includes(platform) ? platform : "other",
      os: /^[0-9_.-]{1,36}$/.test(os) ? os : "unknown",
      sync: state.status === "saving" ? "pending" : state.status,
      recent: recent.current
        .map((e) => ({ name: e.name, secondsAgo: Math.max(0, Math.floor((Date.now() - e.time) / 1000)) }))
        .filter((e) => e.secondsAgo <= 3600),
    };
  };
  const sync = useCallback(async () => {
    await repository.flush();
    await repository.sync();
    return repository.getSnapshot();
  }, [repository]);
  const prepare = async (source: Anchor) => {
    const data = await sync();
    const note = data.notes.find((n) => n.id === source.id);
    if (!note || !note.revision || data.status !== "saved")
      throw Error("Дождись сохранения заметки перед отправкой.");
    // Keep an earlier revision if the owner kept typing while writing the
    // request. The server will require a new comparison of any replacement.
    return { ...source, revision: source.revision || note.revision };
  };
  const updateShortcuts = useCallback(
    async (next: Shortcuts, undo = false) => {
      if (savingShortcuts.current) return false;
      const current = currentKeys.current;
      if (JSON.stringify(current) === JSON.stringify(next)) return true;
      const previous = undo ? undefined : current;
      savingShortcuts.current = true;
      try {
        if (platform === "macos" && !(await native.setWorkspaceShortcuts(next))) return false;
        await repository.storage.setItem(prefs + ":keys", JSON.stringify({ current: next, previous }));
        currentKeys.current = next;
        setPreviousShortcuts(previous);
        setShortcuts(next);
        return true;
      } catch {
        if (platform === "macos") await native.setWorkspaceShortcuts(current);
        return false;
      } finally {
        savingShortcuts.current = false;
      }
    },
    [prefs, repository],
  );
  useEffect(() => {
    // Load the device keymap alongside drafts, even offline. The workspace
    // must not briefly register the default keys before this read completes.
    if (platform === "ios") return;
    let active = true;
    const key = prefs + ":keys";
    let revision = 0;
    async function read() {
      const current = ++revision;
      try {
        const keys = await repository.storage.getItem(key);
        if (!active || current !== revision) return;
        const saved = keys ? JSON.parse(keys) : {};
        const mappings: Shortcuts = saved.current ?? saved;
        if (platform === "macos") await native.setWorkspaceShortcuts(mappings);
        if (!active || current !== revision) return;
        currentKeys.current = mappings;
        setPreviousShortcuts(saved.previous);
        setShortcuts(mappings);
      } catch {
        // Local preference storage can be unavailable. Keep standard keys.
      } finally {
        if (active && current === revision) setShortcutsReady(true);
      }
    }
    void read();
    const unsubscribe = platform === "web" && repository.storage.subscribe?.(key, () => void read());
    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
    };
  }, [prefs, repository]);
  useEffect(() => {
    if (platform === "web" || !online || !state.ready || !shortcutsReady) return;
    let active = true;
    void (async () => {
      const id = await repository.storage.getItem(prefs + ":device");
      if (!active) return;
      const next = id || uuid();
      if (!id) await repository.storage.setItem(prefs + ":device", next);
      if (!active) return;
      setDevice(next);
    })().catch(() => {
      if (active) setDevice(uuid());
    });
    return () => {
      active = false;
    };
  }, [online, state.ready, shortcutsReady, prefs, repository]);
  const actions = useMemo<DeviceAction[]>(
    () => ["open", "theme", "sync", "update", ...(desktop ? ["shortcut" as const] : [])],
    [desktop],
  );
  const execute = useCallback(
    async (cmd: DeviceCommand): Promise<Result> => {
      if (!front()) return "offline";
      if (cmd.action === "view") return workspace.read() ? "ok" : "unavailable";
      if (cmd.action === "sync" || cmd.action === "update") {
        const current = await sync();
        if (current.status !== "saved") return current.status === "offline" ? "offline" : "error";
        if (cmd.action === "sync") return "saved";
        if (platform === "web") return "ok";
        return (await native.checkForUpdates()) ? "ok" : "unavailable";
      }
      if (cmd.action === "shortcut" && desktop && cmd.value && cmd.command) {
        const next = changedShortcut(currentKeys.current, cmd.command, cmd.value, platform === "macos");
        if (!next) return "conflict";
        if (cmd.checkOnly) return "available";
        return (await updateShortcuts(next)) ? "ok" : "unavailable";
      }
      if (cmd.action === "open" && cmd.noteId) {
        const snapshot = await sync();
        if (!snapshot.notes.some((n) => n.id === cmd.noteId)) return "unavailable";
      }
      return handle.current(cmd) ? "ok" : "unavailable";
    },
    [desktop, sync, updateShortcuts, workspace],
  );
  const edit = useRef<number | null>(null);
  const registered = useRef(0);
  const active = useRef(false);
  useEffect(() => {
    if (!device || !online || !shortcutsReady || !state.ready) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let running = false;
    const poll = async () => {
      if (!alive || running) return;
      clearTimeout(timer);
      running = true;
      const register = registered.current < Date.now() - 60000;
      try {
        if (!front()) return;
        const data = await send<AgentBadge>("badge", {
          device,
          register: register
            ? { id: device, platform, name: label + " · " + device.slice(0, 4).toUpperCase(), actions }
            : undefined,
        });
        if (!alive && !data.commands.length) return;
        if (register) registered.current = Date.now();
        active.current = !!data.active;
        setBadge((prev) =>
          prev.active === data.active &&
          prev.waiting === data.waiting &&
          prev.unread === data.unread &&
          prev.lastEdit === data.lastEdit
            ? prev
            : { ...data, commands: [] },
        );
        if (edit.current !== null && data.lastEdit !== edit.current) {
          void repository.sync().catch(() => {});
          workspace.drive({ refresh: true });
        }
        edit.current = data.lastEdit;
        for (const cmd of data.commands) {
          record("device_command");
          const result = await execute(cmd).catch(() => "error" as const);
          const opening = result === "ok" && cmd.action === "open";
          const openedView = opening ? await workspace.afterOpen(cmd) : undefined;
          if (cmd.capture && result === "ok" && (cmd.action === "theme" || cmd.action === "shortcut"))
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const view =
            cmd.capture && front() && result === "ok" ? (opening ? openedView : workspace.read()) : undefined;
          const missing = (opening && !openedView) || (cmd.action === "view" && !view);
          await send("ack", { id: cmd.id, device, result: missing ? "unavailable" : result, view });
          if (
            cmd.action === "update" &&
            result === "ok" &&
            platform === "web" &&
            repository.getSnapshot().status === "saved"
          )
            window.location.reload();
        }
      } catch (e) {
        if (alive && register && e instanceof ClientError && e.status === 409) {
          const id = uuid();
          if (platform !== "web") await repository.storage.setItem(prefs + ":device", id).catch(() => {});
          if (alive) setDevice(id);
        }
      } finally {
        running = false;
        if (alive)
          timer = setTimeout(() => void poll(), active.current ? 1500 : opened.current ? 5000 : 18000);
      }
    };
    registered.current = 0;
    void poll();
    const listener = AppState.addEventListener("change", (status) => {
      if (status === "active") void poll();
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      listener.remove();
    };
  }, [
    device,
    actions,
    online,
    execute,
    prefs,
    repository,
    send,
    generation,
    workspace,
    shortcutsReady,
    state.ready,
  ]);
  const show = (view: Destination = "threads", source?: Anchor) => {
    opened.current = true;
    setAnchor(source);
    setPanel({ view, source, key: uuid() });
    wake((n) => n + 1);
  };
  const close = () => {
    setPanel(undefined);
    setAnchor(undefined);
    opened.current = false;
  };
  const origin =
    environment?.apiOrigin ||
    (Platform.OS === "web" && typeof location !== "undefined" ? location.origin : "");
  return {
    panel,
    drafts,
    identity: overview.identity,
    subscriptions: overview.subscriptions,
    subscription,
    chooseSubscription,
    summarize,
    show,
    close,
    online,
    send,
    origin,
    device,
    badge,
    workspace,
    registration: device
      ? { id: device, platform, name: label + " · " + device.slice(0, 4).toUpperCase(), actions }
      : undefined,
    handle,
    sync,
    prepare,
    diagnostic,
    record,
    shortcutsReady,
    shortcuts,
    previousShortcuts,
    updateShortcuts,
    anchor,
    setAnchor,
    wake: () => wake((n) => n + 1),
  };
}
export type AgentControls = ReturnType<typeof useAgents>;
