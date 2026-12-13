import type { JSONContent } from "@tiptap/core";
import { heading, meetingDocument, paragraph, slotId } from "../../../../packages/app/src/agenda";
import { storeImportedVoice, type ImportedVoice } from "../../../../packages/app/src/browser-recording";
import {
  dailyCaptures,
  localDateKey,
  quickCaptureNode,
  voiceCaptureNode,
} from "../../../../packages/app/src/daily";
import { newNote, type Note } from "../../../../packages/app/src/model";
import type { NotesRepository } from "../../../../packages/app/src/repository";
import { browserPhoto, type Photos } from "../../../../packages/app/src/photos";
import { documentPreview, documentTitle } from "../../../../packages/editor/src/content";
import { collectFiles, relativePath, voicePath } from "./import-archive";
import { calendarEntries } from "./calendar";
import { csvBlocks, markdownBlocks } from "./import-markdown";

const supportedDoc = /\.(md|markdown|txt|csv)$/i;
const notionId = /\s?([a-f0-9]{32})(?:_all)?$/i;
const mimes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  webp: "image/webp",
};
const withoutExtension = (path: string) => path.replace(supportedDoc, "");
const baseTitle = (path: string) =>
  withoutExtension(path).split("/").at(-1)!.replace(notionId, "").trim() || "Без названия";
function sourceKey(path: string) {
  const match = withoutExtension(path).match(notionId);
  return match ? "notion:" + match[1].toLowerCase() + (/\.csv$/i.test(path) ? ":csv" : "") : "file:" + path;
}
async function stableId(key: string) {
  // Namespace source IDs so an exported page cannot pick an existing notebook ID.
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("doompile.import.1/" + key));
  const digits = Array.from(new Uint8Array(hash).slice(0, 16), (n) => n.toString(16).padStart(2, "0")).join(
    "",
  );
  return (
    digits.slice(0, 8) +
    "-" +
    digits.slice(8, 12) +
    "-5" +
    digits.slice(13, 16) +
    "-a" +
    digits.slice(17, 20) +
    "-" +
    digits.slice(20)
  );
}

function imported(id: string, content: JSONContent): Note {
  content.attrs = { ...content.attrs, editorVersion: 2, importKey: id };
  const note = {
    ...newNote(),
    id,
    content,
    title: documentTitle(content),
    preview: documentPreview(content),
  };
  let count = 0;
  function check(node: JSONContent, depth: number) {
    if (++count > 19500 || depth > 38) throw new Error("Слишком много блоков");
    node.content?.forEach((item) => check(item, depth + 1));
  }
  check(content, 0);
  if (new TextEncoder().encode(JSON.stringify(note)).length > 1800000)
    throw new Error("Слишком большая заметка");
  return note;
}

export type ImportedMessage = { day: string; node: JSONContent };
export type ImportPlan = {
  notes: Note[];
  messages: ImportedMessage[];
  files: Map<string, Uint8Array>;
  images: Map<string, JSONContent[]>;
  voices: ImportedVoice[];
  prepared: Map<string, string>;
  stored: Map<string, string>;
  pending?: number;
  meetings: number;
  duplicates: number;
  warnings: string[];
  problems: number;
};

export async function inspectImport(
  input: File[],
  known: Note[],
  onVoice?: (processed: number) => void,
): Promise<ImportPlan> {
  let problems = 0,
    duplicates = 0,
    meetings = 0;
  const warnings: string[] = [];
  const warn = (message: string) => {
    problems++;
    if (warnings.length < 100) warnings.push(message.slice(0, 200));
  };
  const { files, owner, telegram } = await collectFiles(input, warn);
  const knownIds = new Set(known.flatMap((note) => [note.id, note.content.attrs?.importKey]));
  const captures = new Set(known.flatMap((note) => dailyCaptures(note).map((c) => c.id)));
  const notes: Note[] = [],
    messages: ImportedMessage[] = [];
  const images = new Map<string, JSONContent[]>();
  const voices: ImportedVoice[] = [];
  let voiceBytes = 0;
  const fullPaths = new Map<string, string>();
  const folders = new Map<string, string>();
  const decode = (path: string) => new TextDecoder("utf-8", { fatal: true }).decode(files.get(path)!);
  for (const path of files.keys())
    if (supportedDoc.test(path)) {
      const id = await stableId(sourceKey(path));
      fullPaths.set(path, id);
      folders.set(withoutExtension(path), id);
    }
  const image = (from: string, href: string, caption: string, extra: Record<string, string> = {}) => {
    const path = relativePath(from, href);
    if (
      !path ||
      !files.has(path) ||
      owner.get(path) !== owner.get(from) ||
      !Object.hasOwn(mimes, path.split(".").at(-1)!.toLowerCase()) ||
      caption.length > 8192
    )
      return null;
    const node: JSONContent = {
      type: "photo",
      attrs: { ...extra, caption, photoId: "00000000-0000-4000-8000-000000000000" },
    };
    const nodes = images.get(path) ?? [];
    nodes.push(node);
    images.set(path, nodes);
    return node;
  };
  function add(note: Note, event = false) {
    if (knownIds.has(note.id)) {
      duplicates++;
      return;
    }
    knownIds.add(note.id);
    notes.push(note);
    if (event) meetings++;
  }
  for (const [path, id] of fullPaths) {
    if (knownIds.has(id)) {
      duplicates++;
      continue;
    }
    try {
      const data = decode(path);
      const title = baseTitle(path);
      const parentId = folders.get(path.split("/").slice(0, -1).join("/"));
      const problems = new Set<string>();
      const body = /\.txt$/i.test(path)
        ? [heading(title, 1), ...data.split(/\r?\n/).map((line) => paragraph(line))]
        : /\.csv$/i.test(path)
          ? csvBlocks(data, title)
          : markdownBlocks(data, {
              title,
              image: (href, caption) => image(path, href, caption),
              page: (href, text) => {
                const target = relativePath(path, href);
                const noteId = target && fullPaths.get(target);
                return noteId
                  ? {
                      type: "noteLink",
                      attrs: {
                        noteId,
                        title: (text || baseTitle(target!)).slice(0, 180),
                        startedAt: new Date().toISOString(),
                        durationMs: 0,
                      },
                    }
                  : null;
              },
              warn: (reason) => problems.add(reason),
            });
      if (/\.csv$/i.test(path)) problems.add("Строки CSV станут текстом");
      for (const reason of problems) warn(reason + " · " + title);
      add(
        imported(id, { type: "doc", attrs: parentId && parentId !== id ? { parentId } : {}, content: body }),
      );
    } catch {
      warn("Пропуск · " + path.slice(-90) + " · проверь формат и размер");
    }
  }
  for (const path of files.keys()) {
    if (/\.ics$/i.test(path)) {
      try {
        for (const entry of calendarEntries(decode(path), warn)) {
          const parent = entry.parent ? await stableId(entry.parent) : undefined;
          const id =
            parent && entry.occurrence ? slotId(parent, entry.occurrence) : await stableId(entry.key);
          const content = meetingDocument(id, entry.plan, parent);
          if (entry.occurrence) content.attrs!.occurrence = entry.occurrence;
          try {
            add(imported(id, content), true);
          } catch {
            warn("Пропуск · " + entry.plan.title + " · слишком много текста");
          }
        }
      } catch {
        warn("Пропуск · " + path.slice(-90) + " · календарь не читается");
      }
    }
    const saved = telegram.get(path);
    if (saved) {
      try {
        for (const chat of saved)
          for (const raw of chat.messages) {
            if (!raw || typeof raw !== "object") continue;
            const item = raw as Record<string, unknown>;
            if (item.type !== "message") continue;
            const timestamp =
              typeof item.date_unixtime === "string" || typeof item.date_unixtime === "number"
                ? new Date(Number(item.date_unixtime) * 1000)
                : new Date(String(item.date));
            if (!Number.isFinite(timestamp.getTime()) || !Number.isSafeInteger(item.id)) {
              warn("Пропуск сообщения без даты или номера");
              continue;
            }
            const key = "tg:" + String(chat.id ?? "") + "/" + item.id;
            const id = await stableId(key);
            const isVoice = item.media_type === "voice_message" && !item.photo;
            const capturedAt = timestamp.toISOString();
            const day = localDateKey(timestamp);
            if (isVoice) {
              // Keep a caption separate so a prior text-only import can still gain the recording.
              const audioId = await stableId(key + "/voice");
              const source = typeof item.file === "string" ? relativePath(path, item.file) : null;
              const data =
                source && voicePath.test(source) && owner.get(source) === path ? files.get(source) : null;
              if (captures.has(audioId)) duplicates++;
              else if (!data) warn("Нет файла голосового сообщения " + item.id + " или он больше 12 МБ");
              else if ((voiceBytes += data.byteLength) > 160 * 1024 * 1024 || voices.length >= 2000)
                warn("Слишком много голосовых. Раздели перенос на части.");
              else {
                onVoice?.(voices.length + 1);
                try {
                  const { telegramVoice } = await import("./telegram-voice");
                  const sound = await telegramVoice(data);
                  const voice = { id: audioId, startedAt: capturedAt, dailyDate: day, ...sound };
                  voices.push(voice);
                  messages.push({ day, node: voiceCaptureNode(voice) });
                  captures.add(audioId);
                } catch {
                  warn("Пропуск голосового " + item.id + " · нужен целый файл Ogg Opus до 30 минут");
                }
              }
            }
            if (captures.has(id)) {
              duplicates++;
              continue;
            }
            const value = (Array.isArray(item.text) ? item.text : [item.text])
              .map((part) => {
                if (typeof part === "string") return part;
                if (typeof part?.text !== "string") return "";
                return (
                  part.text +
                  (typeof part.href === "string" && /^https?:\/\//i.test(part.href) ? " " + part.href : "")
                );
              })
              .join("")
              .trim();
            const photo =
              typeof item.photo === "string"
                ? image(path, item.photo, value, { captureId: id, capturedAt })
                : null;
            if (!isVoice && !photo && (item.photo || item.file || !value))
              warn("Вложение сообщения " + item.id + " пропущено");
            if (!photo && !value) continue;
            captures.add(id);
            messages.push({
              day,
              node: photo || quickCaptureNode(id, value, capturedAt),
            });
          }
      } catch {
        warn("Не удалось прочитать result.json");
      }
    }
  }
  const used = new Set<JSONContent>();
  const collect = (n: JSONContent) => {
    if (n.type === "photo") used.add(n);
    n.content?.forEach(collect);
  };
  notes.forEach((note) => collect(note.content));
  messages.forEach((m) => collect(m.node));
  for (const [path, refs] of images) if (!refs.some((node) => used.has(node))) images.delete(path);
  for (const path of files.keys()) if (!images.has(path)) files.delete(path);
  return {
    notes,
    messages,
    files,
    images,
    voices,
    meetings,
    duplicates,
    problems,
    warnings,
    prepared: new Map(),
    stored: new Map(),
  };
}

/** Decode only local, referenced files before asking for confirmation. A bad
 * picture cannot strand unrelated pages or trigger a partial upload. */
export async function preparePictures(
  plan: ImportPlan,
  progress: (n: number, total: number) => void,
  decode = browserPhoto,
) {
  const size = plan.images.size;
  if (!size) return;
  let index = 0,
    bytes = 0;
  const skip = new Set<JSONContent>();
  for (const [path, refs] of plan.images) {
    progress(++index, size);
    const type = mimes[path.split(".").at(-1)!.toLowerCase()];
    const file = new File([plan.files.get(path)!.slice().buffer], path.split("/").at(-1)!, { type });
    let encoded = "";
    try {
      encoded = await decode(file);
    } catch {
      plan.problems++;
      if (plan.warnings.length < 100) plan.warnings.push("Не читается фото · " + path.slice(-100));
      for (const node of refs) {
        const { caption, captureId, capturedAt } = node.attrs!;
        if (captureId && !caption) {
          skip.add(node);
          continue;
        }
        const text = caption || "Фото пропущено · " + path.split("/").at(-1)!.slice(-100);
        delete node.attrs;
        Object.assign(node, captureId ? quickCaptureNode(captureId, text, capturedAt) : paragraph(text));
      }
      plan.images.delete(path);
    }
    plan.files.delete(path);
    if (!encoded) continue;
    if ((bytes += encoded.length) > 180 * 1024 * 1024)
      throw new Error("Слишком много фотографий. Раздели перенос на части.");
    plan.prepared.set(path, encoded);
  }
  plan.messages = plan.messages.filter((m) => !skip.has(m.node));
  if (size !== plan.images.size) {
    for (const note of plan.notes) {
      note.title = documentTitle(note.content);
      note.preview = documentPreview(note.content);
    }
  }
}

export async function commitImport(
  plan: ImportPlan,
  repository: NotesRepository,
  photos: Photos,
  userId: string,
  progress: (value: number) => void,
) {
  let done = 0;
  for (const [path, refs] of plan.images) {
    let id = plan.stored.get(path);
    if (!id) {
      const prepared = plan.prepared.get(path);
      if (!prepared) throw new Error("Сначала проверь вложения.");
      id = await photos.store(prepared);
      plan.stored.set(path, id);
      plan.prepared.delete(path);
    }
    for (const node of refs) node.attrs!.photoId = id;
    progress(++done);
  }
  for (const voice of plan.voices) {
    await storeImportedVoice(userId, voice);
    progress(++done);
  }
  const retry = plan.pending !== undefined;
  const count = (plan.pending ??= repository.importNotes(plan.notes, plan.messages));
  if (retry) await repository.retryLocalWrite();
  else await repository.flush();
  if (plan.images.size) void photos.sync();
  return count;
}
