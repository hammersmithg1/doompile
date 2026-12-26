import type { Editor, NodeViewRendererProps } from "@tiptap/core";
import { TaskList } from "@tiptap/extension-list";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as DocNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, TextSelection, Selection } from "@tiptap/pm/state";
import { editorIcon } from "./icons";
import { mediaBlockId } from "./media";
import type { NoteAction } from "./note-context";
import { openInline } from "./task-items";

type Send = (action: NoteAction) => void;
const columns = { todo: "К выполнению", doing: "В работе", done: "Готово" };
type Column = keyof typeof columns;
const keys = Object.keys(columns) as Column[];
const statusOf = (item: DocNode): Column => item.attrs.checked ? "done" : item.attrs.inProgress ? "doing" : "todo";
const titleOf = (item: DocNode) => item.content.content.filter(node => node.type.name !== "taskList")
  .map(node => node.textContent).join(" ").trim();
const state = (column: Column) => ({ checked: column === "done", inProgress: column === "doing" });

function replaceList(editor: Editor, pos: number, list: DocNode, content: readonly DocNode[], board: boolean) {
  const { view } = editor;
  if (!editor.isEditable || view.state.doc.nodeAt(pos) !== list) return;
  const next = list.type.create({ ...list.attrs, board }, content);
  const tr = view.state.tr.replaceWith(pos, pos + list.nodeSize, next);
  if (!board) tr.setSelection(TextSelection.create(tr.doc, pos + 3));
  else if (view.state.selection.from >= pos && view.state.selection.from <= pos + list.nodeSize) {
    const end = pos + next.nodeSize;
    if (end === tr.doc.content.size) tr.insert(end, tr.doc.type.schema.nodes.paragraph.create());
    tr.setSelection(Selection.near(tr.doc.resolve(end), 1));
  }
  view.dispatch(closeHistory(tr));
  view.dispatch(closeHistory(view.state.tr));
}

export function asBoard(editor: Editor, pos: number) {
  const list = editor.state.doc.nodeAt(pos);
  if (list?.type.name !== "taskList" || list.attrs.dailyTasks) return;
  const rows = list.content.content.map(item => item.type.create({
    ...item.attrs, checkOnly: false, taskId: item.attrs.taskId || mediaBlockId(),
  }, item.content, item.marks));
  replaceList(editor, pos, list, rows, true);
}

function element(tag: "div" | "section" | "span", className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}
function button(label: string, icon: Parameters<typeof editorIcon>[0], run: () => void) {
  const control = document.createElement("button");
  control.type = "button";
  control.title = label;
  control.setAttribute("aria-label", label);
  control.innerHTML = editorIcon(icon);
  control.onclick = run;
  return control;
}

function viewSwitch(board: boolean, switchView: () => void, promote = false) {
  const bar = element("div", "task-view");
  bar.contentEditable = "false";
  for (const [mode, label, icon] of [[false, "Список", "list"], [true, "Доска", "kanban"]] as const) {
    const name = mode && promote ? "Все пункты на доску" : label;
    const toggle = button(name, icon, switchView);
    toggle.setAttribute("aria-pressed", String(mode === board));
    toggle.disabled = mode === board;
    toggle.append(name);
    if (mode && promote) toggle.title = "Превратить все пункты списка в задачи и открыть доску";
    bar.append(toggle);
  }
  return bar;
}

// Keep the full taskItem subtrees. The board is a view of one taskList,
// including its original IDs, marks, child lists and ordinary undo stack.
function boardView({ node, getPos, editor }: NodeViewRendererProps, send: Send) {
  let list = node;
  const root = element("section", "note-board");
  root.contentEditable = "false";
  root.setAttribute("aria-label", "Доска задач");
  const lanes = element("div", "note-lanes");
  const scroller = document.querySelector<HTMLElement>(".editor-scroll")!;
  const leave = () => {
    const pos = getPos();
    if (pos === undefined) return;
    const pending = root.querySelector<HTMLInputElement>(".note-card-entry");
    if (pending?.value.trim()) {
      pending.focus();
      return;
    }
    replaceList(editor, pos, list, list.content.content, false);
    editor.view.focus();
  };
  root.append(viewSwitch(true, leave), lanes);

  function move(item: DocNode, status: Column, before?: DocNode) {
    const pos = getPos();
    if (pos === undefined || !list.content.content.includes(item) || item === before) return;
    const rows = list.content.content.filter(row => row !== item);
    const index = before ? rows.indexOf(before) : rows.length;
    if (index < 0) return;
    rows.splice(index, 0, item.type.create({ ...item.attrs, ...state(status) }, item.content, item.marks));
    if (rows.every((row, i) => row.eq(list.child(i)))) return;
    replaceList(editor, pos, list, rows, true);
  }
  function compose(status: Column, lane: HTMLElement) {
    const existing = lanes.querySelector<HTMLInputElement>("input.note-card-entry");
    if (existing && existing.value) return existing.focus();
    existing?.parentElement?.remove();
    const form = element("div", "card-compose");
    form.dataset.column = status;
    const entry = document.createElement("input");
    entry.type = "text";
    entry.placeholder = "Название задачи";
    entry.setAttribute("aria-label", "Новая задача · " + columns[status]);
    entry.className = "note-card-entry";
    entry.maxLength = 500;
    const finish = () => {
      entry.blur();
      form.remove();
      // WebKit can hand input back to the contenteditable underneath the
      // removed field. Use the same deferred blur as the keyboard action.
      if (document.documentElement.dataset.desktop !== "true") editor.commands.blur();
    };
    entry.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); finish(); return; }
      if (event.key !== "Enter") return;
      event.preventDefault();
      submit();
    };
    const submit = () => {
      const title = entry.value.trim();
      const pos = getPos();
      if (!title || pos === undefined) return;
      const { schema } = editor;
      const item = schema.nodes.taskItem.create({
        taskId: mediaBlockId(), checkOnly: false, ...state(status),
      }, schema.nodes.paragraph.create(null, schema.text(title)));
      const rows = [...list.content.content];
      if (rows.length === 1 && !rows[0].firstChild?.content.size && rows[0].childCount === 1) rows.length = 0;
      finish();
      const first = rows.findIndex(row => statusOf(row) === status);
      rows.splice(first < 0 ? rows.length : first, 0, item);
      replaceList(editor, pos, list, rows, true);
    };
    const ok = button("Сохранить задачу", "check", submit);
    const cancel = button("Отменить ввод", "x", finish);
    form.append(entry, ok, cancel);
    form.addEventListener("focusout", event => {
      if (!entry.value.trim() && !form.contains((event as FocusEvent).relatedTarget as Node | null)) form.remove();
    });
    form.onpointerdown = event => { if (event.target !== entry && event.pointerType === "mouse") event.preventDefault(); };
    lane.querySelector(".lane-heading")!.after(form);
    lane.scrollTop = 0;
    entry.focus();
  }

  type Target = { lane: HTMLElement; status: Column; before?: DocNode };
  let drag: { pointer: number; x: number; y: number; ox: number; oy: number; item: DocNode;
    source: HTMLElement; ghost?: HTMLElement; target?: Target; frame?: number } | undefined;
  let suppressClick = false;
  const byCard = new WeakMap<Element, DocNode>();
  const gap = element("div", "card-gap");
  function finish(commit = false) {
    const session = drag;
    if (!session) return;
    drag = undefined;
    if (session.frame) cancelAnimationFrame(session.frame);
    session.ghost?.remove();
    session.source.classList.remove("lifted");
    gap.remove();
    lanes.removeAttribute("data-drag");
    if (session.ghost) {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 250);
    }
    const target = session.target;
    if (commit && target) move(session.item, target.status, target.before);
  }
  function locate() {
    if (!drag?.ghost) return;
    const { x, y, source, ghost } = drag;
    ghost.style.transform = "translate3d(" + (x - drag.ox) + "px," + (y - drag.oy) + "px,0) rotate(1.7deg)";
    const box = lanes.getBoundingClientRect();
    const limits = scroller.getBoundingClientRect();
    const top = Math.max(box.top, limits.top), bottom = Math.min(box.bottom, limits.bottom);
    const inside = x >= box.left - 10 && x <= box.right + 10 && y >= top - 8 && y <= bottom + 12;
    let hit = false;
    if (inside) for (const lane of lanes.querySelectorAll<HTMLElement>(".note-lane")) {
      const rect = lane.getBoundingClientRect();
      if (x < rect.left - 6 || x > rect.right + 6) continue;
      const status = lane.dataset.status as Column;
      const before = [...lane.querySelectorAll(".note-card")].find(card => {
        if (card === source) return false;
        const bounds = card.getBoundingClientRect();
        return y < bounds.top + bounds.height / 2;
      });
      const row = before && byCard.get(before);
      const old = drag.target;
      drag.target = { lane, status, before: row };
      if (old?.lane !== lane || old.before !== row) lane.insertBefore(gap, before ?? null);
      hit = true;
      break;
    }
    if (!hit) { gap.remove(); drag.target = undefined; }
    const speed = (p: number, min: number, max: number) =>
      p < min + 38 ? -10 : p > max - 38 ? 10 : 0;
    const lane = drag.target?.lane;
    const dx = speed(x, box.left, box.right), dy = speed(y, top + 28, bottom);
    if (inside && (dx || dy) && !drag.frame) drag.frame = requestAnimationFrame(() => {
      if (!drag) return;
      drag.frame = undefined;
      const left = lanes.scrollLeft, scroll = scroller.scrollTop;
      const previous = lane?.scrollTop;
      lanes.scrollLeft += dx;
      if (lane) lane.scrollTop += dy;
      if (previous === lane?.scrollTop) scroller.scrollTop += dy;
      if (left !== lanes.scrollLeft || scroll !== scroller.scrollTop || previous !== lane?.scrollTop) locate();
    });
  }
  function start(event: PointerEvent, item: DocNode, card: HTMLElement) {
    if (event.button || !event.isPrimary || (event.target as Element).closest("select,input,.note-card-log")) return;
    // Touch scrolling stays native everywhere except the dedicated grip.
    if (event.pointerType === "touch" && !(event.target as Element).closest(".note-card-grip")) return;
    finish();
    const box = card.getBoundingClientRect();
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY,
      ox: event.clientX - box.left, oy: event.clientY - box.top, item, source: card };
    suppressClick = false;
  }
  const track = (event: PointerEvent) => {
    if (!drag || drag.pointer !== event.pointerId) return;
    if (!drag.ghost) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
      if (!event.buttons) return finish();
      try { lanes.setPointerCapture(event.pointerId); } catch { return finish(); }
      const { source } = drag;
      const box = source.getBoundingClientRect();
      drag.ghost = source.cloneNode(true) as HTMLElement;
      drag.ghost.classList.add("board-lift");
      drag.ghost.inert = true;
      drag.ghost.setAttribute("aria-hidden", "true");
      drag.ghost.style.width = box.width + "px";
      document.body.append(drag.ghost);
      gap.style.height = box.height + "px";
      source.classList.add("lifted");
      lanes.dataset.drag = "true";
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    locate();
  };
  const up = (event: PointerEvent) => { if (drag?.pointer === event.pointerId) finish(true); };
  window.addEventListener("pointermove", track, true);
  window.addEventListener("pointerup", up, true);
  const cancel = () => finish();
  window.addEventListener("pointercancel", cancel);
  lanes.onlostpointercapture = cancel;
  window.addEventListener("blur", cancel);
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape") cancel(); };
  window.addEventListener("keydown", escape);

  // Update only the counters when an activity arrives. The focused input,
  // column scroll offsets and a card under the pointer must stay in place.
  let initial = window.__DOOMPILE_OPTIONS__?.initialContext?.inline;
  function showActivity() {
    const inline = window.__DOOMPILE_MEDIA_STATE__?.noteContext?.inline ?? initial;
    for (const log of lanes.querySelectorAll<HTMLButtonElement>(".note-card-log")) {
      const row = byCard.get(log.closest(".note-card")!);
      const count = inline?.[row?.attrs.taskId]?.activity ?? 0;
      log.hidden = !count;
      if (count) log.lastChild!.textContent = String(count);
    }
  }
  function activityChanged() {
    initial = undefined;
    showActivity();
  }
  window.addEventListener("doompile-media-state", activityChanged);

  function render() {
    const contents = new Map<Column, HTMLElement>();
    const scroll = Array.from(lanes.children, lane => lane.scrollTop);
    for (const status of keys) {
      const lane = element("section", "note-lane");
      lane.dataset.status = status;
      lane.setAttribute("aria-label", columns[status]);
      const head = element("div", "lane-heading", columns[status]);
      const count = list.content.content.filter(item => statusOf(item) === status && titleOf(item)).length;
      head.append(element("span", "lane-count", String(count)),
        button("Добавить задачу · " + columns[status], "plus", () => compose(status, lane)));
      lane.append(head);
      contents.set(status, lane);
    }
    list.forEach((item, offset, index) => {
      const text = titleOf(item);
      if (!text && item.childCount === 1 && !item.firstChild?.content.size) return;
      const title = text || "Без названия";
      const column = statusOf(item);
      const card = element("div", "note-card");
      byCard.set(card, item);
      card.dataset.itemIndex = String(index);
      const open = document.createElement("button");
      open.type = "button";
      open.className = "note-card-title";
      open.textContent = title;
      open.setAttribute("aria-label", "Открыть задачу " + title);
      open.onclick = () => {
        const pos = getPos();
        if (suppressClick || pos === undefined) return;
        openInline(editor, pos + 1 + offset, send);
      };
      const footer = element("div", "note-card-footer");
      const choose = document.createElement("select");
      choose.setAttribute("aria-label", "Статус · " + title);
      for (const group of keys) choose.add(new Option(columns[group], group, false, group === column));
      choose.onchange = () => move(item, choose.value as Column);
      const state = element("span", "note-card-state", columns[column]);
      state.append(choose);
      footer.append(state);
      const due = item.attrs.dueDate;
      if (due) footer.append(element("span", "note-card-date", due.slice(8) + "." + due.slice(5, 7)));
      const count = item.content.content.filter(child => child.type.name === "taskList")
        .flatMap(child => child.content.content);
      if (count.length) footer.append(element("span", "note-card-count", count.filter(row => row.attrs.checked).length + "/" + count.length));
      if (item.attrs.taskId) {
        const log = button("Активность · " + title, "history", () => send({ action: "open-activity", id: item.attrs.taskId }));
        log.className = "note-card-log";
        log.append(element("span", "log-count"));
        footer.append(log);
      }
      const grip = element("span", "note-card-grip");
      grip.innerHTML = editorIcon("grip-vertical");
      footer.append(grip);
      card.append(open, footer);
      card.onpointerdown = event => start(event, item, card);
      contents.get(column)!.append(card);
    });
    const pending = lanes.querySelector<HTMLElement>(".card-compose");
    if (pending) contents.get(pending.dataset.column as Column)?.querySelector(".lane-heading")?.after(pending);
    const left = lanes.scrollLeft;
    lanes.replaceChildren(...contents.values());
    showActivity();
    lanes.scrollLeft = left;
    for (const [i, lane] of Array.from(lanes.children).entries()) lane.scrollTop = scroll[i] ?? 0;
  }
  render();
  return {
    dom: root, stopEvent: () => true, ignoreMutation: () => true,
    update(next: DocNode) {
      if (next.type !== list.type || !next.attrs.board) return false;
      if (!list.eq(next)) {
        cancel();
        list = next;
        render();
      }
      return true;
    },
    destroy() {
      cancel();
      window.removeEventListener("doompile-media-state", activityChanged);
      window.removeEventListener("pointermove", track, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape);
    },
  };
}

export function taskLists(send: Send) {
  return TaskList.extend({
    addProseMirrorPlugins() {
      if (window.__DOOMPILE_READONLY__ || window.__DOOMPILE_OPTIONS__?.embedded) return this.parent?.() ?? [];
      return [...(this.parent?.() ?? []), new Plugin({
        // A board is one visible block, even though its model contains editable
        // paragraphs. Never put the caret in those hidden paragraphs on a join,
        // arrow key or external selection restoration.
        appendTransaction(_transactions, previous, state) {
          const { $head, empty } = state.selection;
          if (!empty) return null;
          for (let d = 1; d <= $head.depth; d++) {
            if (!$head.node(d).attrs.board) continue;
            const start = $head.before(d), end = $head.after(d);
            const direction = previous.selection.head > start ? -1 : 1;
            const outside = Selection.findFrom(state.doc.resolve(direction > 0 ? end : start), direction, true);
            return state.tr.setSelection(outside ?? NodeSelection.create(state.doc, start));
          }
          return null;
        },
        props: {
          handleKeyDown(view, event) {
            const { selection, tr, schema } = view.state;
            if (!(selection instanceof NodeSelection) || !selection.node.attrs.board ||
                event.key !== "Enter" || event.isComposing || !view.editable) return false;
            tr.insert(selection.to, schema.nodes.paragraph.create());
            tr.setSelection(TextSelection.create(tr.doc, selection.to + 1));
            view.dispatch(tr.scrollIntoView());
            return true;
          },
        },
      })];
    },
    addNodeView() {
      return props => {
        const { node, editor, getPos } = props;
        const plain = window.__DOOMPILE_READONLY__ || window.__DOOMPILE_OPTIONS__?.embedded;
        if (!plain && node.attrs.board) return boardView(props, send);
        const ul = document.createElement("ul");
        ul.dataset.type = "taskList";
        for (const [key, value] of Object.entries(props.HTMLAttributes)) ul.setAttribute(key, value);
        if (plain || node.attrs.board !== false) return { dom: ul, contentDOM: ul };
        const frame = element("section", "board-list");
        const mixed = node.content.content.some(item => item.attrs.checkOnly);
        const switcher = viewSwitch(false, () => {
          const pos = getPos();
          if (pos !== undefined) asBoard(editor, pos);
        }, mixed);
        frame.append(switcher, ul);
        return {
          dom: frame, contentDOM: ul,
          stopEvent: event => switcher.contains(event.target as Node),
          update: next => node.sameMarkup(next) && mixed === next.content.content.some(item => item.attrs.checkOnly),
        };
      };
    },
  });
}
