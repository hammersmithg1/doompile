import type { JSONContent } from "@tiptap/core";
import { strToU8, zipSync, type Zippable } from "fflate";
import { toByteArray } from "base64-js";
import { dailyNoteDate, uuidPattern } from "../../../../packages/app/src/daily";
import { documentText, type Note } from "../../../../packages/app/src/model";
import { activity } from "../../../../packages/app/src/activity";
import { taskStates } from "../../../../packages/app/src/task-pages";
import { validAttachment, type Attachment } from "../../../../packages/editor/src/attachments";
import type { Photos } from "../../../../packages/app/src/photos";
import { exportCalendar } from "./calendar";

const escaped = (value: string) => value.replace(/([\\*_[\]<>])/g, "\\$1");

function fileLink(file: Attachment, paths: Map<string, string>) {
  const name = escaped(file.name);
  const target = paths.get(file.fileId);
  return target ? "[" + name + "](../" + target + ")" : name;
}

function timeline(doc: JSONContent, paths: Map<string, string>) {
  const entries = activity(doc);
  if (!entries.length) return "";
  return "\n\n## Активность\n\n" + entries.map(entry => {
    const actor = entry.author === "agent" ? escaped(entry.name || "Агент") : "Я";
    const pieces = [actor, entry.at];
    if (entry.kind === "status") {
      pieces.push(taskStates[entry.from] + " → " + taskStates[entry.to]);
    } else {
      if (entry.kind === "result") pieces.push("Результат");
      if (entry.text) pieces.push(escaped(entry.text));
      for (const file of entry.files ?? []) pieces.push(fileLink(file, paths));
    }
    return "- " + pieces.join(" · ").replace(/\n/g, "\n    ");
  }).join("\n");
}

function asMarkdown(node: JSONContent, paths: Map<string, string>, depth = 0): string {
  const render = (part: JSONContent) => asMarkdown(part, paths, depth + 1);
  const inline = () => (node.content || []).map(render).join("");
  const blocks = () => (node.content || []).map(render).join("\n\n");
  const file = paths.get(node.attrs?.photoId || node.attrs?.audioId);
  switch (node.type) {
    case "text": {
      let text = escaped(node.text || "");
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
    case "attachment":
      return validAttachment(node.attrs) ? fileLink(node.attrs, paths) : "";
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
  photos: Pick<Photos, "get" | "attachment">,
  userId: string,
  withMedia: boolean,
  progress: (done: number, total: number) => void,
) {
  const files: Zippable = Object.create(null);
  const paths = new Map<string, string>();
  const media = new Map<string, "photo" | "audio" | Attachment>();
  const collect = (node: JSONContent) => {
    const image = node.type === "photo";
    const id = image ? node.attrs?.photoId : node.attrs?.audioId;
    if (typeof id === "string" && uuidPattern.test(id)) media.set(id, image ? "photo" : "audio");
    if (node.type === "attachment" && validAttachment(node.attrs)) media.set(node.attrs.fileId, node.attrs);
    if (node.type === "doc") for (const entry of activity(node)) {
      if (entry.kind !== "status") for (const file of entry.files ?? []) media.set(file.fileId, file);
    }
    node.content?.forEach(collect);
  };
  notes.forEach((note) => collect(note.content));
  let total = 0;
  if (withMedia)
    for (const [id, type] of media) {
      let bytes: Uint8Array, ext: string;
      if (type !== "audio") {
        const data = type === "photo" ? await photos.get(id) : await photos.attachment(type);
        // Keep arbitrary filenames out of archive paths. Export executable
        // or unknown formats as bytes, with the original name in both notes.
        ext = type === "photo" || type.photo
          ? data.startsWith("data:image/png;") ? "png" : "jpg"
          : /\.(pdf|csv|json|txt|docx|xlsx|pptx|rtf|md)$/i.exec(type.name)?.[1].toLowerCase() || "bin";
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
      (header ? "# " + header + "\n\n" : "") + asMarkdown(note.content, paths) + timeline(note.content, paths) + "\n",
    );
  }
  files["notes.json"] = strToU8(JSON.stringify({ version: 1, notes, media: Object.fromEntries(paths) }));
  files["calendar.ics"] = strToU8(exportCalendar(notes));
  return new Blob([zipSync(files, { level: 3 }).slice().buffer], { type: "application/zip" });
}
