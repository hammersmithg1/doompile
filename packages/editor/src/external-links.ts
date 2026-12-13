import type { JSONContent } from "@tiptap/core";

export type WebLink = { href: string; hostname: string };

/** Pure parsing is shared with native, where URL.hostname isn't always available.
 * Display only a literal site name. Never infer a scheme from user-supplied text. */
export function webLink(value: unknown): WebLink | null {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    /[\s<>"\\\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(value)
  )
    return null;
  const match = /^https?:\/\/([^/?#%:@]+)(?::(\d{1,5}))?(?:[/?#]|$)/i.exec(value);
  if (
    !match ||
    match[1].length > 253 ||
    !/^[\p{L}\p{N}_.-]+$/u.test(match[1]) ||
    !match[1].split(".").every(Boolean) ||
    (match[2] && Number(match[2]) > 65535)
  )
    return null;
  return { href: value, hostname: match[1].toLowerCase() + (match[2] ? ":" + match[2] : "") };
}

export function linkRanges(value: string) {
  const links: (WebLink & { from: number; to: number })[] = [];
  for (const match of value.matchAll(/https?:\/\/[^\s<>"\x00-\x1f]+/gi)) {
    const from = match.index;
    if (from && /[\p{L}\p{N}_@]/u.test(value[from - 1])) continue;
    let href = match[0].replace(/[,.!?;:»”’]+$/, "");
    for (const [left, right] of ["()", "[]", "{}"]) {
      let excess = href.split(right).length - href.split(left).length;
      while (excess-- > 0 && href.endsWith(right)) href = href.slice(0, -1);
    }
    const link = webLink(href);
    if (link) links.push({ ...link, from, to: from + href.length });
  }
  return links;
}

export function documentLinks(...documents: (JSONContent | undefined)[]) {
  const links = new Map<string, WebLink>();
  function visit(block: JSONContent) {
    if (block.type === "codeBlock") return;
    if (block.text && !block.marks?.some((m) => m.type === "code")) {
      const explicit = block.marks?.find((m) => m.type === "link");
      if (explicit) {
        const link = webLink(explicit.attrs?.href);
        if (link) links.set(link.href, link);
      } else {
        for (const { href, hostname } of linkRanges(block.text)) links.set(href, { href, hostname });
      }
    }
    if (block.type === "photo" && typeof block.attrs?.caption === "string")
      for (const { href, hostname } of linkRanges(block.attrs.caption)) links.set(href, { href, hostname });
    block.content?.forEach(visit);
  }
  for (const doc of documents) if (doc) visit(doc);
  return [...links.values()];
}
