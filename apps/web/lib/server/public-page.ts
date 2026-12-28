import type { JSONContent } from "@tiptap/core";
import { formatFileSize } from "../../../../packages/app/src/sharing";
import { isBlockDocument } from "../../../../packages/editor/src/content";
import { webLink } from "../../../../packages/editor/src/external-links";
import type { resolvePublication } from "./publications";

const escape = (text: unknown) =>
  String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

function textNode(node: JSONContent) {
  let html = escape(node.text);
  for (const mark of node.marks ?? []) {
    switch (mark.type) {
      case "bold":
        html = "<strong>" + html + "</strong>";
        break;
      case "italic":
        html = "<em>" + html + "</em>";
        break;
      case "code":
        html = "<code>" + html + "</code>";
        break;
      case "strike":
        html = "<s>" + html + "</s>";
        break;
      case "underline":
        html = "<u>" + html + "</u>";
        break;
      case "link": {
        const href = mark.attrs?.href;
        if (webLink(href) || /^mailto:[^\s<>"'\\]+$/i.test(href))
          html = `<a rel="noopener noreferrer nofollow ugc" href="${escape(href)}">${html}</a>`;
      }
    }
  }
  return html;
}

// Render only the selected journal entry. No editor bootstrap, account data,
// arbitrary attributes, hidden properties, linked documents or HTML embeds.
function block(node: JSONContent, path: string): string {
  const inside = () =>
    node.content?.map((child) => block(child, path)).join("") ?? "";
  const attrs = node.attrs ?? {};
  const audio = () =>
    attrs.audioId
      ? `<audio preload="none" controls src="${path}/media/${escape(attrs.audioId)}"></audio>`
      : "";
  switch (node.type) {
    case "doc":
      return inside();
    case "text":
      return textNode(node);
    case "paragraph":
      return "<p>" + (inside() || "<br>") + "</p>";
    case "hardBreak":
      return "<br>";
    case "horizontalRule":
      return "<hr>";
    case "heading": {
      const n = [1, 2, 3, 4, 5, 6].includes(attrs.level) ? attrs.level : 2;
      return `<h${n}>${inside()}</h${n}>`;
    }
    case "bulletList":
      return "<ul>" + inside() + "</ul>";
    case "orderedList":
      return "<ol>" + inside() + "</ol>";
    case "listItem":
      return "<li>" + inside() + "</li>";
    case "blockquote":
      return "<blockquote>" + inside() + "</blockquote>";
    case "codeBlock":
      return "<pre><code>" + inside() + "</code></pre>";
    case "taskList":
      return '<ul class="tasks">' + inside() + "</ul>";
    case "taskItem":
      return `<li class="task${attrs.checked ? " done" : ""}"><span>${attrs.checked ? "☑" : "☐"}</span><div>${inside()}</div></li>`;
    case "meeting":
      return `<section><h2>${escape(attrs.title)}</h2>${audio()}${inside()}</section>`;
    case "audio":
      return audio();
    case "attachment":
      return `<p><a download href="${path}/media/${escape(attrs.fileId)}">${escape(attrs.name)}</a> <span class="sub">${formatFileSize(attrs.size)}</span></p>`;
    case "photo":
      return `<figure><img alt="${escape(attrs.caption)}" loading="lazy" src="${path}/media/${escape(attrs.photoId)}">` +
        (attrs.caption ? "<figcaption>" + escape(attrs.caption) + "</figcaption>" : "") +
        "</figure>";
    case "meetingLink":
    case "noteLink":
      return `<p class="reference">${escape(attrs.title || "Заметка")}</p>`;
    default:
      return "";
  }
}

const styles = `
:root{color-scheme:light dark;--paper:#fffefd;--ink:#191a23;--muted:#6a6a74;--line:#e7e4e0;--soft:#f7f5f2;--link:#286cae}
@media(prefers-color-scheme:dark){:root{--paper:#1e1e20;--ink:#efedef;--muted:#a09da3;--line:#37373a;--soft:#29282b;--link:#7db6f0}}
*{box-sizing:border-box}
body{margin:0;color:var(--ink);background:var(--paper);font:17px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{width:min(100%,760px);margin:auto;padding:0 clamp(20px,5vw,36px) 90px}
header{display:flex;gap:10px;align-items:center;font-size:15px;min-height:74px;border-bottom:1px solid var(--line);margin-bottom:clamp(28px,6vw,64px)}
header b{font-size:17px;letter-spacing:-.7px}header img{border-radius:8px}header span{margin-left:auto;text-overflow:ellipsis;overflow:hidden}
article{overflow-wrap:anywhere;white-space:pre-wrap}
h1,h2,h3,h4,h5,h6{line-height:1.26;letter-spacing:-.025em;margin:1.4em 0 .6em}
h1{font-size:clamp(29px,5vw,42px);font-weight:680;letter-spacing:-.04em}
article>:first-child{margin-top:0}
p,li{margin:.44em 0}
ul,ol{padding-left:1.5em}
.tasks{padding:0}.task{display:flex;gap:10px}.task>div{flex:1;min-width:0}.task p{margin:0}
.done,.reference,figcaption,header span,.sub{color:var(--muted)}
.done>div{text-decoration:line-through}
blockquote{border-left:3px solid #b9d942;padding-left:1em;margin:1em 0}
code,pre{background:var(--soft);border-radius:5px;font: .9em/1.5 ui-monospace,monospace}
code{padding:.12em .26em}pre{padding:18px;overflow:auto}pre code{font-size:1em;padding:0}
hr{margin:2em 0;border:none;border-top:1px solid var(--line)}
a{color:var(--link);text-underline-offset:3px}
audio{display:block;width:100%;margin:1em 0}
figure{margin:1.6em 0}figure img{max-width:100%;border-radius:10px;display:block;margin:auto}
figcaption{margin-top:8px;text-align:center;font-size:14px}
.file{text-align:center;display:flex;flex-direction:column;align-items:center;padding-top:min(9vh,90px)}
.file h1{max-width:100%;font-size:clamp(24px,4vw,32px);margin:24px 0 2px}
.file .sub{font-size:15px;margin-bottom:28px}
.download{display:inline-flex;align-items:center;gap:10px;text-decoration:none;background:#cff641;color:#191a23;font-size:16px;font-weight:600;padding:11px 26px;border-radius:24px}
.download:hover{background:#bfe837}
`;

export function publicPage(
  login: string,
  slug: string,
  entry: ReturnType<typeof resolvePublication>,
) {
  const path = "/" + login + "/" + encodeURIComponent(slug);
  const title =
    entry.kind === "note" ? entry.note.title || "Без названия" : entry.name;
  let content: string;
  if (entry.kind === "note") {
    const doc = entry.note.content;
    content =
      (isBlockDocument(doc) ? "" : "<h1>" + escape(title) + "</h1>") +
      block(doc, path);
  } else {
    content = `<div class="file"><svg viewBox="0 0 56 64" width="56" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"><path fill="var(--soft)" d="M6 3H33L50 20V56Q50 61 45 61H11Q6 61 6 56Z"/><path d="M33 3V20H50M16 33H39M16 42H32"/></svg><h1>${escape(title)}</h1><span class="sub">${formatFileSize(entry.size)}</span><a class="download" href="${path}/download" download><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3V16M6 10l6 6 6-6M4 20H20"/></svg>Скачать</a></div>`;
  }
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
    <title>${escape(title)} · Doompile</title><link rel="icon" href="/brand/app-32.png"><style>${styles}</style></head>
    <body><main><header><img src="/brand/app-32.png" alt="" width="28" height="28"><b>Doompile</b><span>${escape(login)}</span></header>
    <article>${content}</article></main></body></html>`;
}
