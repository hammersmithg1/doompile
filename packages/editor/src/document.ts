import { editorScript, editorCSS } from '../dist/bundle.generated';
import type { JSONContent } from '@tiptap/core';

const escapeScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const tool = (command: string, label: string, glyph: string) => `<button type="button" data-command="${command}" aria-label="${label}" title="${label}">${glyph}</button>`;
export function editorDocument(content: JSONContent, dark: boolean, autoFocus = false, readOnly = false): string {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>${editorCSS}</style></head><body>
<div class="editor-scroll"><div class="editor-stage"><div id="editor"></div><div id="block-handles" aria-label="Блоки документа"></div></div></div>
<div id="selection-tools" class="selection-tools floating" hidden><div role="toolbar" aria-label="Форматирование выделения">${tool('bold', 'Жирный', '<b>B</b>')}${tool('italic', 'Курсив', '<i>I</i>')}${tool('underline', 'Подчёркнутый', '<u>U</u>')}${tool('strike', 'Зачёркнутый', '<s>S</s>')}${tool('code', 'Код', '&lt;/&gt;')}${tool('link', 'Ссылка', '↗')}</div>
<div id="link-form" role="group" aria-label="Редактирование ссылки" hidden><label for="link-url">Адрес ссылки</label><div class="link-fields"><input id="link-url" type="text" inputmode="url" autocomplete="off" placeholder="https://" aria-label="Адрес ссылки"><button type="button" id="apply-link" aria-label="Применить ссылку">↵</button><button type="button" id="unlink" aria-label="Убрать ссылку">×</button></div><span id="link-error" role="alert" hidden>Введи адрес https://, http:// или mailto:</span></div></div>
<div id="block-menu" class="block-menu floating" role="menu" aria-label="Команды блока" hidden><div class="menu-heading">Тип блока <span>↑↓ · Enter</span></div><div id="block-options"></div><div class="menu-footer">/ — команды · Tab — отступ</div></div>
<div id="indent-feedback" role="status" aria-live="polite" hidden></div>
<script>window.__DOOMPILE_DOCUMENT__=${escapeScript(content)};window.__DOOMPILE_DARK__=${dark};window.__DOOMPILE_AUTOFOCUS__=${autoFocus};window.__DOOMPILE_READONLY__=${readOnly};</script><script>${editorScript.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;
}
