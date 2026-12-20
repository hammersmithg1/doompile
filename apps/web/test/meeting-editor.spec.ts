import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { editorBundle } from './editor-bundle';

const meetingId = '00000000-0000-4000-8000-000000000001';
const voiceId = '00000000-0000-4000-8000-000000000002';
const voiceAudioId = '00000000-0000-4000-8000-000000000003';
const linkedNoteId = '00000000-0000-4000-8000-000000000004';
let harness: string;

// Exercise the real shared editor and React iframe host. This isolated fixture
// supplies recording state, not a microphone or a claim of audio capture.
test.beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        import React, {useRef, useState} from 'react';
        import {createRoot} from 'react-dom/client';
        import {RichEditor} from './apps/web/components/editor';
        const query = new URLSearchParams(location.search);
        const startedAt = '2026-11-29T12:30:00.000Z';
        const initial = {type:'doc',attrs:{editorVersion:2},content:query.has('empty')?[{type:'paragraph'}]:[
          {type:'heading',attrs:{level:1},content:[{type:'text',text:'Встречи'}]},
          {type:'meeting',attrs:{id:'${meetingId}',title:'План команды',startedAt,audioId:null,durationMs:0,status:query.has('interrupted')?'interrupted':'ready'},content:[{type:'paragraph',content:[{type:'text',text:'Обсудить релиз.'}]}]},
          {type:'audio',attrs:{id:'${voiceId}',audioId:'${voiceAudioId}',startedAt,durationMs:64000}},
          {type:'meetingLink',attrs:{noteId:'${linkedNoteId}',title:'Встреча с редакцией',startedAt,durationMs:3665000}},
          {type:'paragraph'}
        ]};
        function Harness(){
          const [content,setContent]=useState(initial);
          const [mediaState,setMediaState]=useState({});
          const [active,setActive]=useState(true);
          const actions=useRef([]), changes=useRef(0);
          window.meetingHarness={document:()=>content,actions:()=>actions.current,changes:()=>changes.current,state:setMediaState,active:setActive};
          return <RichEditor note={{id:'00000000-0000-4000-8000-000000000009',title:'',preview:'',content,createdAt:startedAt,updatedAt:startedAt,revision:0,deletedAt:null}}
            dark={query.has('dark')} autoFocus={false} active={active} readOnly={query.has('readonly')}
            mediaState={mediaState} onMediaAction={action=>actions.current.push(action)} onChange={value=>{changes.current++;setContent(value)}} />;
        }
        createRoot(document.getElementById('root')).render(<Harness/>);
      `,
      resolveDir: process.cwd(), loader: 'tsx',
    },
    ...editorBundle,
  });
  harness = result.outputFiles[0].text;
});

type MediaHarness = {
  document: () => { content: Array<{type: string; attrs?: Record<string, unknown>}> };
  actions: () => unknown[];
  changes: () => number;
  state: (value: unknown) => void;
  active: (value: boolean) => void;
};

async function open(page: Page, query = '') {
  await page.route('https://meeting-editor.test/**', route => route.fulfill(route.request().url().endsWith('harness.js')
    ? { contentType: 'text/javascript', body: harness }
    : { contentType: 'text/html', body: '<meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;width:100%;height:100%;background:#161617}iframe{display:block;width:100%;height:100%;border:0}</style><div id="root"></div><script src="/harness.js"></script>' }));
  await page.goto(`https://meeting-editor.test/${query}`);
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('.tiptap')).toBeVisible();
  expect(await frame.locator('html').evaluate(root => ({width:innerWidth,content:root.scrollWidth}))).toEqual({width:page.viewportSize()!.width,content:page.viewportSize()!.width});
  return frame;
}
const content = (page: Page) => page.evaluate(() => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.document());
const actions = (page: Page) => page.evaluate(() => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.actions());

test('meeting slash command creates an editable block with its own identity', async ({ page }, info) => {
  const frame = await open(page, '?empty');
  const editor = frame.getByRole('textbox', { name: 'Текст заметки', exact: true });
  await editor.click();
  await page.keyboard.insertText('/встреча');
  await expect(frame.getByRole('menuitem', { name: 'Встреча', exact: true })).toBeVisible();
  await editor.press('Enter');
  const meeting = frame.locator('.meeting-card');
  await expect(meeting).toHaveCount(1);
  const originalHTML = await page.locator('iframe').getAttribute('srcdoc');
  const title = frame.getByRole('textbox', { name: 'Название встречи', exact: true });
  await title.fill('План созвона');
  const body = meeting.locator('.meeting-notes p').first();
  await body.click();
  await page.keyboard.insertText('Договорились проверить запись.');
  await expect(body).toHaveText('Договорились проверить запись.');
  await expect.poll(async () => (await content(page)).content.find(node => node.type === 'meeting')?.attrs?.title).toBe('План созвона');
  await expect(page.locator('iframe')).toHaveAttribute('srcdoc', originalHTML!);
  await frame.getByRole('button', { name: 'Блок: План созвона', exact: true }).click();
  await frame.getByRole('menuitem', { name: 'Дублировать блок', exact: true }).click();
  await expect(frame.locator('.meeting-card')).toHaveCount(2);
  const ids = (await content(page)).content.filter(node => node.type === 'meeting').map(node => node.attrs?.id);
  expect(new Set(ids).size).toBe(2);
  expect(ids.every(id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id))).toBe(true);
  await page.screenshot({ path: info.outputPath('meeting-notes-light.png') });
});

test('meeting title wraps above the date beside a running timer, and Enter goes into notes', async ({page}, info) => {
  const frame = await open(page, '?dark');
  const title = frame.getByRole('textbox', {name:'Название встречи', exact:true});
  await title.fill('Планирование\nнедели');
  await expect(title).toHaveValue('Планирование недели');
  await page.evaluate(({meetingId}) => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.state({recording:{id:meetingId,meetingId,status:'recording',durationMs:3665000}}), {meetingId});
  await expect(frame.locator('.meeting-timer')).toHaveText('1:01:05');
  for (const width of [390, 320, 840]) {
    await page.setViewportSize({width, height:640});
    await expect.poll(() => title.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
      el.scrollHeight <= el.clientHeight + 1 &&
      el.getBoundingClientRect().right <= el.parentElement!.querySelector('.meeting-record')!.getBoundingClientRect().left)).toBe(true);
    await expect.poll(() => frame.locator('.meeting-card .meeting-date').evaluate(el =>
      el.scrollWidth <= el.clientWidth + 1 &&
      el.getBoundingClientRect().right < el.parentElement!.querySelector('.meeting-timer')!.getBoundingClientRect().left)).toBe(true);
    await page.screenshot({path: info.outputPath('meeting-title-' + width + '.png')});
  }
  await title.press('Enter');
  await expect(frame.getByRole('textbox', {name:'Текст заметки', exact:true})).toBeFocused();
  await page.keyboard.insertText('Начало. ');
  await expect(frame.locator('.meeting-notes p')).toHaveText('Начало. Обсудить релиз.');
  await expect(title).toHaveValue('Планирование недели');
});

test('interrupted meeting explains what was kept without crowding the title', async ({ page }, info) => {
  const frame = await open(page, '?dark&interrupted');
  const message = 'Запись прервана · сохранена доступная часть';
  const visible = frame.getByRole('status').filter({ hasText: message });
  await expect(visible).toHaveCount(1);
  const card = frame.getByRole('group', { name: 'Встреча', exact: true });
  const notice = card.getByRole('status');
  await expect(notice).toHaveText(message);
  await expect(notice).toBeVisible();
  await expect(card.locator('.meeting-header')).not.toContainText(/прерв/i);
  await expect(frame.locator('.meeting-notes')).toHaveText('Обсудить релиз.');
  const available = await notice.evaluate(el => el.scrollWidth <= el.clientWidth && el.clientHeight > 15);
  expect(available).toBe(true);
  await page.screenshot({path: info.outputPath('meeting-interrupted-dark.png')});
});

test('a denied meeting start does not claim the next voice playback error', async ({ page }, info) => {
  const frame = await open(page);
  await frame.getByRole('button', { name: 'Записать встречу', exact: true }).click();
  await expect.poll(() => actions(page)).toEqual([{ type: 'meeting-record', meetingId, action: 'start' }]);
  await page.evaluate(() => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.state({recordingStartFailed:true}));
  // Wait for the iframe to receive the state before triggering the next action.
  await expect.poll(() => frame.locator('.meeting-card').evaluate(() =>
    (window as unknown as {__DOOMPILE_MEDIA_STATE__?: {recordingStartFailed?: boolean}}).__DOOMPILE_MEDIA_STATE__?.recordingStartFailed,
  )).toBe(true);
  await frame.getByRole('button', { name: 'Воспроизвести голосовое сообщение', exact: true }).click();
  await expect.poll(async () => (await actions(page)).at(-1)).toEqual({ type: 'audio-playback', audioId: voiceAudioId, action: 'play' });
  const message = 'Не удалось воспроизвести аудио.';
  await page.evaluate(error => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.state({error}), message);
  await expect(frame.locator('.audio-card .media-error:visible')).toHaveText(message);
  await expect(frame.locator('.meeting-card .media-error:visible')).toHaveCount(0);
  await page.screenshot({path: info.outputPath('voice-only-playback-error.png')});
});

test('recording and playback state preserves notes and never writes transient status', async ({ page }, info) => {
  const frame = await open(page, '?dark');
  await frame.getByRole('button', { name: 'Записать встречу', exact: true }).click();
  await expect.poll(() => actions(page)).toEqual([{ type: 'meeting-record', meetingId, action: 'start' }]);
  const before = await content(page);
  const originalHTML = await page.locator('iframe').getAttribute('srcdoc');
  await page.evaluate(({meetingId}) => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.state({recording:{id:meetingId,meetingId,status:'recording',durationMs:65000}}), {meetingId});
  await expect(frame.locator('.meeting-timer')).toHaveText('1:05');
  await expect(frame.getByRole('button', { name: 'Завершить запись встречи', exact: true })).toBeVisible();
  await expect(frame.getByRole('button', { name: 'Воспроизвести голосовое сообщение', exact: true })).toBeDisabled();
  expect(await content(page)).toEqual(before);
  await expect(page.locator('iframe')).toHaveAttribute('srcdoc', originalHTML!);
  const body = frame.locator('.meeting-notes p');
  await body.click();
  await body.press('End');
  await page.keyboard.insertText(' И сохранить договорённости.');
  await expect(body).toHaveText('Обсудить релиз. И сохранить договорённости.');
  await frame.getByRole('button', { name: 'Завершить запись встречи', exact: true }).click();
  await expect.poll(() => actions(page)).toContainEqual({ type: 'meeting-record', meetingId, action: 'stop' });
  await page.screenshot({ path: info.outputPath('meeting-recording-dark.png') });
  await page.evaluate(() => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.state({}));
  await expect(frame.getByRole('button', { name: 'Воспроизвести голосовое сообщение', exact: true })).toBeEnabled();
  const changes = await page.evaluate(() => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.changes());
  await frame.getByRole('button', { name: 'Воспроизвести голосовое сообщение', exact: true }).click();
  await expect.poll(() => actions(page)).toContainEqual({type:'audio-playback',audioId:voiceAudioId,action:'play'});
  await page.evaluate(({voiceAudioId}) => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.state({playback:{id:voiceAudioId,status:'playing',durationMs:64000,positionMs:12000}}), {voiceAudioId});
  await expect(frame.getByRole('button', { name: 'Приостановить голосовое сообщение', exact: true })).toBeVisible();
  const slider = frame.getByRole('slider', { name: 'Позиция в записи' });
  await expect(slider).toHaveAttribute('aria-valuenow', '12000');
  await slider.press('ArrowRight');
  await expect.poll(() => actions(page)).toContainEqual({type:'audio-playback',audioId:voiceAudioId,action:'seek',positionMs:17000});
  await slider.click();
  await expect.poll(async () => {
    const last = (await actions(page)).at(-1) as {action: string; positionMs: number};
    return last.action === 'seek' && Math.abs(last.positionMs - 32000) < 1200;
  }).toBe(true);
  await page.screenshot({path: info.outputPath('meeting-voice-seek.png')});
  await page.evaluate(({voiceAudioId}) => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.state({playback:{id:voiceAudioId,status:'playing',durationMs:64000,positionMs:32000}}), {voiceAudioId});
  await expect(frame.locator('.audio-card .audio-duration')).toHaveText('0:32 / 1:04');
  expect(await page.evaluate(() => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.changes())).toBe(changes);
  await frame.getByRole('button', { name: 'Приостановить голосовое сообщение', exact: true }).click();
  await expect.poll(() => actions(page)).toContainEqual({type:'audio-playback',audioId:voiceAudioId,action:'pause'});
});

test('history permits playback and note links while disabling recording and edits', async ({ page }, info) => {
  const frame = await open(page, '?readonly&dark');
  await expect(frame.locator('.tiptap')).toHaveAttribute('contenteditable', 'false');
  await expect(frame.getByRole('textbox', { name: 'Название встречи', exact: true })).toHaveAttribute('readonly', '');
  await expect(frame.getByRole('button', { name: 'Записать встречу', exact: true })).toHaveCount(0);
  await frame.getByRole('button', { name: 'Воспроизвести голосовое сообщение', exact: true }).click();
  await expect.poll(() => actions(page)).toEqual([{type:'audio-playback',audioId:voiceAudioId,action:'play'}]);
  await frame.getByRole('button', { name: 'Открыть заметку встречи', exact: true }).click();
  await expect.poll(() => actions(page)).toContainEqual({type:'note-open',noteId:linkedNoteId});
  expect(await page.evaluate(() => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.changes())).toBe(0);
  await page.screenshot({ path: info.outputPath('meeting-history-dark.png') });
});

test('meeting links reflect live titles and missing notes without changing cached history', async ({ page }, info) => {
  const frame = await open(page, '?readonly&dark');
  const before = await content(page);
  const originalHTML = await page.locator('iframe').getAttribute('srcdoc');
  await page.evaluate(({linkedNoteId}) => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.state({noteLinks:{[linkedNoteId]:{title:'План редакции после встречи',available:true}}}), {linkedNoteId});
  await expect(frame.locator('.meeting-link-copy strong')).toHaveText('План редакции после встречи');
  await frame.getByRole('button', { name: 'Открыть заметку встречи', exact: true }).click();
  await expect.poll(() => actions(page)).toEqual([{type:'note-open',noteId:linkedNoteId}]);
  await page.evaluate(({linkedNoteId}) => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.state({noteLinks:{[linkedNoteId]:{title:'План редакции после встречи',available:false}}}), {linkedNoteId});
  await expect(frame.getByRole('button', { name: 'Открыть заметку встречи', exact: true })).toBeDisabled();
  await expect(frame.locator('.meeting-link-copy small')).toHaveText('Заметка недоступна');
  await expect(frame.locator('.meeting-link-open')).toHaveCSS('opacity', '1');
  expect(await content(page)).toEqual(before);
  expect(await page.evaluate(() => (window as unknown as {meetingHarness: MediaHarness}).meetingHarness.changes())).toBe(0);
  await expect(page.locator('iframe')).toHaveAttribute('srcdoc', originalHTML!);
  await page.screenshot({path:info.outputPath('meeting-link-unavailable-dark.png')});
});

test('pasting a meeting keeps the recording but allocates a new editable identity', async ({ page }) => {
  const frame = await open(page);
  const editor = frame.locator('.tiptap');
  await editor.locator(':scope > p').last().click();
  await editor.evaluate((root, {meetingId,voiceAudioId}) => {
    const transfer = new DataTransfer();
    transfer.setData('text/html', `<section data-type="meeting" data-id="${meetingId}" data-title="Копия встречи" data-started-at="2026-11-29T12:30:00.000Z" data-audio-id="${voiceAudioId}" data-duration-ms="64000" data-status="ready"><header>Копия встречи</header><div class="meeting-notes"><p>Сохранённые заметки.</p></div></section>`);
    root.dispatchEvent(new ClipboardEvent('paste', {clipboardData:transfer,bubbles:true,cancelable:true}));
  }, {meetingId,voiceAudioId});
  await expect(frame.locator('.meeting-card')).toHaveCount(2);
  const meetings = (await content(page)).content.filter(node => node.type === 'meeting');
  expect(meetings[0].attrs?.id).toBe(meetingId);
  expect(meetings[1].attrs?.id).not.toBe(meetingId);
  expect(meetings[1].attrs?.audioId).toBe(voiceAudioId);
  expect(meetings[1].attrs?.title).toBe('Копия встречи');
});
