/** Wire types shared by the hosts. Only the server grants access. */
export type Mode = "deny" | "ask" | "allow";
export const noteActions = {
  read: "Читать и искать",
  suggest: "Предлагать правки",
  create: "Создавать",
  own: "Править созданные агентом",
  edit: "Править любые",
  move: "Перемещать",
  trash: "В корзину",
  history: "Читать историю",
  media: "Получать вложения",
} as const;
export type NoteAction = keyof typeof noteActions;
export type Actions = Record<NoteAction, Mode>;
export const closed: Actions = {
  read: "deny",
  suggest: "deny",
  create: "deny",
  own: "deny",
  edit: "deny",
  move: "deny",
  trash: "deny",
  history: "deny",
  media: "deny",
};
const read: Actions = { ...closed, read: "allow" };
const suggest: Actions = { ...read, suggest: "allow" };
const author: Actions = { ...suggest, create: "allow", own: "allow" };
const editor: Actions = { ...author, edit: "allow", move: "allow", trash: "ask" };
export const accessPresets = {
  read: { label: "Читать", actions: read },
  suggest: { label: "Предлагать", actions: suggest },
  author: { label: "Вести свои", actions: author },
  editor: { label: "Редактировать", actions: editor },
  exclude: { label: "Исключить", actions: closed },
} as const;
export const modes: Record<Mode, string> = { deny: "Запретить", ask: "Спросить", allow: "Авто" };
export type Scope = { root: string; tree: boolean; actions: Actions };
export const deviceActions = {
  open: "Навигация и вкладки",
  theme: "Тема",
  shortcut: "Сочетания клавиш",
  sync: "Проверка синхронизации",
  update: "Проверка обновлений",
} as const;
export type DeviceAction = keyof typeof deviceActions;
export type DeviceGrant = { device: string; actions: Record<DeviceAction, Mode> };
export type WorkspaceRights = {
  daily: Actions;
  files: { read: boolean; create: boolean; edit: boolean };
  app: DeviceGrant["actions"];
};
export const viewPages = [
  "daily",
  "notes",
  "note",
  "tasks",
  "files",
  "profile",
  "search",
  "start",
  "activity",
  "people",
  "trash",
  "history",
  "calendar",
] as const;
export type ViewPage = (typeof viewPages)[number];
export const sectionNames = ["agents", "appearance", "safari", "transfers"] as const;
export type ScreenView = {
  page: ViewPage;
  date: string;
  today?: string;
  section?: (typeof sectionNames)[number];
  note?: string;
  historical?: string;
  compare?: boolean;
  folder?: string;
  selected?: string[];
  rows?: string[];
  tasks?: { id: string; path: string }[];
  meetings?: string[];
  tabs?: string[];
  query?: string;
  filter?: string;
  theme?: "light" | "dark" | "system";
  dark?: boolean;
  keys?: Record<string, string>;
};
export const requestLabels = {
  read: "Читать заметки",
  create: "Создавать заметки",
  edit: "Редактировать заметки",
  daily: "Работать с Daily Inbox",
  files: "Работать с файлами",
  app: "Управлять приложением",
  service: "Подключить сервис",
  screen: "Видеть текущую вкладку",
  history: "Читать историю заметок",
  media: "Читать вложения",
  move: "Перемещать заметки",
  trash: "Отправлять в корзину",
} as const;
export type RequestScope = keyof typeof requestLabels;
export type Skill = { name: string; text: string; enabled: boolean };
export type AgentProfile = {
  id: string;
  version: number;
  name: string;
  channel: "mcp" | "agent" | "support";
  enabled: boolean;
  expires: number | null;
  once: boolean;
  instructions: string;
  skills: Skill[];
  rules: Scope[];
  daily: boolean;
  devices: DeviceGrant[];
  services: { name: string; mode: Mode; runtime?: string }[];
  workspace?: WorkspaceRights;
  runtime: string | null;
};
export function emptyProfile(channel: AgentProfile["channel"]): AgentProfile {
  return {
    id: "",
    version: 0,
    name: channel === "mcp" ? "Внешний доступ" : channel === "support" ? "Обращения" : "Личный",
    channel,
    enabled: true,
    expires: null,
    once: false,
    instructions: "",
    skills: [],
    rules: [],
    daily: false,
    devices: [],
    services: [],
    runtime: null,
  };
}
/** Only this account's active assistants can take a new assignment. An unbound
 * assistant can be used with any account, but cannot hold service grants. */
export function availableProfiles(
  profiles: AgentProfile[],
  used: string[] | undefined,
  channel: "agent" | "support",
  runtime: string | null,
) {
  const now = Date.now();
  return profiles.filter(
    (p) =>
      p.channel === channel &&
      p.enabled &&
      (p.expires === null || p.expires > now) &&
      (!p.once || !used?.includes(p.id)) &&
      (!p.runtime || p.runtime === runtime),
  );
}
export type ScopeNode = {
  id: string;
  revision?: number;
  parentId?: string | null;
  taskSourceId?: string | null;
  dailyDate?: string | null;
};
const level = { deny: 0, ask: 1, allow: 2 };
const intersect = (left: Actions, right: Actions): Actions => {
  if (left === right) return left;
  const result = { ...left };
  for (const key of Object.keys(noteActions) as NoteAction[])
    if (level[right[key]] < level[left[key]]) result[key] = right[key];
  return result;
};
/** A closed branch beats explicit grants below it. A page-only grant never
 * implicitly includes its children. Broken ancestry is unsafe to traverse. */
export function rights(profile: AgentProfile, nodes: ReadonlyMap<string, ScopeNode>, id: string): Actions {
  if (
    !profile.enabled ||
    profile.channel === "support" ||
    (profile.expires !== null && profile.expires <= Date.now())
  )
    return closed;
  const root = nodes.get(id);
  if (!root) return closed;
  if (root.dailyDate && profile.workspace) {
    // A daily page is independent of the library, except for explicit exclusions.
    const rule = profile.rules.find((r) => r.root === id);
    if (!profile.daily || rule?.actions.read === "deny") return closed;
    if (!root.parentId && !root.taskSourceId)
      return rule ? intersect(rule.actions, profile.workspace.daily) : profile.workspace.daily;
  }
  const all = profile.rules.find((r) => r.root === "*")?.actions;
  if (all?.read === "deny" && !profile.workspace) return closed;
  // An inline task can have its own place in the tree. Resolve both paths
  // bottom-up, including exclusions on either side, without recursive calls.
  const stack = [id];
  const active = new Set<string>();
  const resolved = new Map<string, Actions>();
  while (stack.length) {
    const key = stack[stack.length - 1];
    const node = nodes.get(key);
    if (!node || (node.dailyDate && !profile.daily)) return closed;
    active.add(key);
    const parent = node.parentId ?? node.taskSourceId;
    const source = node.taskSourceId;
    const next = parent && !resolved.has(parent) ? parent : source && !resolved.has(source) ? source : null;
    if (next) {
      if (active.has(next)) return closed;
      stack.push(next);
      continue;
    }
    const rule = profile.rules.find((r) => r.root === key && (id === key || r.tree));
    if (rule?.actions.read === "deny") return closed;
    const inherited = parent ? resolved.get(parent)! : (all ?? closed);
    const allowed = source && source !== parent ? intersect(inherited, resolved.get(source)!) : inherited;
    const inheritedDaily = node.dailyDate && profile.workspace ? profile.workspace.daily : undefined;
    const grant = rule?.actions ?? allowed;
    resolved.set(
      key,
      inheritedDaily ? (parent || source || rule ? intersect(inheritedDaily, grant) : inheritedDaily) : grant,
    );
    stack.pop();
    active.delete(key);
  }
  return resolved.get(id) ?? closed;
}
export function widened(before: Actions, after: Actions) {
  return (Object.keys(noteActions) as NoteAction[]).some((a) => level[after[a]] > level[before[a]]);
}
export type AgentReference = {
  kind: "note" | "person" | "file" | "bb";
  id: string;
  label: string;
  revision?: number;
  mode?: "ask" | "text" | "metadata";
};
export const maxReferences = 8;
export function isTextAttachment(name: string) {
  return /\.(txt|md|mdx|markdown|csv|tsv|srt|vtt|log|json|jsonl|xml|yaml|yml|html?|css|js|ts|jsx|tsx|py|swift|sql|toml)$/i.test(
    name,
  );
}
export type Anchor = { id: string; revision: number; text: string; from?: number; to?: number };
export type AgentService = { id: string; name: string; tools: number };
export type Provider = "codex" | "claude";
export const providerNames = { codex: "Codex", claude: "Claude Code" };
export type AgentQuota = {
  checkedAt: number;
  windows: { used: number; minutes: number; resetsAt?: number }[];
};
export type VoidIdentity = { name: string; avatar: string; revision: number };
export const defaultIdentity: VoidIdentity = { name: "Void", avatar: "", revision: 0 };
export type AgentRuntime = {
  id: string;
  provider?: Provider;
  target?: "primary" | "isolated";
  quota?: AgentQuota;
  name: string;
  status: "ready" | "offline" | "login";
  services: AgentService[];
  scanning?: boolean;
  limited?: boolean;
  volatile?: boolean;
};
export type AgentLogin = { id: string; url?: string; code?: string; provider?: Provider };
export type AgentOverview = {
  identity: VoidIdentity;
  subscriptions: Pick<AgentRuntime, "name" | "id" | "target" | "provider" | "quota">[];
};
export type McpConnection = { id: string; profile: string; client: string; until: number };
export type AgentDevice = {
  id: string;
  name: string;
  seen: number;
  actions: DeviceAction[];
  platform?: string;
};
export type AgentStatus = "queued" | "running" | "waiting" | "device" | "done" | "failed" | "stopped";
export const statusLabel: Record<AgentStatus, string> = {
  queued: "В очереди",
  running: "Работает",
  waiting: "Нужно решение",
  device: "Ждёт устройство",
  done: "Готово",
  failed: "Ошибка",
  stopped: "Остановлен",
};
export const inProgress = (status: AgentStatus) =>
  ["queued", "running", "waiting", "device"].includes(status);
export type ThreadFilter = { filter: "all" | "active" | "waiting"; query: string };
export type AgentThread = {
  id: string;
  profile: string;
  version: number;
  runtime: string | null;
  title: string;
  name: string;
  status: AgentStatus;
  created: number;
  updated: number;
  source?: Anchor;
  /** A device can supply a live view only for the owner message that attached it. */
  screenDevice?: string;
  contextAfter?: number;
  channel: AgentProfile["channel"];
  preview?: boolean;
  develop?: boolean;
  ticket?: number;
  device?: string;
  unread?: boolean;
  summary?: { note?: string; account?: string; action?: string; ticketStatus?: string };
};
export type AgentEvent = {
  id: number;
  thread: string;
  time: number;
  kind:
    | "user"
    | "assistant"
    | "step"
    | "tool"
    | "approval"
    | "result"
    | "error"
    | "suggestion"
    | "ticket"
    | "question"
    | "access"
    | "answer"
    | "plan";
  options?: string[];
  completed?: number;
  scope?: RequestScope;
  tool?: string;
  screen?: string;
  text: string;
  detail?: string;
  noteId?: string;
  status?: "pending" | "accepted" | "rejected" | "done" | "failed" | "cancelled";
  before?: string;
  after?: string;
  undo?: boolean;
  approval?: number;
  recipients?: string[];
  references?: AgentReference[];
};
export type DeviceCommand = {
  id: number;
  action: DeviceAction | "view";
  capture?: boolean;
  folderId?: string;
  section?: (typeof sectionNames)[number];
  noteId?: string;
  page?: string;
  value?: string;
  command?: string;
  date?: string;
  checkOnly?: boolean;
};
export type Exposure = { profile: string; note: string; revision: number; name: string };
export type AgentSnapshot = {
  identity?: VoidIdentity;
  primary?: boolean;
  isolated?: boolean;
  profiles: AgentProfile[];
  usedProfiles?: string[];
  threads: AgentThread[];
  threadCount?: number;
  events: AgentEvent[];
  devices: AgentDevice[];
  runtimes: AgentRuntime[];
  exposures: Exposure[];
  connections: McpConnection[];
  instructions: string;
  instructionVersion: number;
  selected?: string;
  canConnect: boolean;
  tickets: Ticket[];
  moreThreads: boolean;
  moreEvents: boolean;
};
export type AgentBadge = {
  active: number;
  waiting: number;
  unread: number;
  commands: DeviceCommand[];
  lastEdit: number;
};
export type InstructionVersion = { version: number; instructions: string; skills: Skill[] };
export type Ticket = { id: number; title: string; thread: string; status: string; release?: string };
export type Diagnostic = {
  version: string;
  platform: string;
  os: string;
  sync: string;
  recent: { name: (typeof diagnosticEvents)[number]; secondsAgo: number }[];
};
export const diagnosticEvents = [
  "sync_ok",
  "sync_error",
  "sync_pending",
  "offline",
  "editor_error",
  "editor_ready",
  "app_active",
  "app_background",
  "recording",
  "upload_failed",
  "save_conflict",
  "theme",
  "device_command",
] as const;
export const diagnosticLabels: Record<(typeof diagnosticEvents)[number], string> = {
  sync_ok: "Синхронизация завершена",
  sync_error: "Ошибка синхронизации",
  sync_pending: "Сохранение",
  offline: "Нет связи",
  editor_error: "Ошибка редактора",
  editor_ready: "Открытие заметки",
  app_active: "Окно активно",
  app_background: "Приложение в фоне",
  recording: "Запись",
  upload_failed: "Ошибка вложения",
  save_conflict: "Конфликт сохранения",
  theme: "Смена темы",
  device_command: "Команда устройства",
};
const platforms: Record<string, string> = { macos: "macOS", ios: "iOS", web: "Браузер", android: "Android" };
const syncStates: Record<string, string> = {
  saved: "Сохранено",
  pending: "Сохранение",
  syncing: "Синхронизация",
  offline: "Нет связи",
  error: "Ошибка синхронизации",
};
export function diagnosticSummary(info: Diagnostic) {
  const os = info.os === "unknown" ? "" : " " + info.os;
  const build =
    info.version === "development" ? "Тестовая версия" : info.version === "unknown" ? "" : info.version;
  return [(platforms[info.platform] ?? "Устройство") + os, build, syncStates[info.sync]]
    .filter(Boolean)
    .join(" · ");
}
