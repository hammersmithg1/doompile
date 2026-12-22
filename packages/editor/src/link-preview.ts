import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import type { Node } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { linkRanges, webLink } from "./external-links";
import { mentionId, mentionTitle } from "./note-context";
import "./bridge";

// Pasted bookmarks and calendar descriptions are plain text. Detect them
// visually without rewriting the document or polluting the text undo stack.
export const PlainLinks = Extension.create({
  name: "plainLinks",
  addProseMirrorPlugins() {
    const cache = new WeakMap<Node, ReturnType<typeof linkRanges>>();
    function ranges(doc: Node) {
      const result: Decoration[] = [];
      doc.descendants((node, pos) => {
        if (node.type.name === "codeBlock") return false;
        if (!node.isText || node.marks.some((mark) => ["link", "code"].includes(mark.type.name))) return;
        let links = cache.get(node);
        if (!links) {
          links = linkRanges(node.text ?? "");
          cache.set(node, links);
        }
        for (const { href, from, to } of links)
          result.push(
            Decoration.inline(pos + from, pos + to, {
              class: "plain-link",
              "data-open-url": href,
              role: "link",
              tabindex: "0",
            }),
          );
      });
      return DecorationSet.create(doc, result);
    }
    return [
      new Plugin<DecorationSet>({
        state: {
          init: (_, state) => ranges(state.doc),
          apply: (tr, old) => (tr.docChanged ? ranges(tr.doc) : old),
        },
        props: {
          decorations(state) {
            return this.getState(state);
          },
        },
      }),
    ];
  },
});

export function installLinks(active: () => boolean, openWeb: (href: string) => void, openPerson?: (id: string) => void) {
  const panel = document.createElement("div");
  panel.className = "open-link";
  panel.hidden = true;
  const open = document.createElement("a");
  open.rel = "noopener noreferrer";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "×";
  close.setAttribute("aria-label", "Закрыть ссылку");
  panel.append(open, close);
  document.body.append(panel);
  let current: Element | undefined;
  const dismiss = () => {
    current = undefined;
    panel.hidden = true;
  };
  const editor = document.getElementById("editor")!;
  function reveal(target: Element, keyboard: boolean, activation = true) {
    if (!active() || !editor.contains(target)) return;
    const value = target.getAttribute("href") || target.getAttribute("data-open-url");
    if (openPerson && value && target.getAttribute("title") === mentionTitle) {
      const id = mentionId(value, window.__DOOMPILE_MEDIA_STATE__?.mentionOrigin);
      if (id) {
        // Scrolling/repositioning an existing popover must never navigate.
        if (activation) { dismiss(); openPerson(id); }
        return true;
      }
    }
    const link = webLink(value);
    const mail = typeof value === "string" && /^mailto:[^\s<>\\?@]+@[^\s<>\\?@]+$/i.test(value);
    if (!link && !mail) return;
    let url: URL;
    try {
      url = new URL(value!);
    } catch {
      return;
    }
    current = target;
    open.href = url.href;
    open.textContent = mail ? "Написать " + url.pathname : "Открыть " + url.host;
    open.title = url.href;
    panel.hidden = false;
    const scroller = document.querySelector<HTMLElement>(".editor-scroll")!;
    const bottom = Math.min(innerHeight, scroller.getBoundingClientRect().bottom);
    const bounds = target.getBoundingClientRect();
    const left = Math.max(6, Math.min(bounds.left, innerWidth - panel.offsetWidth - 6));
    const top =
      bounds.bottom + 5 + panel.offsetHeight < bottom
        ? bounds.bottom + 5
        : bounds.top - panel.offsetHeight - 5;
    panel.style.left = left + "px";
    panel.style.top = Math.max(4, Math.min(top, bottom - panel.offsetHeight - 4)) + "px";
    if (keyboard) open.focus({ preventScroll: true });
  }
  open.addEventListener("click", (event) => {
    if (!event.isTrusted || !active()) {
      event.preventDefault();
      return;
    }
    // WKNavigationDelegate handles only the user's actual link activation.
    // The browser's sandboxed frame delegates to the current host document.
    if (!window.ReactNativeWebView) {
      event.preventDefault();
      openWeb(open.href);
    }
    requestAnimationFrame(dismiss);
  });
  const selector = "a[href],.plain-link";
  // WKWebView can focus editable text and raise the keyboard without
  // delivering a click. Finish a short tap before that focus change. A hold,
  // drag, text selection or second tap on the same address stays editable.
  let touch: { link: Element; x: number; y: number; time: number } | undefined;
  editor.addEventListener(
    "touchstart",
    (event) => {
      touch = undefined;
      if (!event.isTrusted || !active() || event.touches.length !== 1 || !(event.target instanceof Element))
        return;
      const link = event.target.closest(selector);
      if (!link || link === current) return;
      const point = event.touches[0];
      touch = { link, x: point.clientX, y: point.clientY, time: event.timeStamp };
    },
    { passive: true },
  );
  editor.addEventListener(
    "touchcancel",
    () => {
      touch = undefined;
    },
    { passive: true },
  );
  editor.addEventListener(
    "touchend",
    (event) => {
      const start = touch;
      touch = undefined;
      if (
        !start ||
        !event.isTrusted ||
        !event.cancelable ||
        event.changedTouches.length !== 1 ||
        event.timeStamp - start.time > 400 ||
        window.getSelection()?.isCollapsed === false
      )
        return;
      const end = event.changedTouches[0];
      if (Math.hypot(end.clientX - start.x, end.clientY - start.y) > 10) return;
      const hit = document.elementFromPoint(end.clientX, end.clientY);
      if (!start.link.contains(hit)) return;
      if (reveal(start.link, false) || current === start.link) event.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || open.contains(event.target)) return;
    const link = event.target.closest(selector);
    const repeat = link && link === current;
    dismiss();
    if (!link) return;
    event.preventDefault();
    if (repeat) return;
    if (event.isTrusted && window.getSelection()?.isCollapsed !== false) reveal(link, event.detail === 0);
  });
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        event.key !== "Enter" ||
        !(event.target instanceof Element) ||
        !event.target.matches(selector) ||
        !editor.contains(event.target)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      reveal(event.target, true);
    },
    true,
  );
  for (const event of ["blur", "doompile-active"]) window.addEventListener(event, dismiss);
  // A tap on an editable address can cause the software keyboard to appear.
  // Keep the action aligned while the editable viewport changes size.
  const layout = () => {
    if (!current) return;
    const rect = current.getBoundingClientRect();
    if (!current.isConnected || rect.bottom < 0 || rect.top >= innerHeight) dismiss();
    else reveal(current, false, false);
  };
  window.addEventListener("resize", layout);
  document.addEventListener("scroll", layout, true);
  document.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Element && !panel.contains(event.target) && !event.target.closest(selector))
      dismiss();
  });
  editor.addEventListener("beforeinput", dismiss);
  return () => {
    if (!current) return false;
    const restore = panel.contains(document.activeElement) ? current.closest<HTMLElement>(".tiptap") : null;
    dismiss();
    restore?.focus({ preventScroll: true });
    return true;
  };
}
