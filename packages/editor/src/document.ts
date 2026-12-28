import { editorScript, editorCSS } from '../dist/bundle.generated';
import type { JSONContent } from '@tiptap/core';
import { editorIcon as icon } from './icons';
import type { EditorMediaState } from './media';

export type EditorOptions = {
  embedded?: boolean;
  initialDesktop?: boolean;
  backSwipeEdge?: number;
  collapseDraft?: boolean;
  placeholder?: string;
  trackCaret?: boolean;
  mediaEnabled?: boolean;
  openingPhoto?: boolean;
  initialReveal?: EditorMediaState['reveal'];
  initialContext?: EditorMediaState['noteContext'];
};

const escapeScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const tool = (command: string, label: string, glyph: string) => `<button type="button" data-command="${command}" aria-label="${label}" title="${label}">${glyph}</button>`;
const action = (command: string, label: string, glyph: string) => `<button type="button" data-editor-action="${command}" aria-label="${label}" title="${label}">${glyph}</button>`;
export function editorDocument(content: JSONContent, dark: boolean, autoFocus = false, readOnly = false, options: EditorOptions = {}, documentToken = ''): string {
  return `<!doctype html><html lang="ru" data-theme="${dark ? 'dark' : 'light'}" data-readonly="${readOnly}" data-embedded="${Boolean(options.embedded)}" data-desktop="${Boolean(options.initialDesktop)}"${options.openingPhoto ? " data-opening-photo" : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>${editorCSS}</style></head><body>
<div class="editor-scroll"><div class="editor-stage"><div id="editor"></div><div id="block-handles" aria-label="Блоки документа"></div></div></div>
<div id="selection-tools" class="selection-tools floating" hidden><div role="toolbar" aria-label="Форматирование выделения">${tool('bold', 'Жирный', '<b>B</b>')}${tool('italic', 'Курсив', '<i>I</i>')}${tool('underline', 'Подчёркнутый', '<u>U</u>')}${tool('strike', 'Зачёркнутый', '<s>S</s>')}${tool('code', 'Код', '&lt;/&gt;')}${tool('link', 'Ссылка', '↗')}${tool('annotate', 'Поручить агенту', icon('users') + '<span>Агент</span>')}</div>
<div id="link-form" role="group" aria-label="Редактирование ссылки" hidden><label for="link-url">Адрес ссылки</label><div class="link-fields"><input id="link-url" type="text" inputmode="url" autocomplete="off" placeholder="https://" aria-label="Адрес ссылки"><button type="button" id="apply-link" aria-label="Применить ссылку">↵</button><button type="button" id="unlink" aria-label="Убрать ссылку">×</button></div><span id="link-error" role="alert" hidden>Введи адрес https://, http:// или mailto:</span></div></div>
<div id="block-menu" class="block-menu floating" role="menu" aria-label="Команды блока" hidden><div class="menu-heading">Тип блока <span>↑↓ · Enter</span></div><div id="block-options"></div><div class="menu-footer">/ — команды · Tab — отступ</div></div>
<div id="indent-feedback" role="status" aria-live="polite"></div>
<div id="editor-toolbar" role="toolbar" aria-label="Инструменты редактора"><div class="toolbar-actions">${action('insert', 'Добавить блок', `<span class="circle-icon">${icon('plus')}</span>`)}<span class="toolbar-divider"></span>${action('format', 'Форматирование текста', '<span class="type-icon" aria-hidden="true">Aa</span>')}<span class="toolbar-divider"></span>${action('task', 'Чек-лист', `<span class="check-icon">${icon('check')}</span>`)}<span class="toolbar-divider"></span>${action('meeting', 'Вставить встречу', icon('calendar'))}<span class="toolbar-divider"></span>${action('undo', 'Отменить', icon('undo2'))}<span class="toolbar-divider"></span>${action('redo', 'Повторить', icon('undo2', true))}</div><span class="toolbar-divider"></span>${action('keyboard', 'Скрыть клавиатуру', icon('keyboard'))}</div>
<script>window.__DOOMPILE_DOCUMENT__=${escapeScript(content)};window.__DOOMPILE_DOCUMENT_TOKEN__=${escapeScript(documentToken)};window.__DOOMPILE_DARK__=${dark};window.__DOOMPILE_AUTOFOCUS__=${autoFocus};window.__DOOMPILE_READONLY__=${readOnly};window.__DOOMPILE_OPTIONS__=${escapeScript(options)};</script><script>${editorScript.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
}
