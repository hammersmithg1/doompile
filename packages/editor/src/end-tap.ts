import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';

/** WebKit may restore the old caret (often before H1) when a tap lands
 * outside a line box. Resolve only the blank area below the final text block. */
export function installEndTap(editor: Editor, resumeDraft = false) {
  const view = editor.view;
  // A mobile browser can defer the keyboard until the next tap inside
  // the editor. Keep the draft's selection for that first tap below the
  // document. Once focused, normal end taps go to the last empty line.
  if (resumeDraft) view.dom.addEventListener('focus', () => { resumeDraft = false; }, { once: true });
  const stage = view.dom.closest<HTMLElement>('.editor-stage')!;
  const blank = (x: number, y: number) => {
    if (!view.editable || view.composing || !view.state.doc.lastChild?.isTextblock) return false;
    const hit = document.elementFromPoint(x, y);
    if (hit !== stage && hit !== view.dom && hit !== view.dom.parentElement) return false;
    const last = view.dom.lastElementChild;
    return last && y > last.getBoundingClientRect().bottom;
  };
  function place(event: Event) {
    event.preventDefault();
    const { state } = view;
    const { doc } = state;
    // StarterKit adds a trailing paragraph even to the empty title template.
    const emptyTitle = doc.firstChild?.type.name === 'heading' && !doc.firstChild.content.size &&
      (doc.childCount === 1 || (doc.childCount === 2 && doc.lastChild?.type.name === 'paragraph' && !doc.lastChild.content.size));
    const selection = resumeDraft ? state.selection : emptyTitle ? TextSelection.atStart(doc) : TextSelection.atEnd(doc);
    view.dispatch(state.tr.setSelection(selection).setMeta('pointer', true).scrollIntoView());
    // Focus synchronously inside the trusted gesture so iOS raises the keyboard.
    view.focus();
  }
  stage.addEventListener('mousedown', event => {
    if (event.button || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    if (blank(event.clientX, event.clientY)) place(event);
  }, { capture: true });
  let tap: { x: number; y: number; time: number } | undefined;
  stage.addEventListener('touchstart', event => {
    tap = undefined;
    if (event.touches.length !== 1) return;
    const { clientX: x, clientY: y } = event.touches[0];
    if (blank(x, y)) tap = { x, y, time: event.timeStamp };
  }, { passive: true });
  stage.addEventListener('touchmove', event => {
    if (!tap) return;
    const point = event.touches[0];
    if (!point || Math.hypot(point.clientX - tap.x, point.clientY - tap.y) > 10) tap = undefined;
  }, { passive: true });
  stage.addEventListener('touchcancel', () => { tap = undefined; }, { passive: true });
  stage.addEventListener('touchend', event => {
    const start = tap;
    tap = undefined;
    if (!start || !event.cancelable || event.defaultPrevented || event.touches.length ||
        event.changedTouches.length !== 1 || event.timeStamp - start.time > 400) return;
    const { clientX: x, clientY: y } = event.changedTouches[0];
    if (Math.hypot(x - start.x, y - start.y) <= 10 && blank(x, y)) place(event);
  }, { passive: false });
}
