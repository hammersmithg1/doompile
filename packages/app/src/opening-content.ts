import type { JSONContent } from "@tiptap/core";

// A link to the first block stays at the top even if the only thing
// after it is an empty editing line. Only a resumed draft has a caret
// at the end of that first block.
export function opensAtEnd(doc: JSONContent, continuing?: boolean, revealPath?: readonly number[]) {
  if (continuing) return true;
  if (revealPath?.length !== 1 || revealPath[0] < 1) return false;
  const blocks = doc.content ?? [];
  const tail = blocks.at(-1);
  const last = blocks.length - (tail?.type === "paragraph" && !tail.content?.length ? 2 : 1);
  const filed = blocks[last];
  return revealPath[0] === last && !!filed?.attrs?.captureId && ["paragraph", "audio", "photo"].includes(filed.type ?? "");
}

// Only the part visible before the editor paints. Walk from the caret for a
// long draft, including within a single large paragraph or nested list. Keep
// the source tree, capture IDs and task metadata untouched.
export function openingBlocks(doc: JSONContent, fromEnd: boolean) {
  let remaining = 2000;
  let rows = 32;
  let nodes = 160;
  let visible = false;
  let photoId: string | undefined;

  function clip(node: JSONContent, depth: number): JSONContent {
    --nodes;
    if (node.type === "text") {
      const raw = node.text ?? "";
      const piece = raw.length <= remaining ? raw
        : fromEnd ? raw.slice(-remaining).replace(/^[\uDC00-\uDFFF]/, "")
        : raw.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, "");
      remaining = Math.max(0, remaining - raw.length);
      visible ||= !!piece;
      return { type: "text", text: piece, marks: node.marks?.slice(0, 8) };
    }
    if (node.type === "hardBreak") {
      --remaining;
      return node;
    }
    if (["photo", "meeting", "audio", "noteLink", "meetingLink", "horizontalRule"].includes(node.type ?? "")) {
      visible = true;
      // Only decode the nearest picture. The editor already owns the rest.
      if (node.type === "photo") photoId ??= node.attrs?.photoId;
      --rows;
      return node;
    }
    visible ||= node.type === "taskItem" || node.type === "listItem";
    const content: JSONContent[] = [];
    const children = node.content ?? [];
    for (let i = 0; i < children.length && remaining && nodes && rows && depth < 12; ++i) {
      const child = children[fromEnd ? children.length - i - 1 : i];
      // Stop at blocks rendered only by the live editor. A board must
      // never flash as an unrelated vertical list while WebKit starts.
      if (child.type === "attachment" || child.type === "taskList" && child.attrs?.board) break;
      content.push(clip(child, depth + 1));
    }
    if (node.type === "paragraph" || node.type === "heading" || node.type === "codeBlock") --rows;
    if (fromEnd) content.reverse();
    const skipped = children.length - content.length;
    const attrs = fromEnd && skipped && node.type === "orderedList"
      ? { ...node.attrs, start: (node.attrs?.start ?? 1) + skipped }
      : node.attrs;
    return { type: node.type, attrs, content };
  }

  const blocks = clip(doc, 0).content ?? [];
  const first = fromEnd ? (doc.content?.length ?? 0) - blocks.length : 0;
  return { blocks, first, visible, photoId };
}
