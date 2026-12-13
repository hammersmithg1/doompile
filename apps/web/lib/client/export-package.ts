import type { JSONContent } from "@tiptap/core";
import { strToU8, zipSync, type Zippable } from "fflate";
import { toByteArray } from "base64-js";
import { dailyNoteDate, uuidPattern } from "../../../../packages/app/src/daily";
import { documentText, type Note } from "../../../../packages/app/src/model";
import type { Photos } from "../../../../packages/app/src/photos";
import { exportCalendar } from "./calendar";

function asMarkdown(node: JSONContent, paths: Map<string, string>, depth = 0): string {
  const render = (part: JSONContent) => asMarkdown(part, paths, depth + 1);
  const inline = () => (node.content || []).map(render).join("");
  const blocks = () => (node.content || []).map(render).join("\n\n");
  const file = paths.get(node.attrs?.photoId || node.attrs?.audioId);
  switch (node.type) {
    case "text": {
      let text = (node.text || "").replace(/([\\*_[\]<>])/g, "\\$1");
      for (const mark of node.marks || []) {
        if (mark.type === "bold") text = "**" + text + "**";
        if (mark.type === "italic") text = "_" + text + "_";
        if (mark.type === "strike") text = "~~" + text + "~~";
        if (mark.type === "code") text = String.fromCharCode(96) + text + String.fromCharCode(96);
        if (mark.type === "link" && /^(?:https?:|mailto:)/i.test(mark.attrs?.href))
          text = "[" + text + "](" + mark.attrs?.href + ")";
      }
      return text;
    }
    case "hardBreak":
      return "  \n";
    case "paragraph":
      return inline();
    case "heading":
      return "#".repeat(Math.max(1, Math.min(3, Number(node.attrs?.level) || 1))) + " " + inline();
    case "blockquote":
      return blocks()
        .split("\n")
        .map((line) => "> " + line)
        .join("\n");
    case "horizontalRule":
      return "---";
    case "codeBlock":
      return "~~~\n" + documentText(node) + "\n~~~";
    case "taskList":
    case "orderedList":
    case "bulletList":
      return (node.content || [])
        .map((child, i) => {
          const prefix =
            node.type === "taskList"
              ? child.attrs?.checked
                ? "- [x] "
                : "- [ ] "
              : node.type === "orderedList"
                ? i + 1 + ". "
                : "- ";
          return prefix + (child.content || []).map(render).join("\n").replace(/\n/g, "\n    ");
        })
        .join("\n");
    case "noteLink":
    case "meetingLink":
      return "[" + documentText(node).replace(/\]/g, "\\]") + "](" + node.attrs?.noteId + ".md)";
    case "photo":
      return file
        ? "![" + String(node.attrs?.caption || "Фото").replace(/\]/g, "\\]") + "](../" + file + ")"
        : documentText(node);
    case "audio":
      return file ? "[Голосовое сообщение](../" + file + ")" : documentText(node);
    case "meeting":
      return (
        "# " +
        String(node.attrs?.title || "Встреча") +
        "\n\n" +
        blocks() +
        (file ? "\n\n[Запись встречи](../" + file + ")" : "")
      );
    default:
      return blocks();
  }
}

/** Portable snapshots stay in the local browser. Do not fetch embedded links. */
export async function exportPackage(
  notes: Note[],
  photos: Photos,
  userId: string,
  withMedia: boolean,
  progress: (done: number, total: number) => void,
) {
  const files: Zippable = Object.create(null);
  const paths = new Map<string, string>();
  const media = new Map<string, "photo" | "audio">();
  const collect = (node: JSONContent) => {
    const image = node.type === "photo";
    const id = image ? node.attrs?.photoId : node.attrs?.audioId;
    if (typeof id === "string" && uuidPattern.test(id)) media.set(id, image ? "photo" : "audio");
    node.content?.forEach(collect);
  };
  notes.forEach((note) => collect(note.content));
  let total = 0;
  if (withMedia)
    for (const [id, type] of media) {
      let bytes: Uint8Array, ext: string;
      if (type === "photo") {
        const data = await photos.get(id);
        ext = data.startsWith("data:image/png;") ? "png" : "jpg";
        bytes = toByteArray(data.slice(data.indexOf(",") + 1));
      } else {
        const response = await fetch("/api/v2/media/" + id, {
          headers: { "X-Doompile-User-ID": userId },
          cache: "no-store",
          credentials: "same-origin",
        });
        const mime = response.headers.get("content-type") || "";
        if (!response.ok || !mime.startsWith("audio/")) throw new Error("Запись пока не синхронизирована");
        if (total + Number(response.headers.get("content-length")) > 150 * 1024 * 1024) {
          await response.body?.cancel();
          throw new Error("Размер вложений больше 150 МБ");
        }
        bytes = new Uint8Array(await response.arrayBuffer());
        ext =
          mime === "audio/mp4"
            ? "m4a"
            : mime === "audio/mpeg"
              ? "mp3"
              : mime.slice(6).replace(/[^a-z0-9]/gi, "");
      }
      total += bytes.byteLength;
      if (total > 150 * 1024 * 1024) throw new Error("Размер вложений больше 150 МБ");
      const path = "media/" + id + "." + ext;
      files[path] = [bytes, { level: 0 }];
      paths.set(id, path);
      progress(paths.size, media.size);
    }
  for (const note of notes) {
    const header = dailyNoteDate(note) || (note.content.attrs?.editorVersion !== 2 ? note.title : "");
    files["notes/" + note.id + ".md"] = strToU8(
      (header ? "# " + header + "\n\n" : "") + asMarkdown(note.content, paths) + "\n",
    );
  }
  files["notes.json"] = strToU8(JSON.stringify({ version: 1, notes, media: Object.fromEntries(paths) }));
  files["calendar.ics"] = strToU8(exportCalendar(notes));
  return new Blob([zipSync(files, { level: 3 }).slice().buffer], { type: "application/zip" });
}
