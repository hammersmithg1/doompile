// The editor runs in an isolated frame. Only workspace commands cross the
// frame boundary. Browser tabs and native text editing keep their own keys.
const sections = { Digit1: "daily", Digit2: "tasks", Digit3: "notes" } as const;

export function webShortcut(event: KeyboardEvent, desktop: boolean) {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.repeat || event.defaultPrevented ||
      event.isComposing || event.keyCode === 229) return;
  if (!event.shiftKey && event.code === "KeyK") return "search";
  if (event.shiftKey && event.code === "Enter") return "capture";
  if (!desktop) return;
  if (!event.shiftKey && event.code === "Backslash") return "sidebar";
  if (event.shiftKey && Object.hasOwn(sections, event.code)) return sections[event.code as keyof typeof sections];
}

export type WebShortcut = NonNullable<ReturnType<typeof webShortcut>>;

export function isWebShortcut(value: unknown): value is WebShortcut {
  return typeof value === "string" && ["search", "capture", "sidebar", ...Object.values(sections)].includes(value);
}
