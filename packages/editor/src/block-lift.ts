import type { Editor } from "@tiptap/core";
import { movableBlock } from "./blocks";

// Only paint an inert copy. ProseMirror remains the sole owner of the source
// nodes and does not see any mutations to their classes or attributes.
export function liftBlock(editor: Editor, at: number, x: number, y: number) {
  const { siblings, index } = movableBlock(editor.state.doc, at);
  const items = siblings.map(pos => {
    const node = editor.view.nodeDOM(pos);
    if (!(node instanceof HTMLElement)) return;
    return { node, box: node.getBoundingClientRect() };
  });
  const source = items[index];
  if (!source || items.some(item => !item)) return;
  const { node, box } = source;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ghost = document.createElement("div");
  ghost.className = "block-lift";
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.style.width = Math.min(innerWidth - 40, box.width + 20) + "px";
  ghost.style.left = (box.left - 10) + "px";
  ghost.style.top = (box.top - 5) + "px";
  const copy = node.cloneNode(true) as HTMLElement;
  copy.removeAttribute("id");
  copy.querySelectorAll("[id]").forEach(n => n.removeAttribute("id"));
  const type = getComputedStyle(node);
  Object.assign(copy.style, {
    fontSize: type.fontSize, fontWeight: type.fontWeight, lineHeight: type.lineHeight,
    letterSpacing: type.letterSpacing, whiteSpace: type.whiteSpace, listStyle: "none", margin: "0",
    display: type.display === "list-item" ? "block" : type.display,
  });
  ghost.append(copy);
  document.body.append(ghost);
  document.documentElement.dataset.lifting = "true";
  const height = Math.min(box.height + 5, innerHeight * .42);
  const fades = node.animate([{ opacity: .15 }, { opacity: .15 }], { duration: 1, fill: "both" });
  const offsets = new Map<number, { animation: Animation; distance: number }>();
  let last = index;
  return {
    move(dx: number, dy: number, scrolled: number) {
      const cursor = y + dy + scrolled;
      const others = items.filter((_, n) => n !== index);
      const next = others.findIndex(item => cursor < item!.box.top + item!.box.height / 2);
      const destination = next < 0 ? others.length : next;
      // Do not feed transformed coordinates back into hit testing. Otherwise
      // the row under the pointer oscillates between the two adjacent slots.
      if (destination !== last) {
        for (let n = 0; n < items.length; n++) {
          const distance = n >= destination && n < index ? height : n <= destination && n > index ? -height : 0;
          const previous = offsets.get(n);
          if ((previous?.distance ?? 0) === distance) continue;
          const element = items[n]!.node;
          const start = getComputedStyle(element).transform;
          previous?.animation.cancel();
          const animation = element.animate([{ transform: start }, { transform: "translateY(" + distance + "px)" }],
            { duration: reduce ? 0 : 135, fill: "both", easing: "ease-out" });
          offsets.set(n, { animation, distance });
        }
        last = destination;
      }
      ghost.style.transform = "translate3d(" + Math.max(-box.left + 12, Math.min(dx, innerWidth - x - 5)) + "px," + dy + "px,0)";
      const rect = items[destination]!.box;
      return { destination, changed: destination !== index,
        top: (destination < index ? rect.top : rect.bottom - height) - scrolled,
        left: box.left, width: box.width, height };
    },
    remove() {
      ghost.remove();
      delete document.documentElement.dataset.lifting;
      fades.cancel();
      for (const { animation } of offsets.values()) animation.cancel();
    },
  };
}
