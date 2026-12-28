import type { Editor } from '@tiptap/core';
import './bridge';

/** Scroll the editor's viewport without touching its content, undo history,
 * text selection or the on-screen keyboard. Media updates can arrive before
 * the native view has an active viewport, and often arrive more than once. */
export function installSourceNavigation(editor: Editor, active: () => boolean, onReveal: () => void) {
  const scroller = document.querySelector<HTMLElement>('.editor-scroll')!;
  let last: string | undefined;
  let frame = 0;
  let highlight: Animation | undefined;
  const opening = window.__DOOMPILE_OPTIONS__?.initialReveal;
  function show(initial?: typeof opening) {
    frame = 0;
    const target = initial ?? window.__DOOMPILE_MEDIA_STATE__?.reveal;
    if (!target || (!initial && !active()) || target.key === last || !scroller.clientHeight) return;
    if (!Array.isArray(target.path) || !target.path.length || target.path.length > 40) return;
    let node = editor.state.doc;
    let pos = -1;
    let card: HTMLElement | null = null;
    for (const index of target.path) {
      if (!Number.isInteger(index) || index < 0 || index >= node.childCount) return;
      if (!card && node.type.name === 'taskList' && node.attrs.board) {
        const board = editor.view.nodeDOM(pos);
        if (board instanceof HTMLElement) card = board.querySelector<HTMLElement>('[data-item-index="' + index + '"]');
      }
      pos++;
      for (let i = 0; i < index; i++) pos += node.child(i).nodeSize;
      node = node.child(index);
    }
    const block = card ?? editor.view.nodeDOM(pos);
    if (!(block instanceof HTMLElement)) return;
    const element = node.type.name === 'taskItem' ? block.querySelector('p') || block : block;
    if (card) {
      const strip = card.closest<HTMLElement>('.note-lanes');
      if (strip) strip.scrollLeft += card.getBoundingClientRect().left - strip.getBoundingClientRect().left - 9;
    }
    const rect = element.getBoundingClientRect();
    if (!rect.height) return;
    last = target.key;
    onReveal();
    // Leave context above the match and room for the bottom toolbar.
    const top = rect.top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += top - scroller.clientHeight * 0.32;
    highlight?.cancel();
    const color = getComputedStyle(document.documentElement).getPropertyValue('--selection').trim();
    if (color && element.animate) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      highlight = element.animate([
        { backgroundColor: color },
        { backgroundColor: color, offset: reduced ? 1 : 0.65 },
        { backgroundColor: 'transparent' },
      ], { duration: 2300, easing: 'ease-out' });
    }
  }
  const schedule = () => {
    const target = window.__DOOMPILE_MEDIA_STATE__?.reveal;
    if (!frame && target && target.key !== last) frame = requestAnimationFrame(() => show());
  };
  window.addEventListener('doompile-media-state', schedule);
  window.addEventListener('doompile-active', schedule);
  window.addEventListener('message', event => {
    if (event.source === window.parent && event.data?.type === 'editor-activity') schedule();
  });
  new ResizeObserver(schedule).observe(scroller);
  // WKWebView can paint a replacement document before the tab activation
  // reaches it. Position only the host's initial target now, without focus.
  if (opening) show(opening);
  else schedule();
}
