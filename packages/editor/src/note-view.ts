import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { editorIcon } from "./icons";
import type { NoteAction, NoteContext, PropertyRow, RelatedRow } from "./note-context";
import "./bridge";

type Send = (action: NoteAction) => void;
function element(tag: "div" | "span" | "section", className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}
function icon(name: Parameters<typeof editorIcon>[0]) {
  const node = element("span", "detail-icon");
  node.innerHTML = editorIcon(name);
  return node;
}
function button(className: string, label: string, click: () => void) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.setAttribute("aria-label", label);
  node.title = label;
  node.addEventListener("click", click);
  return node;
}
function check(label: string, checked: boolean, click: () => void) {
  const node = button("detail-check", label, click);
  node.setAttribute("role", "checkbox");
  node.setAttribute("aria-checked", String(checked));
  const box = element("span", "detail-box");
  if (checked) box.append(icon("check"));
  node.append(box);
  return node;
}

const fieldIcons = { text: "type", number: "list-ordered", checkbox: "square", date: "calendar", note: "link2" } as const;

function propertyList(fields: PropertyRow[], send: Send, readOnly: boolean) {
  const list = element("div", "note-properties");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "Свойства заметки");
  for (const field of fields) {
    const row = element("div", "property-row");
    const { id, name, kind, target, text } = field;
    const edit = () => send({ action: "edit-property", id });
    const label = readOnly ? element("span", "property-name") : button("property-name", "Изменить свойство " + name, edit);
    label.append(icon(fieldIcons[kind]), element("span", "property-copy", name));
    row.append(label);
    if (kind === "checkbox" && !readOnly) {
      row.append(check(name, !!field.checked, () => send({ action: "check-property", id, checked: !field.checked })));
    } else {
      const value = field.unavailable ? "Заметка недоступна" : text || "Не задано";
      const content = element("span", "property-copy", value);
      const control = readOnly ? element("span", "property-value") : target
        ? button("property-value reference", "Открыть " + value, () => send({ action: "open", id: target }))
        : button("property-value", name + " · " + value, edit);
      if (!text) control.classList.add("unset");
      if (target) control.append(icon("file-text"));
      control.append(content);
      row.append(control);
      if (target && !readOnly) {
        const change = button("detail-action", "Изменить связь " + name, edit);
        change.append(icon("square-pen"));
        row.append(change);
      }
    }
    list.append(row);
  }
  if (!readOnly) {
    const add = button("property-add", "Добавить свойство", () => send({ action: "add-property" }));
    add.append(icon("plus"), "Свойство");
    list.append(add);
  }
  return list;
}

function relatedRow(item: RelatedRow, send: Send) {
  const { task, title, id, reason } = item;
  const row = element("div", "related-row");
  if (task) {
    row.dataset.status = task.status;
    row.append(check(title, task.status === "done", () => send({ action: "check-task", id, checked: task.status !== "done" })));
  }
  const link = button("related-link", "Открыть " + title, () => send({ action: "open", id }));
  if (!task) link.append(icon("file-text"));
  const text = element("span", "related-copy");
  text.append(element("span", "related-title", title));
  if (reason) text.append(element("span", "related-reason", reason));
  link.append(text);
  if (task?.deadline) link.append(element("span", "related-date" + (task.overdue ? " overdue" : ""), task.deadline));
  row.append(link);
  return row;
}

function relatedGroups(context: NoteContext, send: Send, expanded: Set<string>) {
  const footer = element("div", "note-related");
  function group(id: string, label: string, rows: RelatedRow[], add?: "add-task" | "add-child") {
    if (!rows.length) return;
    const section = element("section", "related-group");
    section.setAttribute("aria-label", label);
    const head = element("div", "related-head");
    const count = rows[0].task ? rows.filter(item => item.task?.status === "done").length + " из " + rows.length : String(rows.length);
    head.append(element("span", "related-heading", label), element("span", "related-count", count));
    if (add) {
      const create = button("detail-action", add === "add-task" ? "Добавить задачу" : "Добавить заметку",
        () => send({ action: add }));
      create.append(icon("plus"));
      head.append(create);
    }
    section.append(head);
    const body = element("div", "related-body");
    section.append(body);
    const limit = 5;
    const more = button("related-more", "", () => {
      if (expanded.has(id)) expanded.delete(id);
      else expanded.add(id);
      draw();
    });
    function draw() {
      const all = expanded.has(id);
      body.replaceChildren(...rows.slice(0, all ? rows.length : limit).map(item => relatedRow(item, send)));
      const title = all ? "Свернуть" : "Ещё " + (rows.length - limit);
      more.title = title;
      more.setAttribute("aria-label", title);
      more.setAttribute("aria-expanded", String(all));
      more.textContent = title;
    }
    draw();
    if (rows.length > limit) section.append(more);
    footer.append(section);
  }
  group("tasks", "Задачи", context.children.filter(item => item.task), "add-task");
  group("notes", "Заметки", context.children.filter(item => !item.task), "add-child");
  if (context.backlinks.length) {
    const title = element("div", "backlink-title");
    title.append(icon("link2"), "Обратные ссылки", element("span", "related-count", String(context.backlinks.length)));
    footer.append(title);
    group("linked-tasks", "Задачи", context.backlinks.filter(item => item.task));
    group("linked-notes", "Заметки", context.backlinks.filter(item => !item.task));
  }
  return footer;
}

/** One scroll surface. Decorations occupy no document positions and never
 * enter copy, search, undo, or the user's note body. */
export function noteView(send: Send) {
  let context = window.__DOOMPILE_OPTIONS__?.initialContext;
  let fieldsKey = JSON.stringify(context?.fields);
  const readOnly = !!window.__DOOMPILE_READONLY__;
  return Extension.create({
    name: "noteContext",
    addProseMirrorPlugins() {
      return [new Plugin({
        props: {
          decorations({ doc }) {
            const fields = context?.fields;
            if (!fields?.length) return DecorationSet.empty;
            const first = doc.firstChild;
            const pos = first?.type.name === "heading" && first.attrs.level === 1 ? first.nodeSize : 0;
            const widget = Decoration.widget(pos, () => propertyList(fields, send, readOnly), {
              key: fieldsKey, side: -1, stopEvent: () => true, ignoreSelection: true,
            });
            return DecorationSet.create(doc, [widget]);
          },
        },
        view(view) {
          const stage = view.dom.closest<HTMLElement>(".editor-stage")!;
          let parent: HTMLButtonElement | undefined;
          let footer: HTMLElement | undefined;
          const expanded = new Set<string>();
          function render() {
            parent?.remove();
            footer?.remove();
            parent = undefined;
            footer = undefined;
            if (context?.parent) {
              const { id, title } = context.parent;
              parent = button("note-parent", "Открыть родительскую заметку " + title, () => send({ action: "open", id }));
              parent.append(icon("arrow-up"), element("span", "property-copy", title));
              stage.prepend(parent);
            }
            if (context && (context.children.length || context.backlinks.length)) {
              footer = relatedGroups(context, send, expanded);
              stage.append(footer);
            }
            stage.classList.toggle("with-parent", !!parent);
            stage.classList.toggle("with-related", !!footer);
          }
          render();
          let key = JSON.stringify(context);
          function update() {
            const next = window.__DOOMPILE_MEDIA_STATE__?.noteContext;
            const nextKey = JSON.stringify(next);
            if (nextKey === key) return;
            context = next;
            key = nextKey;
            fieldsKey = JSON.stringify(context?.fields);
            render();
            view.dispatch(view.state.tr.setMeta("addToHistory", false));
          }
          window.addEventListener("doompile-media-state", update);
          return { destroy: () => window.removeEventListener("doompile-media-state", update) };
        },
      })];
    },
  });
}
