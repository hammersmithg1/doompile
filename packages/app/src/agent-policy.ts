import {
  type Actions,
  type AgentProfile,
  type AgentRuntime,
  type DeviceGrant,
  type WorkspaceRights,
  type Mode,
  type NoteAction,
  type RequestScope,
  type ScreenView,
  closed,
  emptyProfile,
  deviceActions,
  noteActions,
  availableProfiles,
} from "./agents";

export const levels = {
  create: { title: "Только создание", detail: "Новые заметки, записи в Daily и папки. Без чтения." },
  write: { title: "Чтение и создание", detail: "Поиск, чтение и новые записи. Без правок существующих." },
  full: {
    title: "Полный доступ",
    detail: "Заметки, Daily, файлы и управление приложением. Корзина и обновления с подтверждением.",
  },
  custom: { title: "Настроить вручную", detail: "Выбрать действия и отдельные папки." },
} as const;
export type Level = keyof typeof levels;
export type Column = "read" | "create" | "edit";
export function columns(read: boolean, create: boolean, edit: boolean): Actions {
  return {
    ...closed,
    read: read ? "allow" : "deny",
    create: create ? "allow" : "deny",
    ...(edit && read && { edit: "allow", own: "allow", suggest: "allow" }),
  };
}
export function application(mode: Mode): DeviceGrant["actions"] {
  return { open: mode, theme: mode, shortcut: mode, sync: mode, update: mode === "allow" ? "ask" : mode };
}
export function preset(level: Exclude<Level, "custom">, previous?: AgentProfile): AgentProfile {
  const full = level === "full",
    read = level !== "create";
  const actions: Actions = {
    ...columns(read, true, full),
    ...(read && { media: "allow" }),
    ...(full && { move: "allow", history: "allow", trash: "ask" }),
  };
  return {
    ...forWorkspace(previous),
    rules: [{ root: "*", tree: true, actions }],
    daily: true,
    workspace: {
      daily: { ...actions },
      files: { read, create: true, edit: full },
      app: application(full ? "allow" : "deny"),
    },
  };
}
export function currentAccess(profiles: AgentProfile[], used: string[] | undefined, runtime?: string) {
  const active = profiles.filter((p) => p.channel === "agent");
  const shared = active.find((p) => p.workspace);
  if (shared) return shared;
  const eligible = availableProfiles(active, used, "agent", runtime ?? null);
  return eligible.length === 1 ? eligible[0] : undefined;
}
export function forWorkspace(previous?: AgentProfile, device?: string): AgentProfile {
  const p = previous ?? emptyProfile("agent");
  const notes = rootRights(p);
  const workspace: WorkspaceRights = p.workspace ?? {
    daily: p.daily ? { ...notes } : { ...closed },
    files: { read: false, create: false, edit: false },
    app: p.devices.find((d) => d.device === device)?.actions ?? application("deny"),
  };
  return {
    ...p,
    channel: "agent",
    enabled: true,
    name: "Void",
    expires: null,
    once: false,
    runtime: null,
    devices: [],
    workspace,
    services: p.services.flatMap((s) =>
      s.runtime || p.runtime ? [{ ...s, runtime: s.runtime ?? p.runtime! }] : [],
    ),
  };
}
export function rootRights(p: AgentProfile): Actions {
  return p.rules.find((r) => r.root === "*")?.actions ?? closed;
}
export function sameActions(a: Actions, b: Actions) {
  return (Object.keys(noteActions) as NoteAction[]).every((k) => a[k] === b[k]);
}
export function accessLevel(p?: AgentProfile): Level | undefined {
  if (!p) return;
  if (
    !p.rules.length &&
    !p.devices.length &&
    !p.services.length &&
    (!p.workspace ||
      (!p.daily &&
        Object.values(p.workspace.app).every((v) => v === "deny") &&
        !Object.values(p.workspace.files).some(Boolean)))
  )
    return;
  if (p.workspace && p.rules.length === 1 && p.rules[0].root === "*" && p.daily) {
    for (const level of ["create", "write", "full"] as const) {
      const expected = preset(level);
      const w = expected.workspace!;
      if (
        sameActions(p.rules[0].actions, expected.rules[0].actions) &&
        sameActions(p.workspace.daily, w.daily) &&
        (Object.keys(deviceActions) as (keyof DeviceGrant["actions"])[]).every(
          (k) => p.workspace!.app[k] === w.app[k],
        ) &&
        (["read", "create", "edit"] as const).every((k) => p.workspace!.files[k] === w.files[k])
      )
        return level;
    }
  }
  return "custom";
}
export function levelTitle(p?: AgentProfile) {
  const level = accessLevel(p);
  return !level ? "Только чат" : level === "custom" ? "Свой доступ" : levels[level].title;
}
export const serviceAllowed = (
  s: AgentProfile["services"][number],
  p: AgentProfile,
  runtime: string | null,
) => s.mode !== "deny" && (s.runtime ?? p.runtime) === runtime && !!runtime;
export function appActions(p: AgentProfile, device: string | undefined) {
  return device ? (p.workspace?.app ?? p.devices.find((g) => g.device === device)?.actions) : undefined;
}
export function codexHistory(account?: AgentRuntime) {
  return (
    account?.status === "ready" && account.target === "primary" && (account.provider ?? "codex") === "codex"
  );
}
export const viewTitles: Record<ScreenView["page"], string> = {
  daily: "Daily Inbox",
  notes: "Библиотека",
  note: "Заметка",
  activity: "Активность",
  files: "Файлы",
  profile: "Настройки",
  tasks: "Задачи",
  search: "Поиск",
  start: "Новая вкладка",
  calendar: "Календарь",
  people: "Люди",
  trash: "Корзина",
  history: "История",
};
export const sectionTitles = {
  appearance: "Оформление",
  agents: "Агент",
  safari: "Поиск в Safari",
  transfers: "Перенос данных",
};
export function screenTitle(view: ScreenView) {
  return view.page === "profile" && view.section ? sectionTitles[view.section] : viewTitles[view.page];
}
export const permissionHints: Record<RequestScope, string> = {
  read: "Разреши чтение всех заметок или добавь нужную папку.",
  create: "Разреши создавать заметки в нужной папке.",
  edit: "Выбери чтение и правку для нужных заметок.",
  daily: "Выбери нужные действия в строке Daily Inbox.",
  files: "Проверь доступ к файлам.",
  app: "Проверь раздел «Управление приложением».",
  service: "Выбери нужный сервис внизу экрана.",
  screen: "Прикрепи текущую вкладку к сообщению.",
  history: "Разреши доступ к истории в дополнительных действиях.",
  media: "Разреши читать вложения заметок.",
  move: "Разреши перемещение в нужных папках.",
  trash: "Укажи, можно ли перемещать заметки в корзину.",
};
