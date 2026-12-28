import type { Editor, JSONContent } from "@tiptap/core";
import { TaskItem } from "@tiptap/extension-list";
import type { Node as DocNode } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { mediaBlockId } from "./media";
import { editorIcon } from "./icons";
import type { InlineDetails, NoteAction } from "./note-context";

// Older documents promoted every checkbox. Normalize on the way into
// ProseMirror only. Opening a document must never write a migration.
export function editorChecklist(node: JSONContent): JSONContent {
  const item = node.type === "taskItem" && node.attrs?.checkOnly == null
    ? { ...node, attrs: { ...node.attrs, checkOnly: false } } : node;
  if (!node.content) return item;
  const content = node.content.map(editorChecklist);
  return content.some((child, i) => child !== node.content![i]) ? { ...item, content } : item;
}

export function currentItem(editor: Editor) {
  const { $from, $to } = editor.state.selection;
  for (let d = $from.sharedDepth($to.pos); d > 0; d--) {
    if ($from.node(d).type.name === "taskItem")
      return { item: $from.node(d), pos: $from.before(d), list: $from.node(d - 1), listPos: $from.before(d - 1) };
  }
}

export function toggleTask(editor: Editor, at = currentItem(editor)?.pos) {
  if (!editor.isEditable || at === undefined) return false;
  const { state, view } = editor;
  const item = state.doc.nodeAt(at);
  if (!item || item.type.name !== "taskItem") return false;
  const tr = state.tr.setNodeMarkup(at, undefined, {
    ...item.attrs, checkOnly: !item.attrs.checkOnly, taskId: item.attrs.taskId || mediaBlockId(),
  });
  view.dispatch(closeHistory(tr));
  view.focus();
  return true;
}

type Send = (action: NoteAction) => void;

function itemTitle(item: DocNode) {
  return item.firstChild?.textContent.trim().slice(0, 100) || "Без названия";
}

export function openInline(editor: Editor, pos: number, send: Send) {
  const { state, view } = editor;
  const item = state.doc.nodeAt(pos);
  if (!editor.isEditable || item?.type.name !== "taskItem" || item.attrs.checkOnly) return;
  if (!item.textContent.trim()) {
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos + 2)));
    view.focus();
    return;
  }
  let id = item.attrs.taskId;
  if (!id) {
    id = mediaBlockId();
    view.dispatch(state.tr.setNodeMarkup(pos, undefined, { ...item.attrs, taskId: id }).setMeta("addToHistory", false));
  }
  send({ action: "open-inline", id });
}

function control(label: string, icon: Parameters<typeof editorIcon>[0], run: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = editorIcon(icon);
  button.onmousedown = e => e.preventDefault();
  button.onclick = run;
  return button;
}

function relatedWork(id: string, details: InlineDetails | undefined, send: Send) {
  const summary = document.createElement("div");
  summary.className = "task-summary";
  if (details?.preview) {
    const preview = document.createElement("div");
    preview.className = "task-preview";
    preview.textContent = details.preview;
    summary.append(preview);
  }
  for (const { id: item, title, checked } of details?.subtasks ?? []) {
    const row = document.createElement("div");
    row.className = "task-subrow";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = checked;
    checkbox.setAttribute("aria-label", "Выполнено: " + title);
    checkbox.onchange = () => {
      checkbox.checked = checked;
      send({ action: "check-subtask", id, item, checked: !checked });
    };
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = title;
    open.onclick = () => send({ action: "open-subtask", id, item });
    row.append(checkbox, open);
    summary.append(row);
  }
  if (details?.activity) {
    const link = control("Открыть активность задачи", "history", () => send({ action: "open-activity", id }));
    link.className = "task-log";
    link.append("Активность · " + details.activity);
    summary.append(link);
  }
  return summary;
}

// The title stays a real paragraph. Controls and previews are decorations,
// so moving, indenting or duplicating a row retains its native list behavior.
export function checklistItem(send: Send) {
  let details = window.__DOOMPILE_OPTIONS__?.initialContext?.inline;
  let desktop = document.documentElement.dataset.desktop === "true";
  const collapsed = new Set<string>();
  const embedded = window.__DOOMPILE_OPTIONS__?.embedded;
  const readOnly = window.__DOOMPILE_READONLY__;
  return TaskItem.extend({
    addKeyboardShortcuts() {
      return { ...this.parent?.(), "Mod-Enter": () => toggleTask(this.editor) };
    },
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [...(this.parent?.() ?? []), new Plugin({
        props: {
          decorations({ doc }) {
            const decos: Decoration[] = [];
            doc.descendants((node, pos) => {
              if (node.type.name === "taskList" && node.attrs.board) return false;
              if (node.type.name !== "taskItem" || !node.firstChild) return;
              const { taskId: id, checkOnly, dueDate, checked, inProgress } = node.attrs;
              const plain = !!checkOnly;
              const info = id ? details?.[id] : undefined;
              const expandable = !plain && (node.childCount > 1 || info?.preview || info?.subtasks.length || info?.activity);
              const folded = !!(id && expandable && collapsed.has(id));
              const title = itemTitle(node);
              if (!plain) decos.push(Decoration.node(pos, pos + node.nodeSize, {
                class: "inline-task" + (folded ? " task-folded" : ""),
                "data-status": checked ? "done" : inProgress ? "doing" : "todo",
              }));
              // A hidden inline button still appears as an object in WebKit's
              // text value. Touch users promote rows from the block menu.
              if (readOnly || plain && (embedded || !desktop)) return;
              const key = [pos, id, plain, folded, !!expandable, dueDate, title, !!node.firstChild.content.size].join(":");
              const widget = (at: number, key: string, side: number, render: () => HTMLElement) =>
                decos.push(Decoration.widget(at, render, { key, side, stopEvent: () => true, ignoreSelection: true }));
              if (expandable) {
                widget(pos + 1, "disclose:" + key, -1, () => {
                  const button = control((folded ? "Развернуть " : "Свернуть ") + title, "chevron-right", () => {
                    const { state, view } = editor;
                    const current = state.doc.nodeAt(pos);
                    if (current?.type.name !== "taskItem" || current.attrs.taskId !== id) return;
                    const tr = state.tr.setMeta("addToHistory", false);
                    const taskId = id || mediaBlockId();
                    if (!id) tr.setNodeMarkup(pos, undefined, { ...current.attrs, taskId });
                    if (folded) collapsed.delete(taskId);
                    else {
                      collapsed.add(taskId);
                      const end = pos + current.firstChild!.nodeSize;
                      if (state.selection.from > end && state.selection.from < pos + current.nodeSize)
                        tr.setSelection(TextSelection.create(tr.doc, end));
                    }
                    view.dispatch(tr);
                  });
                  button.className = "task-disclosure";
                  button.setAttribute("aria-expanded", String(!folded));
                  return button;
                });
              }
              if (!plain && info && !folded && (info.preview || info.subtasks.length || info.activity)) {
                widget(pos + 1 + node.firstChild.nodeSize, "summary:" + pos + ":" + id + JSON.stringify(info), -1,
                  () => relatedWork(id, info, send));
              }
              // Do not make a widget the only element of an empty paragraph.
              // WebKit needs a trailing BR there for the insertion caret.
              if (!node.firstChild.content.size || embedded) return;
              widget(pos + node.firstChild.nodeSize, "open:" + key, 1, () => {
                const button = plain
                  ? control("Сделать задачей", "circle-check", () => toggleTask(editor, pos))
                  : control("Открыть задачу " + title, "arrow-up-right", () => openInline(editor, pos, send));
                button.className = plain ? "task-promote" : "task-link";
                if (plain) button.title += " · " + taskShortcut();
                else if (dueDate) {
                  button.dataset.due = dueDate;
                  button.append(dueDate.slice(8) + "." + dueDate.slice(5, 7));
                }
                return button;
              });
            });
            return DecorationSet.create(doc, decos);
          },
        },
        view(view) {
          const refresh = () => {
            const next = window.__DOOMPILE_MEDIA_STATE__?.noteContext?.inline;
            const wide = document.documentElement.dataset.desktop === "true";
            if (desktop === wide && JSON.stringify(next) === JSON.stringify(details)) return;
            desktop = wide;
            details = next;
            view.dispatch(view.state.tr.setMeta("addToHistory", false));
          };
          window.addEventListener("doompile-media-state", refresh);
          return { destroy: () => window.removeEventListener("doompile-media-state", refresh) };
        },
        // A newly indented row, a selection via arrows, undo or a source
        // reveal must never leave the insertion point in a hidden list.
        appendTransaction(transactions, _, state) {
          if (!collapsed.size || !transactions.some(tr => tr.selectionSet || tr.docChanged)) return;
          let changed = false;
          const { $from } = state.selection;
          for (let d = 1; d < $from.depth; d++) {
            const item = $from.node(d);
            if (item.type.name === "taskItem" && $from.index(d) > 0 && collapsed.delete(item.attrs.taskId))
              changed = true;
          }
          if (changed) return state.tr.setMeta("addToHistory", false);
        },
      })];
    },
  }).configure({ nested: true, a11y: { checkboxLabel: node => "Выполнено: " + (node.firstChild?.textContent || "пункт") } });
}

export function taskShortcut() {
  return /Mac|iP(hone|ad)/.test(navigator.platform) ? "⌘Enter" : "Ctrl+Enter";
}
