import {
  codexHistory,
  appActions,
  levelTitle,
  serviceAllowed,
} from "../../../../packages/app/src/agent-policy";
import {
  type AgentDevice,
  type AgentProfile,
  type AgentThread,
  requestLabels,
  rights,
} from "../../../../packages/app/src/agents";
import { scopeTree } from "./agent-access";
import { projectNote } from "./agent-text";
import { runtimeById } from "./agent-runtime";
import { notebookCatalog } from "./agent-tools";
import { attachedView } from "./agent-view";
import type { Notes } from "./notes";

// The harness and the model use the same catalog. Discovery never replaces
// per-resource checks in prepare(). A new turn re-evaluates this whole list.
export function capabilities(
  store: Notes,
  thread: AgentThread,
  p: AgentProfile,
  device?: AgentDevice,
  detail = false,
) {
  const tools: string[] = [];
  if (thread.preview || p.channel === "mcp") return { tools };
  if (thread.channel === "support")
    return { tools: thread.develop ? [] : ["ask_user"], ticket: thread.ticket };
  const account = thread.runtime ? runtimeById(store, thread.runtime) : undefined;
  const services =
    account?.services.filter((s) =>
      p.services.some((r) => r.name === s.id && serviceAllowed(r, p, thread.runtime)),
    ) ?? [];
  const app = appActions(p, thread.device);
  const actions =
    device?.id === thread.device ? (device?.actions.filter((a) => app && app[a] !== "deny") ?? []) : [];
  const files = p.workspace?.files;
  const attached = !!attachedView(store, thread);
  tools.push(...notebookCatalog(p), "capabilities", "ask_user", "update_plan");
  if (!p.once) tools.push("request_access");
  if (attached) tools.push("inspect_view");
  if (thread.source) tools.push("edit_selection");
  if (p.daily && (p.workspace ? p.workspace.daily.read === "allow" : tools.includes("fetch")))
    tools.push("read_day");
  if (files?.read) tools.push("list_files", "read_file");
  if (files?.create) tools.push("create_folder");
  if (files?.edit && files.read) tools.push("organize_file");
  if (actions.length) tools.push("control_device");
  if (services.length) tools.push("service_tools", "service_call");
  const tree = detail ? scopeTree(store.db, p.id) : null;
  const branches = tree
    ? p.rules.slice(0, 40).map((r) => {
        const visible = r.root === "*" || rights(p, tree, r.root).read === "allow";
        const note = visible && r.root !== "*" ? store.get(r.root) : undefined;
        const title = note
          ? projectNote(note, (id) => rights(p, tree, id).read === "allow", "deny").title.slice(0, 100)
          : undefined;
        return { root: visible ? r.root : undefined, title, tree: r.tree, actions: r.actions };
      })
    : undefined;
  return {
    tools,
    level: levelTitle(p),
    attached,
    files,
    bb: codexHistory(account) ? "owner_attachment_only" : undefined,
    branchesTruncated: (detail && p.rules.length > 40) || undefined,
    availableHere:
      detail && device
        ? { platform: device.platform, supported: device.actions, allowed: actions }
        : undefined,
    approval: detail
      ? { allow: "по поручению", ask: "остановись до подтверждения", deny: "нужен доступ владельца" }
      : undefined,
    daily: p.daily ? (p.workspace?.daily ?? "by branch") : false,
    device: actions.length ? { name: device?.name, actions, permissions: app } : undefined,
    services,
    branches,
    restrictedServices: detail
      ? account?.services.filter((s) => !services.includes(s)).map((s) => s.name)
      : undefined,
    canRequest: p.once ? undefined : requestLabels,
  };
}
