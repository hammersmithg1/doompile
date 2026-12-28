import type { Editor } from '@tiptap/core';
import { NodeSelection, TextSelection, type Selection } from '@tiptap/pm/state';
import type { Node as DocumentNode } from '@tiptap/pm/model';
import { indentBlocks, selectBlock, previewBlock, moveBlock, movableBlock, selectedListItem, inboxHint } from './blocks';
import { createMeetingBlock, duplicateBlock } from './media';
import { currentItem, taskShortcut, toggleTask } from './task-items';
import { asBoard } from './task-board';
import { liftBlock } from './block-lift';
import { editorIcon } from './icons';

type Range = { from: number; to: number };
type Slash = Range & { query: string };
type BlockCommand = { id: string; label: string; detail: string; icon: string; aliases: string };
const commands: BlockCommand[] = [
  { id: 'paragraph', label: 'Текст', detail: 'Обычная строка', icon: 'T', aliases: 'text paragraph абзац текст' },
  { id: 'h1', label: 'Заголовок 1', detail: 'Крупный заголовок', icon: 'H₁', aliases: 'heading title h1 заголовок' },
  { id: 'h2', label: 'Заголовок 2', detail: 'Средний заголовок', icon: 'H₂', aliases: 'heading h2 заголовок' },
  { id: 'h3', label: 'Заголовок 3', detail: 'Небольшой заголовок', icon: 'H₃', aliases: 'heading h3 заголовок' },
  { id: 'bulletList', label: 'Маркированный список', detail: 'Пункты с маркерами', icon: '•', aliases: 'bullet list ul список маркеры' },
  { id: 'orderedList', label: 'Нумерованный список', detail: 'Пункты по порядку', icon: '1.', aliases: 'number ordered list ol список номера' },
  { id: 'taskList', label: 'Чек-лист', detail: 'Пункты с галочками', icon: '☑', aliases: 'todo to-do task check checklist checkbox box туду ту-ду тодо чеклист чекбокс задачи чек лист галочки' },
  { id: 'meeting', label: 'Встреча', detail: 'Голосовая запись с заметками', icon: 'calendar', aliases: 'meeting record audio voice встреча совещание запись голосовое диктофон' },
  { id: 'blockquote', label: 'Цитата', detail: 'Выделить важную мысль', icon: '❝', aliases: 'quote blockquote цитата' },
  { id: 'codeBlock', label: 'Блок кода', detail: 'Моноширинный текст', icon: '</>', aliases: 'code pre код' },
  { id: 'board', label: 'Доска задач', detail: 'Канбан внутри заметки', icon: 'kanban', aliases: 'board kanban trello канбан канбан-доска доска' },
  { id: 'horizontalRule', label: 'Разделитель', detail: 'Горизонтальная линия', icon: '—', aliases: 'divider rule hr разделитель линия' },
];
// Accept the physical keys of both the Russian and English layouts.
const english = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
const russian = "йцукенгшщзхъфывапролджэячсмитьбюё";
function matchesCommand(command: BlockCommand, query: string) {
  const aliases = (command.label + " " + command.aliases).toLowerCase();
  if (aliases.includes(query)) return true;
  const swap = (from: string, to: string) => [...query].map(c => to[from.indexOf(c)] ?? c).join("");
  return aliases.includes(swap(english, russian)) || aliases.includes(swap(russian, english));
}

const blockActions: BlockCommand[] = [
  { id: 'moveUp', label: 'Переместить выше', detail: 'Вместе с вложенными пунктами', icon: '↑', aliases: '' },
  { id: 'moveDown', label: 'Переместить ниже', detail: 'Вместе с вложенными пунктами', icon: '↓', aliases: '' },
  { id: 'indent', label: 'Увеличить отступ', detail: 'Tab · свайп якоря вправо', icon: '→', aliases: '' },
  { id: 'outdent', label: 'Уменьшить отступ', detail: 'Shift+Tab · свайп влево', icon: '←', aliases: '' },
  { id: 'duplicate', label: 'Дублировать блок', detail: 'Копия под этой строкой', icon: '⧉', aliases: '' },
  { id: 'delete', label: 'Удалить блок', detail: 'Можно отменить через ⌘Z / Ctrl+Z', icon: '×', aliases: '' },
];

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export class EditorControls {
  private tools = element<HTMLDivElement>('selection-tools');
  private menu = element<HTMLDivElement>('block-menu');
  private options = element<HTMLDivElement>('block-options');
  private add = document.createElement('button');
  private handles = element<HTMLDivElement>('block-handles');
  private scroll = document.querySelector<HTMLElement>('.editor-scroll')!;
  private stage = document.querySelector<HTMLElement>('.editor-stage')!;
  private linkForm = element<HTMLDivElement>('link-form');
  private linkInput = element<HTMLInputElement>('link-url');
  private feedback = element<HTMLDivElement>('indent-feedback');
  private toolbar = element<HTMLDivElement>('editor-toolbar');
  private toolbarActions = this.toolbar.querySelector<HTMLElement>('.toolbar-actions')!;
  private drop = document.createElement('div');
  private autoScroll = 0;
  private tap?: { pointer: number; x: number; y: number; scroll: number; toolbar: boolean; id: string; doc: DocumentNode;
    from: number; to: number; slash: Slash | null; button: HTMLButtonElement };
  private scheduled = false;
  private movingUntil = 0;
  private mode: 'slash' | 'block' | 'insert' | null = null;
  private formatOpen = false;
  private slash: Slash | null = null;
  private dismissed = '';
  private selected = 0;
  private filtered: BlockCommand[] = [];
  private signature = '';
  private blockPos = 0;
  private selectedRange: Range | null = null;
  private dismissedSelection?: Selection;
  private gesture: { pointerId: number; x: number; y: number; dx: number; dy: number; pos: number; handle: HTMLButtonElement;
    doc: DocumentNode; initialScroll: number; tapOnly: boolean; axis?: 'horizontal' | 'vertical'; destination?: number; lift?: ReturnType<typeof liftBlock> } | null = null;

  private handlesByBlock = new WeakMap<HTMLElement, HTMLButtonElement>();
  private hoveredHandle?: HTMLButtonElement;

  constructor(private editor: Editor) {
    window.addEventListener('blur', () => this.cancelGesture());
    this.drop.className = 'block-drop';
    this.drop.hidden = true;
    this.add.className = 'block-add';
    this.add.type = 'button';
    this.add.hidden = true;
    this.add.title = 'Добавить блок';
    this.add.setAttribute('aria-label', this.add.title);
    this.add.innerHTML = editorIcon('plus');
    this.add.onmousedown = e => e.preventDefault();
    this.add.onclick = () => {
      if (!editor.isEditable || this.add.hidden) return;
      selectBlock(editor, Number(this.add.dataset.pos));
      editor.view.focus();
      this.toolbarAction('insert');
    };
    this.stage.append(this.drop, this.add);
    const hover = (handle?: HTMLButtonElement) => {
      if (this.hoveredHandle === handle) return;
      if (this.hoveredHandle) delete this.hoveredHandle.dataset.over;
      if (handle) handle.dataset.over = 'true';
      this.hoveredHandle = handle;
      this.placeAdd();
    };
    this.stage.addEventListener('pointerover', event => {
      if (document.documentElement.dataset.desktop !== 'true' || event.pointerType !== 'mouse') return;
      if ((event.target as Element).closest('.block-add')) return;
      for (let node = event.target as HTMLElement | null; node && node !== this.stage; node = node.parentElement) {
        const handle = node instanceof HTMLButtonElement && node.className === 'block-handle' ? node : this.handlesByBlock.get(node);
        if (handle?.isConnected) return hover(handle);
      }
      hover();
    });
    this.stage.addEventListener('pointerleave', () => hover());
    this.toolbar.addEventListener('click', event => {
      if (event.detail !== 0) return;
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-editor-action]');
      if (button) this.toolbarAction(button.dataset.editorAction!);
    });
    this.tools.addEventListener('pointerdown', event => {
      if ((event.target as HTMLElement).closest('button')) event.preventDefault();
    });
    this.tools.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-command]');
      if (button && button.dataset.command !== 'annotate') this.format(button.dataset.command!);
    });
    // WKWebView can blur contenteditable between touchdown and click. Keep
    // the menu alive only for this exact gesture and document selection.
    const startTap = (event: PointerEvent) => {
      if (!event.isPrimary || event.button) return;
      event.preventDefault();
      const toolbar = event.currentTarget === this.toolbar;
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-block-command],[data-editor-action]');
      if (!button || button.disabled) return;
      const { selection, doc } = editor.state;
      this.tap = { pointer: event.pointerId, x: event.clientX, y: event.clientY,
        scroll: toolbar ? this.toolbarActions.scrollLeft : this.options.scrollTop,
        button, toolbar, id: (toolbar ? button.dataset.editorAction : button.dataset.blockCommand)!, doc,
        from: selection.from, to: selection.to, slash: this.slash };
    };
    this.menu.addEventListener('pointerdown', startTap);
    this.toolbar.addEventListener('pointerdown', startTap);
    document.addEventListener('pointermove', event => {
      const tap = this.tap;
      if (tap?.pointer === event.pointerId && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 10)
        this.tap = undefined;
    }, true);
    document.addEventListener('pointercancel', () => { this.tap = undefined; this.update(); }, true);
    document.addEventListener('pointerup', event => {
      const tap = this.tap;
      if (!tap || tap.pointer !== event.pointerId) return;
      this.tap = undefined;
      const { selection, doc } = editor.state;
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (doc !== tap.doc || selection.from !== tap.from || selection.to !== tap.to ||
          !tap.button.contains(target) || tap.button.disabled || !editor.isEditable ||
          Math.abs((tap.toolbar ? this.toolbarActions.scrollLeft : this.options.scrollTop) - tap.scroll) > 2 ||
          Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 10 ||
          (tap.slash && (tap.slash.from !== this.slash?.from || tap.slash.to !== this.slash.to ||
             tap.slash.query !== this.slash.query))) { this.update(); return; }
      event.preventDefault();
      if (tap.toolbar) this.toolbarAction(tap.id, true);
      else this.apply(tap.id, true);
    }, true);
    this.menu.addEventListener('focusout', () => this.update());
    this.menu.addEventListener('keydown', event => {
      if (!event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
          (event.key === 'ArrowDown' || event.key === 'ArrowUp') && this.keyDown(event)) event.preventDefault();
    });
    this.options.addEventListener('click', event => {
      if (event.detail !== 0) return; // Real pointers commit on pointerup. Keep keyboard and assistive activation.
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-block-command]');
      if (button) this.apply(button.dataset.blockCommand!);
    });
    this.options.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse') return;
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-block-command]');
      if (button) this.selectOption(this.filtered.findIndex(command => command.id === button.dataset.blockCommand));
    });
    element('apply-link').addEventListener('click', event => {
      event.preventDefault();
      const href = this.linkInput.value.trim();
      if (!/^(https?:\/\/\S+|mailto:\S+)$/i.test(href)) {
        element('link-error').hidden = false;
        this.linkInput.setAttribute('aria-invalid', 'true');
        return;
      }
      if (this.selectedRange) this.editor.chain().setTextSelection(this.selectedRange).setLink({ href }).run();
      this.editor.view.focus();
      this.linkForm.hidden = true;
      this.update();
    });
    element('unlink').addEventListener('click', () => {
      if (this.selectedRange) this.editor.chain().setTextSelection(this.selectedRange).unsetLink().run();
      this.editor.view.focus();
      this.linkForm.hidden = true;
      this.update();
    });
    this.linkInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); element('apply-link').click(); }
    });
    document.addEventListener('pointerdown', event => {
      const target = event.target as HTMLElement;
      if (!this.tools.contains(target)) this.linkForm.hidden = true;
      if (!this.menu.contains(target) && !target.closest('.block-handle, #editor-toolbar')) this.closeMenu();
      if (!target.closest('.selection-tools, #editor-toolbar')) this.formatOpen = false;
      if (!target.closest('.tiptap, .selection-tools, .block-handle, .block-menu, #editor-toolbar')) this.tools.hidden = true;
    });
    this.scroll.addEventListener('scroll', () => this.update(), { passive: true });
    // A decoded photo or a reflowing meeting title can move later handles
    // without an editing transaction or a window resize.
    new ResizeObserver(() => this.update()).observe(editor.view.dom);
    window.addEventListener('resize', () => this.update());
    window.visualViewport?.addEventListener('resize', () => this.update());
    window.visualViewport?.addEventListener('scroll', () => this.update());
    window.addEventListener('blur', () => {
      this.tap = undefined; this.cancelGesture(); this.tools.hidden = true; this.formatOpen = false; this.closeMenu();
    });
    document.addEventListener('selectionchange', () => this.update());
    this.editor.view.dom.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || this.gesture) return;
      const position = this.editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (position) this.highlightHandle(this.editor.state.doc.resolve(position.pos).start() - 1);
    });
    this.editor.view.dom.addEventListener('transitionrun', event => {
      if (event.propertyName === 'margin-left' || event.propertyName === 'transform') { this.movingUntil = performance.now() + 200; this.update(); }
    });
    // WebKit can paint a sandboxed iframe but defer its first animation
    // frame until input or resize. Make the grips usable on that first tap.
    if (window.parent !== window) this.renderHandles();
    this.update();
  }

  update(refreshMenu = false) {
    // Keep an open menu in sync with the input and the host's visible area
    // even while WebKit is waiting for the next composited frame.
    if (refreshMenu && (!this.menu.hidden || this.currentSlash())) this.renderMenu();
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      this.renderHandles();
      this.renderMenu();
      this.renderSelection();
      this.renderToolbar();
      if (performance.now() < this.movingUntil) this.update();
    });
  }

  private viewport() {
    const viewport = window.visualViewport;
    const bounds = { top: viewport?.offsetTop ?? 0, left: viewport?.offsetLeft ?? 0, width: viewport?.width ?? window.innerWidth, height: viewport?.height ?? window.innerHeight };
    const visible = window.__DOOMPILE_VISIBLE_VIEWPORT__;
    if (!window.__DOOMPILE_OPTIONS__?.embedded && !this.toolbar.hidden) {
      const bar = this.toolbar.getBoundingClientRect();
      if (document.documentElement.dataset.desktop === 'true') {
        const height = clamp(bar.bottom - bounds.top, 0, bounds.height);
        bounds.top += height;
        bounds.height -= height;
      } else if (bar.top > bounds.top) bounds.height = Math.min(bounds.height, bar.top - bounds.top);
    }
    if (window.__DOOMPILE_OPTIONS__?.embedded && visible && Number.isFinite(visible.top) && Number.isFinite(visible.height) && visible.height > 0) {
      const top = Math.max(bounds.top, visible.top);
      const bottom = Math.min(bounds.top + bounds.height, visible.top + visible.height);
      if (bottom > top) {
        bounds.top = top;
        bounds.height = bottom - top;
      }
    }
    return bounds;
  }

  private place(popover: HTMLElement, rect: { left: number; right: number; top: number; bottom: number }, preferAbove = false) {
    const viewport = this.viewport();
    const margin = Math.min(8, viewport.height / 2);
    const maxHeight = Math.max(0, viewport.height - 2 * margin);
    const below = viewport.top + viewport.height - rect.bottom - margin;
    const above = rect.top - viewport.top - margin;
    // The usable side can be short even on a wide window or when the
    // entire host viewport is tall. Leave a full target before adding hints.
    const mobileMenu = popover === this.menu && document.documentElement.dataset.desktop !== 'true' && viewport.width <= 600;
    const compact = popover === this.menu && Math.min(maxHeight, Math.max(above, below) - margin) < (mobileMenu ? 220 : 280);
    if (popover === this.menu) this.menu.dataset.compact = String(compact);
    popover.style.maxHeight = `${maxHeight}px`;
    const size = popover.getBoundingClientRect();
    const useAbove = preferAbove || mobileMenu ? above >= size.height + margin || above > below : below < size.height + margin && above > below;
    // On a small phone the annotation action wraps below the format buttons.
    const minimum = popover === this.tools ? size.height : compact ? 44 : 80;
    const available = Math.max(Math.min(minimum, maxHeight), useAbove ? above - margin : below - margin);
    popover.style.maxHeight = `${Math.min(maxHeight, available)}px`;
    const height = Math.min(size.height, available, maxHeight);
    popover.style.left = `${clamp(preferAbove ? (rect.left + rect.right - size.width) / 2 : rect.left, viewport.left + margin, viewport.left + viewport.width - size.width - margin)}px`;
    popover.style.top = `${clamp(useAbove ? rect.top - height - margin : rect.bottom + margin, viewport.top + margin, viewport.top + viewport.height - height - margin)}px`;
  }

  private placeToolbarMenu(popover: HTMLElement, action: 'format' | 'insert') {
    const desktop = document.documentElement.dataset.desktop === 'true';
    const target = desktop && action === 'insert' ? this.add : this.toolbar;
    this.place(popover, target.getBoundingClientRect(), !desktop);
  }

  private renderSelection() {
    const editingLink = !this.linkForm.hidden && this.tools.contains(document.activeElement);
    const { selection } = this.editor.state;
    if (!this.dismissedSelection?.eq(selection)) this.dismissedSelection = undefined;
    const visible = (this.formatOpen || !this.dismissedSelection && (this.editor.isFocused || editingLink) && !selection.empty && Boolean(this.editor.state.doc.textBetween(selection.from, selection.to).trim())) && this.mode === null && !this.gesture;
    this.tools.hidden = !visible;
    if (!visible) { this.linkForm.hidden = true; return; }
    this.selectedRange = { from: selection.from, to: selection.to };
    const annotation = this.tools.querySelector<HTMLButtonElement>('[data-command=annotate]')!;
    annotation.disabled = selection.empty || this.editor.state.doc.textBetween(selection.from, selection.to, '\n', '\n').length > 32000;
    annotation.title = annotation.disabled && !selection.empty ? 'Выбери до 32 000 символов' : 'Поручить агенту';
    for (const button of this.tools.querySelectorAll<HTMLButtonElement>('[data-command]')) {
      button.setAttribute('aria-pressed', String(this.editor.isActive(button.dataset.command!)));
    }
    if (this.formatOpen) {
      this.placeToolbarMenu(this.tools, 'format');
      return;
    }
    const start = this.editor.view.coordsAtPos(selection.from);
    const end = this.editor.view.coordsAtPos(selection.to);
    const viewport = this.viewport();
    if (end.bottom < viewport.top || start.top > viewport.top + viewport.height) { this.tools.hidden = true; return; }
    this.place(this.tools, { left: start.left, right: end.right, top: Math.max(viewport.top, start.top), bottom: Math.min(viewport.top + viewport.height, end.bottom) }, true);
  }

  private renderToolbar() {
    const undo = this.toolbar.querySelector<HTMLButtonElement>('[data-editor-action=undo]')!;
    const redo = this.toolbar.querySelector<HTMLButtonElement>('[data-editor-action=redo]')!;
    undo.disabled = !this.editor.can().undo();
    redo.disabled = !this.editor.can().redo();
    this.toolbar.querySelector('[data-editor-action=format]')!.setAttribute('aria-pressed', String(this.formatOpen));
    this.toolbar.querySelector('[data-editor-action=task]')!.setAttribute('aria-pressed', String(this.editor.isActive('taskList')));
    this.toolbar.querySelector('[data-editor-action=insert]')!.setAttribute('aria-expanded', String(this.mode === 'insert'));
  }

  private toolbarAction(action: string, trustedTap = false) {
    const selection = this.editor.state.selection;
    const addTask = action === 'task' && (selection instanceof NodeSelection || selection.$from.parent.attrs.captureId);
    if (action === 'meeting' || addTask) {
      this.formatOpen = false;
      if (this.mode !== 'slash') this.mode = 'insert';
      this.apply(addTask ? 'taskList' : 'meeting', trustedTap);
      return;
    }
    if (action === 'keyboard') {
      this.formatOpen = false;
      this.closeMenu();
      this.editor.commands.blur();
      (document.activeElement as HTMLElement | null)?.blur();
    } else if (action === 'insert') {
      const close = this.mode === 'insert';
      this.formatOpen = false;
      this.closeMenu();
      if (!close) { this.mode = 'insert'; this.signature = ''; this.renderMenu(); }
    } else if (action === 'format') {
      this.closeMenu();
      this.formatOpen = !this.formatOpen;
      this.renderSelection();
    } else {
      this.closeMenu();
      this.formatOpen = false;
      const chain = this.editor.chain().focus();
      if (action === 'task') chain.toggleTaskList().run();
      if (action === 'undo') chain.undo().run();
      if (action === 'redo') chain.redo().run();
    }
    this.update();
  }

  private format(command: string) {
    if (command === 'link') {
      this.linkForm.hidden = !this.linkForm.hidden;
      element('link-error').hidden = true;
      this.linkInput.removeAttribute('aria-invalid');
      this.linkInput.value = this.editor.getAttributes('link').href ?? '';
      this.renderSelection();
      if (!this.linkForm.hidden) this.linkInput.focus();
      return;
    }
    const chain = this.editor.chain();
    if (command === 'bold') chain.toggleBold().run();
    if (command === 'italic') chain.toggleItalic().run();
    if (command === 'underline') chain.toggleUnderline().run();
    if (command === 'strike') chain.toggleStrike().run();
    if (command === 'code') chain.toggleCode().run();
    this.editor.view.focus();
    this.update();
  }

  private currentSlash(trustedTap = false): Slash | null {
    const { $from, empty } = this.editor.state.selection;
    const focused = trustedTap || this.editor.isFocused || this.menu.contains(document.activeElement);
    if (!empty || !$from.parent.isTextblock || this.editor.isActive('codeBlock') || !focused) return null;
    // A slash at the start of an inbox message is literal text. Replacing
    // this paragraph with another block would detach its capture ID.
    if ($from.doc.attrs.dailyDate && $from.parent.attrs.captureId) return null;
    const text = $from.parent.textBetween(0, $from.parentOffset, '\n');
    const match = /^[/.]([^/\n]{0,50})$/.exec(text);
    if (text.startsWith('.') && (!match?.[1] || !commands.some(c => matchesCommand(c, match[1].toLowerCase())))) return null;
    return match ? { from: $from.start(), to: $from.pos, query: match[1] } : null;
  }

  private closeMenu() {
    this.tap = undefined;
    if (this.slash) this.dismissed = `${this.slash.from}:${this.slash.query}`;
    this.mode = null;
    this.slash = null;
    this.menu.hidden = true;
    this.editor.view.dom.removeAttribute('aria-controls');
    this.editor.view.dom.removeAttribute('aria-activedescendant');
    this.signature = '';
  }

  dismissLayer() {
    if (this.gesture) this.cancelGesture();
    else if (!this.linkForm.hidden) this.linkForm.hidden = true;
    else if (this.mode) this.closeMenu();
    else if (this.formatOpen || !this.tools.hidden) {
      this.formatOpen = false;
      this.tools.hidden = true;
      this.dismissedSelection = this.editor.state.selection;
    } else return false;
    this.tap = undefined;
    this.editor.view.focus();
    this.update();
    return true;
  }

  private renderMenu() {
    if (this.tap) return;
    const slash = this.currentSlash();
    if (this.mode !== 'block' && this.mode !== 'insert') {
      const key = slash ? `${slash.from}:${slash.query}` : '';
      // Temporarily focusing the link field or another toolbar control
      // must not reopen an explicitly dismissed query on return.
      if (this.editor.isFocused && key !== this.dismissed) this.dismissed = '';
      this.slash = slash && key !== this.dismissed ? slash : null;
      this.mode = this.slash ? 'slash' : null;
    }
    if (!this.mode || this.gesture) { this.menu.hidden = true; return; }
    const query = this.mode === 'slash' ? this.slash!.query.toLocaleLowerCase().trim() : '';
    const selection = this.editor.state.selection;
    const entity = this.mode === 'block' && selection instanceof NodeSelection && ['meeting', 'audio', 'meetingLink', 'noteLink', 'photo', 'attachment'].includes(selection.node.type.name);
    const signature = `${this.mode}:${query}`;
    const opening = this.menu.hidden || signature !== this.signature;
    if (opening) {
      this.signature = signature;
      this.selected = 0;
      const inbox = this.mode === 'block' && this.editor.state.doc.attrs.dailyDate &&
        this.editor.state.doc.nodeAt(this.blockPos)?.attrs.captureId;
      const actions = inbox ? blockActions.filter(action => ['moveUp', 'moveDown', 'indent', 'outdent'].includes(action.id)) : blockActions;
      const row = currentItem(this.editor);
      const types = commands.filter(command => command.id !== 'board' ||
        (!window.__DOOMPILE_OPTIONS__?.embedded && !row && this.editor.state.selection.$from.depth === 1));
      const rowActions: BlockCommand[] = [];
      if (row && this.mode === 'block') {
        rowActions.push({ id: 'toggleTask', label: row.item.attrs.checkOnly ? 'Сделать задачей' : 'Вернуть в чек-лист',
          detail: taskShortcut(), icon: 'circle-check', aliases: '' });
        if (!window.__DOOMPILE_OPTIONS__?.embedded && !row.list.attrs.dailyTasks && row.listPos === this.editor.state.selection.$from.before(1)) {
          const promote = row.list.content.content.some(item => item.attrs.checkOnly);
          rowActions.push({ id: 'asBoard', label: promote ? 'Все пункты на доску' : 'Открыть как доску',
            detail: promote ? 'Превратить пункты в задачи' : 'Показать задачи по статусам', icon: 'kanban', aliases: '' });
        }
      }
      this.filtered = this.mode === 'slash' ? types.filter(command => matchesCommand(command, query))
        : this.mode === 'insert' ? types : [...rowActions, ...(entity || inbox ? [] : types), ...actions];
      this.options.replaceChildren();
      if (inbox) {
        const hint = document.createElement('p');
        hint.className = 'inbox-hint';
        hint.textContent = inboxHint;
        this.options.append(hint);
      }
      for (const command of this.filtered) {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = `block-command-${command.id}`;
        button.dataset.blockCommand = command.id;
        button.setAttribute('role', 'menuitem');
        button.setAttribute('aria-label', command.label);
        if (command.id === 'moveUp') button.classList.add('menu-action-start');
        if (command.id === 'moveUp' || command.id === 'moveDown') {
          const { siblings, index } = movableBlock(this.editor.state.doc, this.blockPos);
          button.disabled = command.id === 'moveUp' ? index === 0 : index === siblings.length - 1;
        }
        if (command.id === 'indent' || command.id === 'outdent')
          button.disabled = !indentBlocks(this.editor, command.id === 'indent' ? 1 : -1, false);
        if (command.id === 'delete') button.classList.add('danger');
        const icon = document.createElement('span');
        icon.className = 'command-icon';
        if (command.icon === 'calendar' || command.icon === 'kanban' || command.icon === 'circle-check') icon.innerHTML = editorIcon(command.icon);
        else icon.textContent = command.icon;
        icon.setAttribute('aria-hidden', 'true');
        const copy = document.createElement('span'); copy.className = 'command-copy';
        const title = document.createElement('span'); title.textContent = command.label;
        const detail = document.createElement('small'); detail.textContent = command.detail;
        copy.append(title, detail); button.append(icon, copy); this.options.append(button);
      }
      if (!this.filtered.length) {
        const empty = document.createElement('p'); empty.className = 'no-commands'; empty.textContent = 'Команд не найдено'; this.options.append(empty);
      }
      this.selectOption(0);
    }
    this.menu.hidden = false;
    if (opening) this.options.scrollTop = 0;
    this.menu.querySelector('.menu-heading')!.firstChild!.textContent = this.mode === 'insert' ? 'Добавить блок ' : entity ? 'Действия блока ' : 'Тип блока ';
    this.editor.view.dom.setAttribute('aria-controls', 'block-menu');
    const previousHeight = this.options.clientHeight;
    const previousTop = this.options.scrollTop;
    if (this.mode === 'insert') this.placeToolbarMenu(this.menu, 'insert');
    else {
      const pos = this.mode === 'slash' ? this.slash!.to : Math.min(this.blockPos + 1, this.editor.state.doc.content.size);
      this.place(this.menu, this.editor.view.coordsAtPos(pos));
    }
    // place() measures at the full viewport height first. WebKit clamps
    // scrollTop during that measurement, even when the final height is
    // unchanged. Preserve manual scrolling as well as keyboard navigation.
    if (this.options.scrollTop !== previousTop) this.options.scrollTop = previousTop;
    if (opening || this.options.clientHeight !== previousHeight) this.revealOption();
  }

  private revealOption(focus = false) {
    const option = this.options.querySelector<HTMLButtonElement>('[data-selected=true]');
    if (!option) return;
    if (focus) option.focus({ preventScroll: true });
    // scrollIntoView can also move the entire Daily feed around its iframe.
    const box = option.getBoundingClientRect(), clip = this.options.getBoundingClientRect();
    if (box.top < clip.top) this.options.scrollTop += box.top - clip.top;
    else if (box.bottom > clip.bottom) this.options.scrollTop += box.bottom - clip.bottom;
  }

  private selectOption(index: number, step = 1) {
    const buttons = [...this.options.querySelectorAll<HTMLButtonElement>('button')];
    this.selected = Math.max(0, index);
    for (let i = 0; i < buttons.length && buttons[this.selected]?.disabled; i++)
      this.selected = (this.selected + step + buttons.length) % buttons.length;
    for (const [i, button] of buttons.entries()) button.dataset.selected = String(i === this.selected);
    const option = this.filtered[this.selected];
    if (option) this.editor.view.dom.setAttribute('aria-activedescendant', `block-command-${option.id}`);
    else this.editor.view.dom.removeAttribute('aria-activedescendant');
  }

  keyDown(event: KeyboardEvent): boolean {
    if (event.isComposing) return false;
    // Read the live selection: key events can arrive before a scheduled paint.
    if (this.mode !== 'block' && this.mode !== 'insert') this.renderMenu();
    if (!this.mode || event.key === 'Escape') return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (this.filtered.length) {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        this.selectOption((this.selected + step + this.filtered.length) % this.filtered.length, step);
        this.revealOption(this.options.contains(document.activeElement));
      }
      return true;
    }
    if (event.key === 'Enter' && this.filtered.length) { this.apply(this.filtered[this.selected].id); return true; }
    if (this.mode === 'block') this.closeMenu();
    return false;
  }

  private apply(id: string, trustedTap = false) {
    if (!this.mode) return;
    const slash = this.mode === 'slash' ? this.currentSlash(trustedTap) : null;
    // A menu can receive accessibility focus before activation. Keep its
    // context only while the live document and selection still match it.
    if (this.mode === 'slash' && (!slash || !this.slash || slash.from !== this.slash.from || slash.to !== this.slash.to || slash.query !== this.slash.query)) {
      this.closeMenu();
      this.update();
      return;
    }
    const insert = this.mode === 'insert';
    const block = this.mode === 'block';
    if (this.mode === 'block') selectBlock(this.editor, this.blockPos);
    this.closeMenu();
    this.tools.hidden = true;
    if (id === 'toggleTask') { toggleTask(this.editor); return; }
    if (id === 'asBoard') {
      const row = currentItem(this.editor);
      if (row) asBoard(this.editor, row.listPos);
      return;
    }
    if (id === 'moveUp' || id === 'moveDown') {
      const { index } = movableBlock(this.editor.state.doc, this.blockPos);
      moveBlock(this.editor, this.blockPos, index + (id === 'moveUp' ? -1 : 1));
      this.editor.view.focus();
      return;
    }
    // Reuse an ordinary empty text block. Selection of a photo, recording
    // or whole meeting places the new block immediately after the selection.
    const current = this.editor.state.selection;
    const { $from } = current;
    const sibling = insert && (!$from.parent.isTextblock || $from.parent.content.size || $from.parent.attrs.captureId)
      ? $from.depth ? $from.after(1) : current.to
      : null;
    if (sibling !== null && id !== 'meeting') {
      const before = this.editor.state.doc;
      this.editor.chain().insertContentAt(sibling, { type: 'paragraph' }).setTextSelection(sibling + 1).run();
      if (before === this.editor.state.doc) return;
    }
    const chain = this.editor.chain();
    if (slash) chain.deleteRange({ from: slash.from, to: slash.to });
    if (id === 'indent' || id === 'outdent') { indentBlocks(this.editor, id === 'indent' ? 1 : -1); return; }
    if (id === 'duplicate' || id === 'delete') {
      const selection = this.editor.state.selection;
      if (selection instanceof NodeSelection) {
        if (id === 'duplicate') chain.insertContentAt(selection.to, duplicateBlock(selection.node.toJSON())).run();
        else chain.deleteSelection().run();
        this.editor.view.focus();
        return;
      }
      const { $from } = this.editor.state.selection;
      let depth = $from.depth;
      for (let parent = depth - 1; parent > 0; parent--) {
        const node = $from.node(parent);
        if (node.type.name === 'listItem' || node.type.name === 'taskItem') { depth = parent; break; }
        if (node.type.name === 'blockquote' && node.childCount === 1) depth = parent;
      }
      const pos = $from.before(depth);
      const node = $from.node(depth);
      if (id === 'duplicate') chain.insertContentAt(pos + node.nodeSize, duplicateBlock(node.toJSON())).run();
      else chain.deleteRange({ from: pos, to: pos + node.nodeSize }).run();
      this.editor.view.focus();
      return;
    }
    const selection = this.editor.state.selection;
    if (id === 'board') {
      chain.command(({ tr }) => {
        const { $from } = tr.selection;
        if ($from.depth !== 1 || !$from.parent.isTextblock || $from.parent.attrs.captureId) return false;
        const { nodes } = tr.doc.type.schema;
        const item = nodes.taskItem.create({ checkOnly: false }, nodes.paragraph.create(null, $from.parent.content));
        const board = nodes.taskList.create({ board: true }, item);
        const start = $from.before(1);
        tr.replaceWith(start, $from.after(1), board);
        const end = start + board.nodeSize;
        if (end === tr.doc.content.size) tr.insert(end, nodes.paragraph.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(end), 1));
        return true;
      }).run();
      const position = this.editor.state.selection.$from;
      const previous = position.depth && position.index(0) ? this.editor.state.doc.child(position.index(0) - 1) : null;
      if (previous?.attrs.board && !previous.textContent.trim()) {
        const dom = this.editor.view.nodeDOM(position.before(1) - previous.nodeSize);
        if (dom instanceof HTMLElement) dom.querySelector<HTMLButtonElement>('.lane-heading button')?.click();
      }
      return;
    }
    if (id === 'meeting') {
      const meeting = createMeetingBlock();
      if (sibling !== null) chain.insertContentAt(sibling, meeting);
      else if (selection instanceof NodeSelection) chain.insertContentAt({ from: selection.from, to: selection.to }, meeting);
      else if (block && selection.$from.depth > 0) {
        const original = selection.$from.node(1);
        const pos = selection.$from.before(1);
        meeting.content = [original.toJSON()];
        chain.insertContentAt({ from: pos, to: pos + original.nodeSize }, meeting);
      }
      else chain.insertContent(meeting);
      const applied = chain.command(({ tr }) => {
        let body = -1;
        tr.doc.descendants((node, pos) => {
          if (node.type.name === 'meeting' && node.attrs.id === meeting.attrs?.id) body = pos + 1;
        });
        if (body < 0) return false;
        tr.setSelection(TextSelection.near(tr.doc.resolve(body), 1)).scrollIntoView();
        return true;
      }).run();
      this.editor.view.focus();
      if (!applied) this.dismissed = '';
      this.update();
      return;
    }
    if (selection instanceof NodeSelection && selection.node.type.name === 'horizontalRule') {
      chain.insertContentAt({ from: selection.from, to: selection.to }, { type: 'paragraph' }).setTextSelection(selection.from + 1);
    }
    chain.clearNodes();
    if (id === 'paragraph') chain.setParagraph();
    else if (id === 'h1' || id === 'h2' || id === 'h3') chain.setHeading({ level: Number(id[1]) as 1 | 2 | 3 });
    else if (id === 'bulletList') chain.toggleBulletList();
    else if (id === 'orderedList') chain.toggleOrderedList();
    else if (id === 'taskList') chain.toggleTaskList();
    else if (id === 'blockquote') chain.setBlockquote();
    else if (id === 'codeBlock') chain.setCodeBlock();
    else if (id === 'horizontalRule') chain.setHorizontalRule();
    chain.run();
    this.editor.view.focus();
    this.update();
  }

  private highlightHandle(pos: number) {
    for (const handle of this.handles.querySelectorAll<HTMLButtonElement>('button')) handle.dataset.active = String(Number(handle.dataset.pos) === pos);
  }

  private renderHandles() {
    if (this.gesture) return;
    const stageRect = this.stage.getBoundingClientRect();
    const scrollRect = this.scroll.getBoundingClientRect();
    const selection = this.editor.state.selection;
    const selected = selection instanceof NodeSelection ? selection.from : selection.$from.start() - 1;
    const existing = new Map([...this.handles.querySelectorAll<HTMLButtonElement>('button')].map(button => [Number(button.dataset.pos), button]));
    const grips: { handle: HTMLButtonElement; center: number; half: number }[] = [];
    this.editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'taskList' && node.attrs.board) return false;
      if (!node.isTextblock && !['horizontalRule', 'meeting', 'audio', 'meetingLink', 'noteLink', 'photo', 'attachment'].includes(node.type.name)) return;
      const dom = this.editor.view.nodeDOM(pos);
      if (!(dom instanceof HTMLElement)) return false;
      const rect = dom.getBoundingClientRect();
      if (!rect.height || rect.top > scrollRect.bottom || rect.bottom < scrollRect.top) return false;
      let handle = existing.get(pos);
      existing.delete(pos);
      if (!handle) {
        handle = document.createElement('button');
        handle.type = 'button'; handle.className = 'block-handle'; handle.dataset.pos = String(pos);
        handle.innerHTML = editorIcon('grip-vertical');
        handle.setAttribute('aria-haspopup', 'menu');
        handle.title = 'Меню блока · вверх и вниз — перенос · влево и вправо — отступ';
        handle.addEventListener('pointerdown', event => this.startGesture(event, handle!));
        handle.addEventListener('pointermove', event => this.moveGesture(event));
        handle.addEventListener('pointerup', event => this.endGesture(event));
        handle.addEventListener('pointercancel', () => this.cancelGesture());
        handle.addEventListener('lostpointercapture', () => {
          if (this.gesture?.handle === handle) this.cancelGesture();
        });
        handle.addEventListener('click', event => { if (event.detail === 0) this.openBlock(Number(handle!.dataset.pos)); });
        this.handles.append(handle);
      }
      const label = node.type.name === 'meeting' || node.type.name === 'meetingLink' || node.type.name === 'noteLink' ? String(node.attrs.title ?? 'Встреча') : node.type.name === 'attachment' ? String(node.attrs.name) : node.type.name === 'photo' ? 'Фотография' : node.type.name === 'audio' ? 'Голосовое сообщение' : node.textContent.slice(0, 45) || (node.type.name === 'horizontalRule' ? 'разделитель' : 'пустая строка');
      handle.setAttribute('aria-label', `Блок: ${label}`);
      const item = dom.closest('li');
      const quote = dom.closest('blockquote');
      const left = item ? item.getBoundingClientRect().left - (item.hasAttribute('data-checked') ? 0 : 24)
        : quote ? quote.getBoundingClientRect().left : rect.left;
      const caret = node.isTextblock ? this.editor.view.coordsAtPos(pos + 1) : null;
      const center = caret && caret.bottom > caret.top ? (caret.top + caret.bottom) / 2
        : rect.top + Math.min(rect.height / 2, 22);
      const standard = parseFloat(getComputedStyle(handle).getPropertyValue('--handle-width')) || 32;
      const width = Math.max(20, Math.min(standard, left - stageRect.left - 2));
      handle.style.width = `${width}px`;
      handle.style.left = `${Math.max(0, left - stageRect.left - width - 2)}px`;
      const half = handle.offsetHeight / 2;
      handle.style.top = `${center - stageRect.top - half}px`;
      grips.push({ handle, center, half });
      handle.dataset.active = String(pos === selected);
      this.handlesByBlock.set(dom, handle);
      return false;
    });
    // On compact lines two 44 px hit targets can overlap by 10 px or
    // more. Split the overlap at the midpoint instead of letting the
    // most recently mounted handle intercept its neighbour's taps.
    for (const [index, {handle, center, half}] of grips.entries()) {
      const above = index ? Math.max(0, half - (center - grips[index - 1].center) / 2) : 0;
      const below = index + 1 < grips.length ? Math.max(0, half - (grips[index + 1].center - center) / 2) : 0;
      handle.style.clipPath = above || below ? `inset(${above}px 0 ${below}px)` : '';
    }
    for (const handle of existing.values()) handle.remove();
    this.placeAdd();
  }

  private placeAdd() {
    const target = this.hoveredHandle?.isConnected ? this.hoveredHandle :
      this.handles.querySelector<HTMLButtonElement>('[data-active=true]');
    this.add.hidden = !target || window.__DOOMPILE_OPTIONS__?.embedded === true ||
      document.documentElement.dataset.desktop !== 'true' || target.offsetLeft < 25;
    if (this.add.hidden || !target) return;
    this.add.dataset.pos = target.dataset.pos;
    this.add.style.top = target.style.top;
    this.add.style.left = (target.offsetLeft - 25) + 'px';
    this.add.dataset.active = String(target.dataset.over === 'true');
  }

  private openBlock(pos: number) {
    selectBlock(this.editor, pos);
    this.blockPos = pos;
    this.mode = 'block'; this.slash = null; this.signature = '';
    this.renderMenu();
    this.editor.view.focus();
    this.update();
  }

  private startGesture(event: PointerEvent, handle: HTMLButtonElement) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    // WebKit can deliver pointerdown to a grip before UIKit recognises an
    // edge pan. Don't replace the caret with a block selection on cancel.
    const edge = window.__DOOMPILE_OPTIONS__?.backSwipeEdge;
    const tapOnly = !!edge && event.pointerType === 'touch' && event.clientX <= edge;
    const pos = Number(handle.dataset.pos);
    if (!(this.editor.view.nodeDOM(pos) instanceof HTMLElement)) return;
    if (!tapOnly) {
      this.closeMenu(); this.tools.hidden = true;
      selectBlock(this.editor, pos);
      handle.dataset.dragging = 'true';
    }
    handle.setPointerCapture(event.pointerId);
    this.gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0,
      doc: this.editor.state.doc, initialScroll: this.scroll.scrollTop, pos, handle, tapOnly };
  }

  private moveGesture(event: PointerEvent) {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    gesture.dx = event.clientX - gesture.x; gesture.dy = event.clientY - gesture.y;
    if (gesture.doc !== this.editor.state.doc) { this.cancelGesture(); return; }
    if (!gesture.axis && Math.max(Math.abs(gesture.dx), Math.abs(gesture.dy)) < 7) return;
    // A stationary edge tap still opens the block menu on pointerup.
    if (gesture.tapOnly) return this.cancelGesture();
    gesture.axis ??= Math.abs(gesture.dx) > Math.abs(gesture.dy) ? 'horizontal' : 'vertical';
    if (gesture.axis === 'vertical') {
      this.placement();
      return;
    }
    const item = selectedListItem(this.editor);
    const width = item === 'taskItem' ? 34 : item ? 27 :
      parseFloat(getComputedStyle(this.stage).getPropertyValue('--indent-step'));
    const dx = indentBlocks(this.editor, gesture.dx > 0 ? 1 : -1, false) ?
      clamp(gesture.dx / 28, -1, 1) * width : 0;
    previewBlock(this.editor, { pos: gesture.pos, offset: dx });
    gesture.handle.style.transform = `translateX(${dx}px)`;
  }

  private placement() {
    const gesture = this.gesture;
    if (!gesture || gesture.axis !== 'vertical' || gesture.doc !== this.editor.state.doc) return;
    cancelAnimationFrame(this.autoScroll);
    const y = gesture.y + gesture.dy;
    const stage = this.stage.getBoundingClientRect();
    const bounds = this.scroll.getBoundingClientRect();
    gesture.lift ??= liftBlock(this.editor, gesture.pos, gesture.x, gesture.y);
    if (!gesture.lift) return this.cancelGesture();
    const scrolled = this.scroll.scrollTop - gesture.initialScroll;
    const slot = gesture.lift.move(gesture.dx, gesture.dy, scrolled);
    gesture.destination = slot.destination;
    this.drop.hidden = !slot.changed;
    this.drop.style.top = (slot.top - stage.top) + 'px';
    this.drop.style.left = (slot.left - stage.left) + 'px';
    this.drop.style.width = slot.width + 'px';
    this.drop.style.height = slot.height + 'px';
    gesture.handle.style.transform = 'translate(' + gesture.dx + 'px,' + (gesture.dy + scrolled) + 'px)';
    const speed = y < bounds.top + 44 ? -1 : y > bounds.bottom - 44 ? 1 : 0;
    if (speed && !window.__DOOMPILE_OPTIONS__?.embedded) {
      this.autoScroll = requestAnimationFrame(() => {
        const before = this.scroll.scrollTop;
        this.scroll.scrollTop += speed * 10;
        if (this.scroll.scrollTop !== before) this.placement();
      });
    }
  }

  private cancelGesture() {
    const gesture = this.gesture;
    if (!gesture) return;
    cancelAnimationFrame(this.autoScroll);
    this.drop.hidden = true;
    gesture.lift?.remove();
    if (gesture.axis === 'horizontal') previewBlock(this.editor, null);
    gesture.handle.style.transform = ''; delete gesture.handle.dataset.dragging;
    this.gesture = null;
    this.renderHandles();
    this.update();
  }

  private endGesture(event: PointerEvent) {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const swipe = gesture.axis === 'horizontal' && Math.abs(gesture.dx) >= 28;
    if (swipe) {
      // The preview has already moved the block to its destination.
      this.stage.classList.add('applying-indent');
      requestAnimationFrame(() => requestAnimationFrame(() => this.stage.classList.remove('applying-indent')));
    }
    this.cancelGesture();
    if (gesture.doc !== this.editor.state.doc || !this.editor.isEditable) return;
    if (gesture.axis === 'vertical') {
      if (gesture.destination !== undefined && moveBlock(this.editor, gesture.pos, gesture.destination))
        this.feedback.textContent = 'Блок перемещён';
    } else if (swipe) {
      selectBlock(this.editor, gesture.pos);
      const direction = gesture.dx > 0 ? 1 : -1;
      const changed = indentBlocks(this.editor, direction);
      this.feedback.textContent = changed ? gesture.dx > 0 ? 'Отступ увеличен' : 'Отступ уменьшен' : 'Блок уже у границы отступа';
    } else if (!gesture.axis) this.openBlock(gesture.pos);
  }
}
