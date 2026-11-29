import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const meetingId = uuid(1), newAudio = uuid(103), previousAudio = uuid(101), oldClip = uuid(102);
let harness: string;

// Use the real React iframe host and Tiptap. Only delivery timing is controlled:
// a browser/native message can already be queued when the recorder saves audio.
test.beforeAll(async () => {
  const result = await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import React,{useRef,useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {RichEditor} from './apps/web/components/editor';
      const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
      const startedAt='2026-11-29T12:30:00.000Z';
      const clip=(id,audioId)=>({type:'audio',attrs:{id:uuid(id),audioId:uuid(audioId),startedAt,durationMs:2000}});
      const initial={type:'doc',attrs:{editorVersion:2},content:[
        {type:'meeting',attrs:{id:uuid(1),title:'План команды',audioId:uuid(101),startedAt,durationMs:1000,status:'ready'},content:[
          {type:'paragraph',content:[{type:'text',text:'Повестка.'}]},clip(2,102)
        ]},{type:'paragraph'}
      ]};
      const clone=value=>JSON.parse(JSON.stringify(value));
      function Harness(){
        const live=useRef({content:initial,resetKey:0});
        const [context,setContext]=useState(live.current);
        const publish=value=>{live.current=value;setContext(value)};
        window.mergeHarness={
          context:()=>clone(live.current),
          attach:()=>{const content=clone(live.current.content),meeting=content.content[0];meeting.content.push(clip(3,101));meeting.attrs={...meeting.attrs,audioId:uuid(103),durationMs:3000};publish({...live.current,content})},
          restore:()=>{const content=clone(initial);publish({content,resetKey:live.current.resetKey+1})},
          // Restore metadata alone can resemble another attachment. The explicit
          // epoch still must replace the document and invalidate queued events.
          restoreMedia:queued=>{const content=clone(live.current.content),meeting=content.content[0];meeting.content.push(clip(4,103));meeting.attrs.audioId=uuid(104);publish({content,resetKey:live.current.resetKey+1});
            // Deliver an already-queued real payload before React can render
            // the changed props. Only the synchronous Restore epoch sees it.
            if(queued)window.dispatchEvent(new MessageEvent('message',{data:queued,source:document.querySelector('iframe').contentWindow}));
          },
          removed:()=>publish({...live.current,content:undefined}),
        };
        const content=context.content??initial;
        return <RichEditor note={{id:uuid(9),title:'',preview:'',content,createdAt:startedAt,updatedAt:startedAt,revision:0,deletedAt:null}}
          dark={true} autoFocus={false} getCurrentDocument={()=>live.current.content?live.current:undefined}
          onMediaAction={()=>{}} onChange={content=>publish({...live.current,content})}/>;
      }
      createRoot(document.getElementById('root')).render(<Harness/>);
    ` },
    bundle:true,write:false,platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
  });
  harness=result.outputFiles[0].text;
});

type Harness = {
  context:()=>{content?:{content:Array<{type:string;attrs?:Record<string,unknown>;content?:unknown[]}>};resetKey:number};
  attach:()=>void;restore:()=>void;restoreMedia:(queued?:unknown)=>void;removed:()=>void;
};
type QueueWindow = Window & { queuedChanges?: unknown[]; heldPatches?: unknown[]; holdPatches?: boolean; ReactNativeWebView?: {postMessage:(value:string)=>void} };
const context = (page:Page) => page.evaluate(()=>(window as unknown as {mergeHarness:Harness}).mergeHarness.context());
async function open(page:Page) {
  await page.route('https://editor-merge.test/**',route=>route.fulfill(route.request().url().endsWith('harness.js')
    ? {contentType:'text/javascript',body:harness}
    : {contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;width:100%;height:100%;background:#161617}iframe{display:block;width:100%;height:100%;border:0}</style><div id="root"></div><script src="/harness.js"></script>'}));
  await page.goto('https://editor-merge.test/');
  const element=page.locator('iframe');
  const frame=element.contentFrame();
  await expect(frame.locator('.meeting-card')).toBeVisible();
  // A bridge stub only delays genuine editor messages; their content/token/
  // sequence/revision are emitted by the production editor bundle.
  await frame.locator('html').evaluate(()=>{
    const target=window as QueueWindow;
    target.queuedChanges=[]; target.heldPatches=[]; target.holdPatches=true;
    target.ReactNativeWebView={postMessage:value=>{const message=JSON.parse(value);if(message.type==='change')target.queuedChanges!.push(message);else window.parent.postMessage(message,'*')}};
    window.addEventListener('message',event=>{
      if(event.data?.type==='editor-document-patch'&&target.holdPatches){target.heldPatches!.push(event.data.patch);event.stopImmediatePropagation()}
    },true);
  });
  return {element,frame,body:frame.locator('.meeting-notes p').first()};
}
async function queueLength(page:Page) {
  return page.frameLocator('iframe').locator('html').evaluate(()=>(window as QueueWindow).queuedChanges!.length);
}
async function flushLatest(page:Page) {
  return page.frameLocator('iframe').locator('html').evaluate(()=>{
    const messages=(window as QueueWindow).queuedChanges!;
    const message=messages[messages.length-1];window.parent.postMessage(message,'*');return message;
  });
}
async function allowPatches(page:Page) {
  const held=await page.frameLocator('iframe').locator('html').evaluate(()=>{
    const target=window as QueueWindow;target.holdPatches=false;delete target.ReactNativeWebView;return target.heldPatches!;
  });
  await page.locator('iframe').evaluate((element,patches)=>{
    for(const patch of patches)(element as HTMLIFrameElement).contentWindow!.postMessage({type:'editor-document-patch',patch},'*');
  },held);
}

test('queued manual text and new plus previous audio survive without replacing the editor; explicit deletion stays deleted', async({page},info)=>{
  const {element,frame,body}=await open(page);
  const html=await element.getAttribute('srcdoc');
  await body.click();await body.press('End');await page.keyboard.insertText(' Первое.');
  await expect.poll(()=>queueLength(page)).toBeGreaterThan(0);
  await page.evaluate(()=>(window as unknown as {mergeHarness:Harness}).mergeHarness.attach());
  await expect.poll(async()=>(await context(page)).content!.content[0].attrs!.audioId).toBe(newAudio);
  await expect.poll(()=>frame.locator('html').evaluate(()=>(window as QueueWindow).heldPatches!.length)).toBeGreaterThan(0);
  await flushLatest(page);
  await expect.poll(async()=>JSON.stringify((await context(page)).content)).toContain('Первое.');
  await page.keyboard.insertText(' Последнее.');await flushLatest(page);
  await expect.poll(async()=>JSON.stringify((await context(page)).content)).toContain('Первое. Последнее.');
  for(const id of[newAudio,previousAudio,oldClip]) expect(JSON.stringify((await context(page)).content)).toContain(id);
  await expect(element).toHaveAttribute('srcdoc',html!);
  await allowPatches(page);
  await expect(frame.locator('.meeting-card .audio-card')).toHaveCount(2);
  await expect(body).toHaveText('Повестка. Первое. Последнее.');
  await expect.poll(()=>body.evaluate(node=>{const s=getSelection();return Boolean(s?.isCollapsed&&node.contains(s.anchorNode)&&s.anchorOffset===s.anchorNode?.textContent?.length)})).toBe(true);
  await page.keyboard.insertText(' Каретка.');
  await expect.poll(async()=>JSON.stringify((await context(page)).content)).toContain('Последнее. Каретка.');
  await expect(element).toHaveAttribute('srcdoc',html!);
  await page.screenshot({path:info.outputPath('queued-text-attached-audio.png')});
  await body.press('Control+z');
  // Metadata was excluded from text undo: all immutable audio references stay.
  await expect(body).not.toContainText('Каретка.');
  await expect.poll(async()=>JSON.stringify((await context(page)).content)).not.toContain('Каретка.');
  await expect.poll(async()=>(await context(page)).content!.content[0].attrs!.audioId).toBe(newAudio);
  for(const id of[newAudio,previousAudio,oldClip]) expect(JSON.stringify((await context(page)).content)).toContain(id);
  await frame.getByRole('button',{name:'Блок: План команды',exact:true}).click();
  await frame.getByRole('menuitem',{name:'Удалить блок',exact:true}).click();
  await expect(frame.locator('.meeting-card')).toHaveCount(0);
  await expect.poll(async()=>(await context(page)).content!.content.some(node=>node.type==='meeting')).toBe(false);
  // Re-delivering the same patch cannot resurrect an intentionally removed node.
  await allowPatches(page);
  await expect(frame.locator('.meeting-card')).toHaveCount(0);
});

test('explicit metadata Restore and return to initial content reject queued old text and stale patches', async({page},info)=>{
  const {element,frame,body}=await open(page);
  await page.evaluate(()=>(window as unknown as {mergeHarness:Harness}).mergeHarness.attach());
  await allowPatches(page);
  await expect(frame.locator('.meeting-card .audio-card')).toHaveCount(2);
  await frame.locator('html').evaluate(()=>{
    const target=window as QueueWindow;target.queuedChanges=[];
    target.ReactNativeWebView={postMessage:value=>{const message=JSON.parse(value);if(message.type==='change')target.queuedChanges!.push(message);else window.parent.postMessage(message,'*')}};
  });
  await body.click();await body.press('End');await page.keyboard.insertText(' Устаревший текст.');
  await expect.poll(()=>queueLength(page)).toBeGreaterThan(0);
  const oldMessage=await frame.locator('html').evaluate(()=>(window as QueueWindow).queuedChanges!.at(-1));
  const oldPatch=await frame.locator('html').evaluate(()=>(window as QueueWindow).heldPatches!.at(-1));
  const beforeRestore=await element.getAttribute('srcdoc');
  await page.evaluate(message=>(window as unknown as {mergeHarness:Harness}).mergeHarness.restoreMedia(message),oldMessage);
  await expect(element).not.toHaveAttribute('srcdoc',beforeRestore!);
  await expect(body).toHaveText('Повестка.');
  const restored=await context(page);
  // WindowProxy identity survives iframe navigation. Re-send an actual old
  // payload from the new document to prove generation checks reject it.
  await frame.locator('html').evaluate((_,message)=>window.parent.postMessage(message,'*'),oldMessage);
  await element.evaluate((node,patch)=>(node as HTMLIFrameElement).contentWindow!.postMessage({type:'editor-document-patch',patch},'*'),oldPatch);
  await page.waitForTimeout(100);
  expect(await context(page)).toEqual(restored);
  await page.evaluate(()=>(window as unknown as {mergeHarness:Harness}).mergeHarness.restore());
  await expect(frame.locator('.meeting-card .audio-card')).toHaveCount(1);
  await expect(body).toHaveText('Повестка.');
  const initialRestored=await context(page);
  await frame.locator('html').evaluate((_,message)=>window.parent.postMessage(message,'*'),oldMessage);
  await page.waitForTimeout(100);
  expect(await context(page)).toEqual(initialRestored);
  await page.screenshot({path:info.outputPath('explicit-restore-retains-snapshot.png')});
});

test('a late change cannot recreate a note deleted before the React update',async({page})=>{
  const {frame,body}=await open(page);
  await body.click();await body.press('End');await page.keyboard.insertText(' Позднее.');
  await expect.poll(()=>queueLength(page)).toBeGreaterThan(0);
  await page.evaluate(()=>(window as unknown as {mergeHarness:Harness}).mergeHarness.removed());
  await flushLatest(page);
  await page.waitForTimeout(100);
  expect((await context(page)).content).toBeUndefined();
  await expect(frame.locator('.meeting-card')).toBeVisible();
});
