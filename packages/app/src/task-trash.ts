import type { JSONContent } from "@tiptap/core";
import { maxDocumentDepth, maxDocumentNodes } from "../../editor/src/content";
import { isDailyTaskList, uuidPattern } from "./daily";
import { insertAt, withoutTrash } from "./trash";

// The last block of a checklist archive is one real list item. It retains
// formatting, attachments and child lists without serializing them as text
// or copying unrelated parts of the source into the task's page.
function nodeAt(doc: JSONContent, path: number[]) {
  let node: JSONContent | undefined = doc;
  for (const index of path) node = node?.content?.[index];
  return node;
}

function replace(doc: JSONContent, path: number[], value: JSONContent): JSONContent {
  if (!path.length) return value;
  const [index, ...rest] = path;
  const content = [...doc.content!];
  content[index] = replace(content[index], rest, value);
  return { ...doc, content };
}

export function cutChecklistItem(doc: JSONContent, path: string) {
  const parentPath = path.split(".").map(Number);
  const index = parentPath.pop()!;
  const block = parentPath.pop()!;
  const parent = nodeAt(doc, parentPath);
  const list = parent?.content?.[block];
  const item = list?.content?.[index];
  if (!parent || list?.type !== "taskList" || item?.type !== "taskItem" || !item.attrs?.taskId) return;
  const content = [...parent.content!];
  const siblings = [...list.content!];
  siblings.splice(index, 1);
  if (siblings.length) content[block] = { ...list, content: siblings };
  else content.splice(block, 1);
  const empty = !content.length;
  if (empty) content.push({ type: "paragraph" });
  return {
    source: replace(doc, parentPath, { ...parent, content }),
    saved: { ...list, content: [item] },
    attrs: {
      trashTaskPath: path, trashTaskEmpty: empty, trashTaskKept: !!siblings.length,
      trashTaskParent: parent.attrs?.taskId ?? parent.attrs?.id ?? parent.type,
      trashTaskAnchor: siblings[index]?.attrs?.taskId ?? siblings[index - 1]?.attrs?.taskId ?? null,
      trashTaskAfter: !siblings[index]?.attrs?.taskId,
    },
  };
}

export function validChecklistArchive(archive: JSONContent): boolean {
  const attrs = archive.attrs;
  const saved = archive.content?.at(-1);
  const item = saved?.content?.[0];
  if (!attrs || !attrs.trashedAt || !attrs.taskStatus || !uuidPattern.test(attrs.taskSourceId) ||
      saved?.type !== "taskList" || saved.content?.length !== 1 || item?.type !== "taskItem" ||
      !uuidPattern.test(attrs.taskSourceItem) || item.attrs?.taskId !== attrs.taskSourceItem ||
      typeof attrs.trashTaskParent !== "string" ||
      (attrs.trashTaskAnchor != null && !uuidPattern.test(attrs.trashTaskAnchor)) ||
      ["trashTaskEmpty", "trashTaskKept", "trashTaskAfter"].some(key => typeof attrs[key] !== "boolean") ||
      typeof attrs.trashTaskPath !== "string" || !/^\d+(?:\.\d+)+$/.test(attrs.trashTaskPath)) return false;
  const path = attrs.trashTaskPath.split(".");
  return path.length <= maxDocumentDepth && path.every((index: string) => Number(index) < maxDocumentNodes);
}

export function restoreChecklistItem(doc: JSONContent, archive: JSONContent) {
  if (!validChecklistArchive(archive)) return;
  const attrs = archive.attrs!;
  const saved = archive.content!.at(-1)!;
  const item = saved.content![0];
  const parentPath = attrs.trashTaskPath.split(".").map(Number);
  let index = parentPath.pop()!;
  let block = parentPath.pop()!;
  const ids = new Set<string>();
  const collect = (node: JSONContent) => {
    if (node.type === "taskItem" && node.attrs?.taskId) ids.add(node.attrs.taskId);
    node.content?.forEach(collect);
  };
  collect(item);
  let duplicate = false;
  function locate(node: JSONContent, path: number[]) {
    if (node.type === "taskItem" && ids.has(node.attrs?.taskId)) duplicate = true;
    if (node.type === "taskList" && isDailyTaskList(node) === isDailyTaskList(saved)) {
      const match = attrs.trashTaskAnchor ? node.content?.findIndex(n =>
        n.attrs?.taskId === attrs.trashTaskAnchor) ?? -1 : -1;
      if (match >= 0 || (isDailyTaskList(node) && path.length === 1)) {
        parentPath.splice(0, parentPath.length, ...path.slice(0, -1));
        block = path.at(-1)!;
        if (match >= 0) index = match + Number(attrs.trashTaskAfter === true);
      }
    }
    node.content?.forEach((child, i) => locate(child, [...path, i]));
  }
  locate(doc, []);
  if (duplicate) return;
  const parent = nodeAt(doc, parentPath);
  const list = parent?.content?.[block];
  let source: JSONContent;
  if (!parent || attrs.trashTaskParent !== (parent.attrs?.taskId ?? parent.attrs?.id ?? parent.type)) {
    // The original enclosing block was removed. Preserve the task without
    // inserting a list into a paragraph or attaching it to another meeting.
    source = insertAt(doc, saved, doc.content?.length);
  } else if (list?.type === "taskList" && isDailyTaskList(list) === isDailyTaskList(saved) &&
      (attrs.trashTaskKept || isDailyTaskList(list))) {
    source = replace(doc, [...parentPath, block], insertAt(list, item, index));
  } else if (attrs.trashTaskEmpty && parent.content?.length === 1 &&
      list?.type === "paragraph" && !list.attrs && !list.content?.length) {
    source = replace(doc, [...parentPath, block], saved);
  } else {
    source = replace(doc, parentPath, insertAt(parent, saved, block));
  }
  return { source, page: { ...withoutTrash(archive), content: archive.content!.slice(0, -1) } };
}
