// The editor runs in an isolated frame. Only workspace commands cross the
// frame boundary. Browser tabs and native text editing keep their own keys.
const sections = { Digit1: "daily", Digit2: "tasks", Digit3: "notes" } as const;

export const shortcutCommands = ["capture", "search", "new-note", "meeting", "photo"] as const;
export type ShortcutCommand = typeof shortcutCommands[number];
export type Shortcuts = Partial<Record<ShortcutCommand, string>>;

export function changedShortcut(current: Shortcuts, name: string, value: string, mac: boolean): Shortcuts | null {
  const key = value.toUpperCase();
  if (!shortcutCommands.includes(name as ShortcutCommand)) return null;
  const next = { ...current };
  if (key === "DEFAULT") delete next[name as ShortcutCommand];
  else {
    // All custom commands use Command/Control + Shift. Keep browser, OS,
    // undo/redo and inspector combinations reserved.
    if (!/^[A-Z]$/.test(key) || (mac ? "QZ" : "BCDIJNOPQRTVWZ").includes(key)) return null;
    next[name as ShortcutCommand] = key;
  }
  const keys = shortcutCommands.map(command => next[command] ??
    (mac && command === "meeting" ? "M" : mac && command === "photo" ? "P" : null)).filter(Boolean);
  return new Set(keys).size === keys.length ? next : null;
}

export function webShortcut(event: KeyboardEvent, desktop: boolean, custom: Shortcuts = {}) {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.repeat || event.defaultPrevented ||
      event.isComposing || event.keyCode === 229) return;
  if (desktop && event.shiftKey) {
    const found = shortcutCommands.find(k => custom[k] && event.code === "Key" + custom[k]);
    if (found) return found;
  }
  if (!(desktop && custom.search) && !event.shiftKey && event.code === "KeyK") return "search";
  if (!(desktop && custom.capture) && event.shiftKey && event.code === "Enter") return "capture";
  if (!desktop) return;
  if (!event.shiftKey && event.code === "Backslash") return "sidebar";
  if (event.shiftKey && Object.hasOwn(sections, event.code)) return sections[event.code as keyof typeof sections];
}

export type WebShortcut = NonNullable<ReturnType<typeof webShortcut>>;

export function isWebShortcut(value: unknown): value is WebShortcut {
  return typeof value === "string" && [...shortcutCommands, "sidebar", ...Object.values(sections)].includes(value);
}
