import { Node, Extension, type Editor } from "@tiptap/core";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import { attachmentSize, validAttachment, type Attachment } from "./attachments";
import { browserFiles } from "./browser-files";
import { editorIcon } from "./icons";
import { mediaBlockId } from "./media";
import type { NoteAction } from "./note-context";
import "./bridge";

type Send = (action: NoteAction) => void;

function fileAttrs(dom: HTMLElement) {
  return { fileId: dom.dataset.fileId, name: dom.dataset.name, size: Number(dom.dataset.size) };
}
export function attachmentBlock(send: Send) {
  return Node.create({
    name: "attachment", group: "block", atom: true, selectable: true, draggable: false,
    addAttributes: () => ({
      fileId: { default: null, rendered: false }, name: { default: "", rendered: false },
      size: { default: 0, rendered: false },
    }),
    parseHTML: () => [{
      tag: "div[data-file-id]",
      getAttrs: node => validAttachment(fileAttrs(node)) ? fileAttrs(node) : false,
    }],
    renderHTML: ({ node }) => ["div", {
      "data-file-id": node.attrs.fileId, "data-name": node.attrs.name, "data-size": node.attrs.size,
    }, node.attrs.name],
    addNodeView() {
      return ({ node }) => {
        const { name, size, fileId } = node.attrs;
        const dom = document.createElement("div");
        dom.className = "attachment";
        dom.contentEditable = "false";
        if (node.attrs.indent) dom.style.marginLeft = Number(node.attrs.indent) * 24 + "px";
        const open = document.createElement("button");
        open.type = "button";
        open.setAttribute("aria-label", "Скачать " + name);
        open.disabled = !!window.__DOOMPILE_READONLY__ || !!window.__DOOMPILE_OPTIONS__?.embedded;
        open.innerHTML = editorIcon("file-text");
        const label = document.createElement("span");
        label.textContent = name;
        const detail = document.createElement("small");
        detail.textContent = attachmentSize(size);
        open.append(label, detail);
        open.insertAdjacentHTML("beforeend", editorIcon("download"));
        open.onmousedown = e => e.preventDefault();
        open.onclick = () => send({ action: "download", id: fileId });
        dom.append(open);
        return { dom, stopEvent: () => true, ignoreMutation: () => true };
      };
    },
  });
}

// Keep only a mapped insertion point in the editor while local persistence
// finishes. The host replies with immutable IDs. No base64 in JSON or undo.
export function fileInput(send: Send) {
  return Extension.create({
    name: "fileInput",
    addProseMirrorPlugins() {
      return [new Plugin({
        view: view => installFileInput(this.editor, send, view.dom.closest<HTMLElement>(".editor-scroll")!),
      })];
    },
  });
}

function installFileInput(editor: Editor, send: Send, scroller: HTMLElement) {
  const anchors = new Map<string, number>();
  const applied = new Set<string>();
  const pendingImages = new Set<HTMLImageElement>();
  let photoCaret: number | undefined;
  const eventListeners = new AbortController();
  const options = { signal: eventListeners.signal, capture: true };
  // The host resolves the inserted photo by ID after the transaction.
  // Its final height can push the typing line far below the initial scroll.
  // Only follow this batch, while the user is still on the same line.
  const stopFollowing = () => {
    pendingImages.clear();
    photoCaret = undefined;
  };
  for (const event of ["pointerdown", "wheel", "touchstart", "keydown"])
    scroller.addEventListener(event, stopFollowing, options);
  scroller.addEventListener("load", event => {
    if (!(event.target instanceof HTMLImageElement) || !pendingImages.delete(event.target)) return;
    const caret = photoCaret;
    requestAnimationFrame(() => {
      if (caret === undefined || caret !== photoCaret || editor.isDestroyed || !editor.isEditable) return;
      const { selection } = editor.state;
      if (!selection.empty || selection.head !== caret) return;
      const line = editor.view.coordsAtPos(caret);
      const overflow = line.bottom + 24 - scroller.getBoundingClientRect().bottom;
      if (overflow > 0) scroller.scrollTop += overflow;
      if (!pendingImages.size) stopFollowing();
    });
  }, options);
  const error = (text: string) => {
    const warning = document.createElement("div");
    warning.className = "editor-limit";
    warning.setAttribute("role", "alert");
    warning.textContent = text;
    scroller.append(warning);
    setTimeout(() => warning.remove(), 5000);
  };
  const point = (at?: number) => {
    const { doc, selection } = editor.state;
    const pos = at === undefined ? selection.$from : doc.resolve(at);
    if (!pos.depth) return pos.pos;
    const block = pos.node(1);
    return block.type.name === "paragraph" && !block.content.size && !block.attrs.captureId ?
      pos.before(1) : pos.after(1);
  };
  const prepare = async (files: File[], at?: number) => {
    const id = mediaBlockId();
    anchors.set(id, point(at));
    try {
      const prepared = await browserFiles(files);
      if (!editor.isEditable || eventListeners.signal.aborted) { anchors.delete(id); return; }
      send({ action: "attach-files", id, files: prepared });
    } catch (reason) {
      anchors.delete(id);
      error(reason instanceof Error && !(reason instanceof DOMException) ? reason.message : "Не удалось прочитать файл.");
    }
  };
  function insert(files: Attachment[], at: number) {
    const { view, state, schema } = editor;
    const blocks = files.map(file => file.photo ?
      schema.nodes.photo.create({ photoId: file.fileId, caption: "" }) :
      schema.nodes.attachment.create(file));
    const tr = state.tr.insert(at, blocks);
    const end = at + blocks.reduce((size, node) => size + node.nodeSize, 0);
    if (!tr.doc.resolve(end).nodeAfter?.isTextblock) tr.insert(end, schema.nodes.paragraph.create());
    // If someone kept writing during the file read, keep their mapped
    // selection. Otherwise leave a usable next line below the attachment.
    const moveCaret = point() === at && state.selection.empty;
    if (moveCaret) {
      tr.setSelection(TextSelection.create(tr.doc, end + 1));
      tr.scrollIntoView();
    }
    view.dispatch(closeHistory(tr));
    view.dispatch(closeHistory(view.state.tr));
    stopFollowing();
    if (moveCaret && view.state.doc !== state.doc) {
      let pos = at;
      for (const block of blocks) {
        const dom = view.nodeDOM(pos);
        const img = block.type.name === "photo" && dom instanceof HTMLElement && dom.querySelector("img");
        if (img) pendingImages.add(img);
        pos += block.nodeSize;
      }
      if (pendingImages.size) photoCaret = end + 1;
    }
    return view.state.doc !== state.doc;
  }
  const receive = () => {
    if (!editor.isEditable) return;
    const transfers = window.__DOOMPILE_MEDIA_STATE__?.attachments ?? [];
    for (const { id, files } of transfers) {
      if (applied.has(id)) continue;
      applied.add(id);
      const at = anchors.get(id);
      anchors.delete(id);
      if (files.length && files.every(validAttachment) && !insert(files, at ?? point())) {
        error("Нет места для вложения. Попробуй разделить заметку.");
      }
      send({ action: "files-inserted", id });
    }
  };
  const reposition = ({ transaction }: { transaction: import("@tiptap/pm/state").Transaction }) => {
    for (const [id, at] of anchors) anchors.set(id, transaction.mapping.map(at));
    if (transaction.docChanged || transaction.selectionSet) stopFollowing();
  };
  editor.on("transaction", reposition);
  window.addEventListener("doompile-media-state", receive, options);
  window.addEventListener("doompile-editor-resumed", receive, options);
  scroller.addEventListener("paste", event => {
    if (!editor.isEditable) return;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    void prepare(files);
  }, options);

  const marker = document.createElement("div");
  marker.className = "attachment-drop";
  marker.textContent = "Прикрепить к заметке";
  const leave = () => marker.remove();
  for (const name of ["dragover", "drop"] as const) scroller.addEventListener(name, event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!editor.isEditable) return;
    const at = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
    if (event.type === "dragover") {
      event.dataTransfer.dropEffect = "copy";
      if (!marker.isConnected) scroller.append(marker);
      const box = editor.view.coordsAtPos(point(at));
      marker.style.top = Math.min(innerHeight - 36, Math.max(12, box.top)) + "px";
    } else {
      leave();
      const files = Array.from(event.dataTransfer.files);
      if (files.length) void prepare(files, at);
      else error("Перетащи файл или фотографию.");
    }
  }, options);
  scroller.addEventListener("dragleave", event => {
    if (!scroller.contains(event.relatedTarget as globalThis.Node | null)) leave();
  }, options);
  window.addEventListener("dragend", leave, options);
  window.addEventListener("blur", leave, options);
  return { destroy: () => { eventListeners.abort(); editor.off("transaction", reposition); leave(); } };
}
