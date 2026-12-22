import type { Editor } from "@tiptap/core";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
import { mentionId, mentionQuery, mentionTitle, type MentionResult, type NoteAction } from "./note-context";
import { mediaBlockId } from "./media";
import "./bridge";

type Trigger = { from: number; to: number; query: string };

/** Look immediately behind the caret. Never intercept an email address,
 * an existing link, a code span or a non-collapsed text selection. */
export function mentionAt(state: EditorState): Trigger | undefined {
  const { selection, storedMarks } = state;
  const { $from, empty } = selection;
  if (!empty || !$from.parent.inlineContent || $from.parent.type.spec.code) return;
  const marks = [...(storedMarks ?? []), ...$from.marks()];
  if (marks.some(mark => ["code", "link"].includes(mark.type.name))) return;
  const end = $from.parentOffset;
  const text = $from.parent.textBetween(Math.max(0, end - 66), end, undefined, "\uFFFC");
  const marker = text.lastIndexOf("@");
  if (marker < 0 || (marker > 0 && !/\s/.test(text[marker - 1]))) return;
  const query = text.slice(marker + 1);
  if (!mentionQuery(query)) return;
  const to = $from.pos;
  const from = to - query.length - 1;
  if (["code", "link"].some(name => state.schema.marks[name] && state.doc.rangeHasMark(from, to, state.schema.marks[name]))) return;
  return { from, to, query };
}

/** The picker can outlive an editor update. Replace exactly the requested
 * text, using a single ProseMirror history step and an unlinked trailing space. */
export function mentionChange(state: EditorState, target: Trigger, person: MentionResult["person"], origin?: string) {
  if (!person || !origin || !/^https?:\/\/[^/?#@\s]+$/.test(origin)) return;
  const href = origin + "/notes/" + person.id;
  const title = person.title.trim().replace(/\s+/g, " ").slice(0, 500);
  if (!title || !mentionId(href, origin)) return;
  const current = mentionAt(state);
  if (!current || current.from !== target.from || current.to !== target.to || current.query !== target.query) return;
  const { schema } = state;
  const marks = state.selection.$from.marks();
  const link = schema.marks.link.create({ href, title: mentionTitle });
  const label = schema.text("@" + title, link.addToSet(marks));
  const following = state.selection.$from.nodeAfter;
  const space = !following || (following.isText && !/^[\s,.:;!?]/.test(following.text ?? ""));
  const tr = state.tr.replaceWith(target.from, target.to, space ? [label, schema.text(" ", marks)] : label);
  tr.setSelection(TextSelection.create(tr.doc, target.from + label.nodeSize + Number(space)));
  tr.setStoredMarks(marks);
  return closeHistory(tr).setMeta("preventAutolink", true).scrollIntoView();
}

export function installMentions(editor: Editor, send: (action: NoteAction) => void) {
  const trigger = document.createElement("button");
  trigger.id = "mention-person";
  trigger.className = "floating";
  trigger.textContent = "Упомянуть человека";
  trigger.type = "button";
  trigger.hidden = true;
  document.body.append(trigger);
  const scroller = document.querySelector<HTMLElement>(".editor-scroll")!;
  let candidate: Trigger | undefined;
  let request: (Trigger & { id: string }) | undefined;
  const hide = () => {
    const visible = !!candidate;
    candidate = undefined;
    trigger.hidden = true;
    return visible;
  };
  const position = () => {
    if (!candidate) return;
    const rect = editor.view.coordsAtPos(candidate.to);
    const screen = scroller.getBoundingClientRect();
    if (rect.bottom < screen.top || rect.top > screen.bottom) { trigger.hidden = true; return; }
    trigger.hidden = false;
    const left = Math.max(8, Math.min(rect.left, innerWidth - trigger.offsetWidth - 8));
    const top = rect.bottom + 5 + trigger.offsetHeight < screen.bottom
      ? rect.bottom + 5 : Math.max(screen.top, rect.top - trigger.offsetHeight - 5);
    trigger.style.left = left + "px";
    trigger.style.top = top + "px";
  };
  editor.on("update", ({ transaction }) => {
    hide();
    if (request || !editor.isEditable || !editor.view.hasFocus() || editor.view.composing ||
        !window.__DOOMPILE_MEDIA_STATE__?.mentionOrigin || !transaction.docChanged ||
        transaction.getMeta("paste") || transaction.getMeta("uiEvent") ||
        transaction.getMeta("addToHistory") === false || isHistoryTransaction(transaction)) return;
    candidate = mentionAt(editor.state);
    if (candidate) position();
  });
  editor.on("selectionUpdate", () => {
    if (candidate && (!editor.state.selection.empty || editor.state.selection.from !== candidate.to)) hide();
  });
  // Keep the text selection alive while the user presses the suggestion.
  trigger.addEventListener("mousedown", event => event.preventDefault());
  trigger.addEventListener("click", event => {
    if (!event.isTrusted || !candidate || !editor.isEditable) return;
    request = { ...candidate, id: mediaBlockId() };
    hide();
    editor.commands.blur();
    send({ action: "mention", id: request.id, query: request.query });
  });
  window.addEventListener("blur", hide);
  window.addEventListener("resize", position);
  scroller.addEventListener("scroll", position, { passive: true });
  document.addEventListener("pointerdown", event => { if (!trigger.contains(event.target as Node)) hide(); });
  window.addEventListener("doompile-media-state", () => {
    const media = window.__DOOMPILE_MEDIA_STATE__;
    const result = media?.mention;
    if (!request || !result || request.id !== result.request) return;
    const target = request;
    request = undefined;
    if (!editor.isEditable) return;
    const tr = mentionChange(editor.state, target, result.person, media?.mentionOrigin);
    if (tr) {
      editor.view.dispatch(tr);
      editor.view.dispatch(closeHistory(editor.state.tr));
    }
    requestAnimationFrame(() => { if (editor.isEditable) editor.view.focus(); });
  });
  return hide;
}
