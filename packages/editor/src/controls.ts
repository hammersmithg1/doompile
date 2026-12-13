import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { indentBlocks, selectBlock, previewBlock } from './blocks';
import { createMeetingBlock, duplicateBlock } from './media';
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
  { id: 'taskList', label: 'Чек-лист', detail: 'Задачи с галочками', icon: '☑', aliases: 'todo task check checklist задачи чек лист' },
  { id: 'meeting', label: 'Встреча', detail: 'Запись и заметки в одном блоке', icon: 'calendar', aliases: 'meeting record audio встреча совещание запись' },
  { id: 'blockquote', label: 'Цитата', detail: 'Выделить важную мысль', icon: '❝', aliases: 'quote blockquote цитата' },
  { id: 'codeBlock', label: 'Блок кода', detail: 'Моноширинный текст', icon: '</>', aliases: 'code pre код' },
  { id: 'horizontalRule', label: 'Разделитель', detail: 'Горизонтальная линия', icon: '—', aliases: 'divider rule hr разделитель линия' },
];
const blockActions: BlockCommand[] = [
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
  private handles = element<HTMLDivElement>('block-handles');
  private scroll = document.querySelector<HTMLElement>('.editor-scroll')!;
  private stage = document.querySelector<HTMLElement>('.editor-stage')!;
  private linkForm = element<HTMLDivElement>('link-form');
  private linkInput = element<HTMLInputElement>('link-url');
  private feedback = element<HTMLDivElement>('indent-feedback');
  private toolbar = element<HTMLDivElement>('editor-toolbar');
  private feedbackTimer?: ReturnType<typeof setTimeout>;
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
  private gesture: { pointerId: number; x: number; y: number; dx: number; dy: number; pos: number; handle: HTMLButtonElement } | null = null;

  constructor(private editor: Editor) {
    this.toolbar.addEventListener('pointerdown', event => event.preventDefault());
    this.toolbar.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-editor-action]');
      if (button) this.toolbarAction(button.dataset.editorAction!);
    });
    this.tools.addEventListener('pointerdown', event => {
      if ((event.target as HTMLElement).closest('button')) event.preventDefault();
    });
    this.tools.addEventListener('click', event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-command]');
      if (button) this.format(button.dataset.command!);
    });
    this.menu.addEventListener('pointerdown', event => event.preventDefault());
    this.menu.addEventListener('focusout', () => this.update());
    this.options.addEventListener('click', event => {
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
      if (event.key === 'Escape') {
        event.preventDefault();
        this.linkForm.hidden = true;
        this.editor.view.focus();
        this.update();
      }
    });
    document.addEventListener('pointerdown', event => {
      const target = event.target as HTMLElement;
      if (!this.tools.contains(target)) this.linkForm.hidden = true;
      if (!this.menu.contains(target) && !target.closest('.block-handle, #editor-toolbar')) this.closeMenu();
      if (!target.closest('.selection-tools, #editor-toolbar')) this.formatOpen = false;
      if (!target.closest('.tiptap, .selection-tools, .block-handle, .block-menu, #editor-toolbar')) this.tools.hidden = true;
    });
    this.scroll.addEventListener('scroll', () => this.update(), { passive: true });
    window.addEventListener('resize', () => this.update());
    window.visualViewport?.addEventListener('resize', () => this.update());
    window.visualViewport?.addEventListener('scroll', () => this.update());
    window.addEventListener('blur', () => { this.tools.hidden = true; this.formatOpen = false; this.closeMenu(); });
    document.addEventListener('selectionchange', () => this.update());
    this.editor.view.dom.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || this.gesture) return;
      const position = this.editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (position) this.highlightHandle(this.editor.state.doc.resolve(position.pos).start() - 1);
    });
    this.editor.view.dom.addEventListener('transitionrun', event => {
      if (event.propertyName === 'margin-left' || event.propertyName === 'transform') { this.movingUntil = performance.now() + 200; this.update(); }
    });
    this.update();
  }

  update() {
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
    const bounds = { top: viewport?.offsetTop ?? 0, left: viewport?.offsetLeft ?? 0, width: viewport?.width ?? window.innerWidth, height: viewport?.height ?? window.innerHeight, constrained: false };
    const visible = window.__DOOMPILE_VISIBLE_VIEWPORT__;
    if (window.__DOOMPILE_OPTIONS__?.embedded && visible && Number.isFinite(visible.top) && Number.isFinite(visible.height) && visible.height > 0) {
      const top = Math.max(bounds.top, visible.top);
      const bottom = Math.min(bounds.top + bounds.height, visible.top + visible.height);
      if (bottom > top) {
        bounds.top = top;
        bounds.height = bottom - top;
        bounds.constrained = true;
      }
    }
    return bounds;
  }

  private place(popover: HTMLElement, rect: { left: number; right: number; top: number; bottom: number }, preferAbove = false) {
    const viewport = this.viewport();
    if (popover === this.menu) this.menu.dataset.compact = String(viewport.constrained && viewport.height < 180);
    const margin = Math.min(8, viewport.height / 2);
    const maxHeight = Math.max(0, viewport.height - 2 * margin);
    popover.style.maxHeight = `${maxHeight}px`;
    const size = popover.getBoundingClientRect();
    const below = viewport.top + viewport.height - rect.bottom - margin;
    const above = rect.top - viewport.top - margin;
    const useAbove = preferAbove ? above >= size.height + margin || above > below : below < Math.min(size.height, 200) && above > below;
    const available = Math.max(Math.min(80, maxHeight), useAbove ? above - margin : below - margin);
    popover.style.maxHeight = `${Math.min(maxHeight, available)}px`;
    const height = Math.min(size.height, available, maxHeight);
    popover.style.left = `${clamp(preferAbove ? (rect.left + rect.right - size.width) / 2 : rect.left, viewport.left + margin, viewport.left + viewport.width - size.width - margin)}px`;
    popover.style.top = `${clamp(useAbove ? rect.top - height - margin : rect.bottom + margin, viewport.top + margin, viewport.top + viewport.height - height - margin)}px`;
  }

  private renderSelection() {
    const editingLink = !this.linkForm.hidden && this.tools.contains(document.activeElement);
    const { selection } = this.editor.state;
    const visible = (this.formatOpen || (this.editor.isFocused || editingLink) && !selection.empty && Boolean(this.editor.state.doc.textBetween(selection.from, selection.to).trim())) && this.mode === null && !this.gesture;
    this.tools.hidden = !visible;
    if (!visible) { this.linkForm.hidden = true; return; }
    this.selectedRange = { from: selection.from, to: selection.to };
    for (const button of this.tools.querySelectorAll<HTMLButtonElement>('[data-command]')) {
      button.setAttribute('aria-pressed', String(this.editor.isActive(button.dataset.command!)));
    }
    if (this.formatOpen) {
      this.place(this.tools, this.toolbar.getBoundingClientRect(), true);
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

  private toolbarAction(action: string) {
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

  private currentSlash(): Slash | null {
    const { $from, empty } = this.editor.state.selection;
    const focused = this.editor.isFocused || this.menu.contains(document.activeElement);
    if (!empty || !$from.parent.isTextblock || this.editor.isActive('codeBlock') || !focused) return null;
    const text = $from.parent.textBetween(0, $from.parentOffset, '\n');
    const match = /^\/([^/\n]{0,50})$/.exec(text);
    return match ? { from: $from.start(), to: $from.pos, query: match[1] } : null;
  }

  private closeMenu() {
    if (this.slash) this.dismissed = `${this.slash.from}:${this.slash.query}`;
    this.mode = null;
    this.slash = null;
    this.menu.hidden = true;
    this.editor.view.dom.removeAttribute('aria-controls');
    this.editor.view.dom.removeAttribute('aria-activedescendant');
    this.signature = '';
  }

  private renderMenu() {
    const slash = this.currentSlash();
    if (this.mode !== 'block' && this.mode !== 'insert') {
      const key = slash ? `${slash.from}:${slash.query}` : '';
      if (!slash) this.dismissed = '';
      this.slash = slash && key !== this.dismissed ? slash : null;
      this.mode = this.slash ? 'slash' : null;
    }
    if (!this.mode || this.gesture) { this.menu.hidden = true; return; }
    const query = this.mode === 'slash' ? this.slash!.query.toLocaleLowerCase().trim() : '';
    const selection = this.editor.state.selection;
    const entity = this.mode === 'block' && selection instanceof NodeSelection && ['meeting', 'audio', 'meetingLink', 'noteLink', 'photo'].includes(selection.node.type.name);
    const signature = `${this.mode}:${query}`;
    if (signature !== this.signature) {
      this.signature = signature;
      this.selected = 0;
      this.filtered = this.mode === 'slash' ? commands.filter(command => `${command.label} ${command.aliases}`.toLocaleLowerCase().includes(query)) : this.mode === 'insert' ? commands : [...(entity ? [] : commands), ...blockActions];
      this.options.replaceChildren();
      for (const command of this.filtered) {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = `block-command-${command.id}`;
        button.dataset.blockCommand = command.id;
        button.setAttribute('role', 'menuitem');
        button.setAttribute('aria-label', command.label);
        if (command.id === 'indent') button.classList.add('menu-action-start');
        if (command.id === 'delete') button.classList.add('danger');
        const icon = document.createElement('span');
        icon.className = 'command-icon';
        if (command.id === 'meeting') icon.innerHTML = editorIcon('calendar');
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
      this.options.scrollTop = 0;
    }
    this.menu.hidden = false;
    this.menu.querySelector('.menu-heading')!.firstChild!.textContent = this.mode === 'insert' ? 'Добавить блок ' : entity ? 'Действия блока ' : 'Тип блока ';
    this.editor.view.dom.setAttribute('aria-controls', 'block-menu');
    if (this.mode === 'insert') {
      this.place(this.menu, this.toolbar.getBoundingClientRect(), true);
      return;
    }
    const pos = this.mode === 'slash' ? this.slash!.to : Math.min(this.blockPos + 1, this.editor.state.doc.content.size);
    this.place(this.menu, this.editor.view.coordsAtPos(pos));
  }

  private selectOption(index: number) {
    this.selected = Math.max(0, index);
    for (const [i, button] of [...this.options.querySelectorAll<HTMLButtonElement>('button')].entries()) button.dataset.selected = String(i === this.selected);
    const option = this.filtered[this.selected];
    if (option) this.editor.view.dom.setAttribute('aria-activedescendant', `block-command-${option.id}`);
  }

  keyDown(event: KeyboardEvent): boolean {
    if (event.isComposing) return false;
    // Read the live selection: key events can arrive before a scheduled paint.
    if (this.mode !== 'block' && this.mode !== 'insert') this.renderMenu();
    if (event.key === 'Escape' && this.formatOpen) { this.formatOpen = false; this.update(); return true; }
    if (!this.mode) return false;
    if (event.key === 'Escape') { this.closeMenu(); return true; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (this.filtered.length) {
        this.selectOption((this.selected + (event.key === 'ArrowDown' ? 1 : this.filtered.length - 1)) % this.filtered.length);
        this.options.children[this.selected]?.scrollIntoView({ block: 'nearest' });
      }
      return true;
    }
    if (event.key === 'Enter' && this.filtered.length) { this.apply(this.filtered[this.selected].id); return true; }
    if (this.mode === 'block') this.closeMenu();
    return false;
  }

  private apply(id: string) {
    if (!this.mode) return;
    const slash = this.mode === 'slash' ? this.currentSlash() : null;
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
    if (insert) {
      const { $from } = this.editor.state.selection;
      // Reuse an empty paragraph; otherwise create a sibling at the top level.
      if (!$from.parent.isTextblock || $from.parent.content.size) {
        const pos = $from.depth ? $from.after(1) : this.editor.state.doc.content.size;
        this.editor.chain().insertContentAt(pos, { type: 'paragraph' }).setTextSelection(pos + 1).run();
      }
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
    if (id === 'meeting') {
      const meeting = createMeetingBlock();
      if (selection instanceof NodeSelection) chain.insertContentAt({ from: selection.from, to: selection.to }, meeting);
      else if (block && selection.$from.depth > 0) {
        const original = selection.$from.node(1);
        const pos = selection.$from.before(1);
        meeting.content = [original.toJSON()];
        chain.insertContentAt({ from: pos, to: pos + original.nodeSize }, meeting);
      }
      else chain.insertContent(meeting);
      chain.run();
      this.editor.view.focus();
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
    this.editor.state.doc.descendants((node, pos) => {
      if (!node.isTextblock && !['horizontalRule', 'meeting', 'audio', 'meetingLink', 'noteLink', 'photo'].includes(node.type.name)) return;
      const dom = this.editor.view.nodeDOM(pos);
      if (!(dom instanceof HTMLElement)) return false;
      const rect = dom.getBoundingClientRect();
      if (rect.top > scrollRect.bottom || rect.bottom < scrollRect.top) return false;
      let handle = existing.get(pos);
      existing.delete(pos);
      if (!handle) {
        handle = document.createElement('button');
        handle.type = 'button'; handle.className = 'block-handle'; handle.dataset.pos = String(pos);
        handle.innerHTML = '<span aria-hidden="true">⠿</span>';
        handle.setAttribute('aria-haspopup', 'menu');
        handle.title = 'Тип блока · свайп влево или вправо — отступ';
        handle.addEventListener('pointerdown', event => this.startGesture(event, handle!));
        handle.addEventListener('pointermove', event => this.moveGesture(event));
        handle.addEventListener('pointerup', event => this.endGesture(event));
        handle.addEventListener('pointercancel', () => this.cancelGesture());
        handle.addEventListener('click', event => { if (event.detail === 0) this.openBlock(Number(handle!.dataset.pos)); });
        this.handles.append(handle);
      }
      const label = node.type.name === 'meeting' || node.type.name === 'meetingLink' || node.type.name === 'noteLink' ? String(node.attrs.title ?? 'Встреча') : node.type.name === 'photo' ? 'Фотография' : node.type.name === 'audio' ? 'Голосовое сообщение' : node.textContent.slice(0, 45) || (node.type.name === 'horizontalRule' ? 'разделитель' : 'пустая строка');
      handle.setAttribute('aria-label', `Блок: ${label}`);
      const item = dom.closest('li');
      const quote = dom.closest('blockquote');
      const left = item ? item.getBoundingClientRect().left - 24 : quote ? quote.getBoundingClientRect().left : rect.left;
      const gutter = matchMedia('(pointer:coarse), (max-width:600px)').matches ? 48 : 36;
      handle.style.left = `${Math.max(0, left - stageRect.left - gutter)}px`;
      handle.style.top = `${rect.top - stageRect.top - 5}px`;
      handle.dataset.active = String(pos === selected);
      return false;
    });
    for (const handle of existing.values()) handle.remove();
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
    this.closeMenu(); this.tools.hidden = true;
    const pos = Number(handle.dataset.pos);
    const node = this.editor.view.nodeDOM(pos);
    if (!(node instanceof HTMLElement)) return;
    selectBlock(this.editor, pos);
    handle.setPointerCapture(event.pointerId);
    this.gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0, pos, handle };
    previewBlock(this.editor, { pos, offset: 0 });
    handle.dataset.dragging = 'true';
  }

  private moveGesture(event: PointerEvent) {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    gesture.dx = event.clientX - gesture.x; gesture.dy = event.clientY - gesture.y;
    if (Math.abs(gesture.dx) < Math.abs(gesture.dy) * 1.25) return;
    const dx = clamp(gesture.dx * 0.6, -42, 42);
    previewBlock(this.editor, { pos: gesture.pos, offset: dx });
    gesture.handle.style.transform = `translateX(${dx}px)`;
    if (Math.abs(gesture.dx) >= 16) {
      this.feedback.hidden = false;
      this.feedback.textContent = gesture.dx > 0 ? '→ Увеличить отступ' : '← Уменьшить отступ';
      this.feedback.dataset.ready = String(Math.abs(gesture.dx) >= 32);
    }
  }

  private cancelGesture() {
    const gesture = this.gesture;
    if (!gesture) return;
    previewBlock(this.editor, null);
    gesture.handle.style.transform = ''; delete gesture.handle.dataset.dragging;
    this.gesture = null; this.feedback.hidden = true;
    this.renderHandles();
    this.update();
  }

  private endGesture(event: PointerEvent) {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const swipe = Math.abs(gesture.dx) >= 32 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.25;
    this.cancelGesture();
    if (swipe) {
      selectBlock(this.editor, gesture.pos);
      const changed = indentBlocks(this.editor, gesture.dx > 0 ? 1 : -1);
      this.feedback.textContent = changed ? gesture.dx > 0 ? 'Отступ увеличен' : 'Отступ уменьшен' : 'Блок уже у границы отступа';
      this.feedback.dataset.ready = 'true'; this.feedback.hidden = false;
      clearTimeout(this.feedbackTimer);
      this.feedbackTimer = setTimeout(() => { this.feedback.hidden = true; }, 1300);
    } else if (Math.abs(gesture.dx) < 8 && Math.abs(gesture.dy) < 8) this.openBlock(gesture.pos);
  }
}
