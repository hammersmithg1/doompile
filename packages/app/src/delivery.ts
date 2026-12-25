import type { JSONContent } from "@tiptap/core";
import { activity } from "./activity";
import { isCaptureNode, uuidPattern } from "./daily";
import { documentKey } from "../../editor/src/document-key";
import type { Note, SaveStatus } from "./model";
import type { NotesRepository } from "./repository";
import { inTrash } from "./trash";
import { isUploadIssue, type Uploads } from "./uploads";
import type { MediaChecks } from "./media-checks";

export const deliveryLabels = {
  saving: "Сохраняем",
  local: "На устройстве",
  checking: "Проверяем файл",
  sending: "Отправляется",
  confirmed: "Синхронизировано",
  failed: "Нужен повтор",
} as const;
export type Delivery = keyof typeof deliveryLabels;
export const deliveryIcons = {
  saving: "more-horizontal",
  local: "cloud",
  checking: "loader-circle",
  sending: "cloud-upload",
  confirmed: "check",
  failed: "circle-alert",
} as const;
// Opaque files share the durable media queue with photos. The distinction
// matters on a second device when checking the type of the remote receipt.
export type Asset = { kind: "audio" | "photo"; id: string; file?: true };
export type RowPart = { id: string; fragment?: boolean };

const rows = new WeakMap<Note, Map<string, JSONContent>>();
function block(note: Note, id: string) {
  let index = rows.get(note);
  if (!index) {
    index = new Map();
    for (const node of note.content.content ?? [])
      if (isCaptureNode(node)) index.set(node.attrs!.captureId, node);
    rows.set(note, index);
  }
  return index.get(id);
}

// Compare just what this row depends on. A newly filed fragment in an
// existing note doesn't invalidate other inbox links to that same document.
// The first editor write may spell out schema defaults on every sibling.
// Compare the same content the editor displays, without rewriting the notes.
export function samePart(note: Note, other: Note | undefined, part?: RowPart) {
  if (!other || note.id !== other.id || note.deletedAt !== other.deletedAt || inTrash(note) !== inTrash(other))
    return false;
  if (note === other) return true;
  if (!part) return note.title === other.title && documentKey(note.content) === documentKey(other.content);
  const node = block(note, part.id);
  const previous = block(other, part.id);
  return !!node && !!previous && (!part.fragment || note.title === other.title) &&
    (node === previous || documentKey(node) === documentKey(previous));
}

const references = new WeakMap<JSONContent, Asset[]>();
export function assets(node: JSONContent) {
  let result = references.get(node);
  if (!result) {
    result = [];
    const visit = (n: JSONContent) => {
      for (const kind of ["photo", "audio"] as const) {
        const id = n.attrs?.[kind + "Id"];
        if (typeof id === "string" && uuidPattern.test(id)) result!.push({ kind, id });
      }
      if (n.type === "attachment" && typeof n.attrs?.fileId === "string" && uuidPattern.test(n.attrs.fileId))
        result!.push({ kind: "photo", id: n.attrs.fileId, file: true });
      if (n.type === "doc") for (const entry of activity(n)) {
        if (entry.kind === "status") continue;
        for (const file of entry.files ?? []) result!.push({ kind: "photo", id: file.fileId, ...(!file.photo && { file: true as const }) });
      }
      n.content?.forEach(visit);
    };
    visit(node);
    references.set(node, result);
  }
  return result;
}

export type DeliveryContext = {
  audio: Uploads;
  photo: Uploads;
  checks: MediaChecks;
};

export function workspaceDelivery(status: SaveStatus, context?: DeliveryContext): {
  status: SaveStatus; label?: string;
} {
  if (status !== "saved" || !context) return { status };
  const queues = [context.audio, context.photo];
  const pending = queues.flatMap(queue => [...queue.items.values()]);
  const checks = context.checks.unresolved();
  if (queues.some(queue => queue.unreadable) || pending.some(isUploadIssue) ||
      checks.some(entry => entry.state !== "checking"))
    return { status: "error", label: "Проверь вложения в профиле" };
  if (pending.includes("sending")) return { status: "saving", label: "Отправляем вложения" };
  if (pending.length) return { status: "offline", label: "Есть вложения только на устройстве" };
  if (checks.length || queues.some(queue => !queue.checked))
    return { status: "saving", label: "Проверяем вложения" };
  return { status: "saved", label: "Синхронизировано" };
}

const priority: Delivery[] = ["failed", "saving", "sending", "checking", "local", "confirmed"];

export function transferState(asset: Asset, context: DeliveryContext): Delivery {
  const queue = context[asset.kind];
  const pending = queue.items.get(asset.id);
  if (pending) return pending === "queued" ? "local" : pending === "sending" ? "sending" : "failed";
  if (queue.confirmed.has(asset.id)) return "confirmed";
  if (queue.unreadable) return "failed";
  if (!queue.checked) return "checking";
  const check = context.checks.get(asset);
  return check === "confirmed" ? "confirmed" : !check || check === "checking" ? "checking" : "failed";
}

export function messageDelivery(
  repository: NotesRepository, day: Note, id: string, context: DeliveryContext | undefined,
  files: Asset[], target?: Note, fragment = false,
): Delivery {
  const states: Delivery[] = [repository.delivery(day, { id })];
  if (target) states.push(repository.delivery(target, fragment ? { id, fragment } : undefined));
  if (context) for (const file of files) states.push(transferState(file, context));
  return priority.find(state => states.includes(state))!;
}
