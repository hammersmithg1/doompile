"use client";
import { useContext, useEffect, useRef, useState } from "react";
import { useDesktop } from "../../../packages/app/src/Ui";
import { WorkspaceShortcut } from "../../../packages/app/src/useDeviceActions";
import { isWebShortcut } from "../../../packages/editor/src/workspace-shortcuts";
import { OpeningText } from "../../../packages/app/src/OpeningText";
import { useEditorDocument } from "../../../packages/app/src/useEditorDocument";
import type { EditorProps } from "../../../packages/app/src/Workspace";
import { webLink } from "../../../packages/editor/src/external-links";
import type { EditorMediaAction } from "../../../packages/editor/src/media";
import { noteAction } from "../../../packages/editor/src/note-context";

function mediaAction(value: unknown): EditorMediaAction | null {
  if (!value || typeof value !== "object") return null;
  const message = value as Record<string, unknown>;
  const validId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  if (message.type === "meeting-record" && validId(message.meetingId) && (message.action === "start" || message.action === "stop")) return { type: message.type, meetingId: message.meetingId, action: message.action };
  if (message.type === "audio-playback" && validId(message.audioId) && (message.action === "play" || message.action === "pause")) return { type: message.type, audioId: message.audioId, action: message.action };
  if (message.type === "audio-playback" && validId(message.audioId) && message.action === "seek" &&
      typeof message.positionMs === "number" && Number.isFinite(message.positionMs) && message.positionMs >= 0)
    return { type: message.type, audioId: message.audioId, action: "seek", positionMs: message.positionMs };
  if (message.type === "note-open" && validId(message.noteId)) return { type: message.type, noteId: message.noteId };
  return null;
}

export function RichEditor({
  note,
  dark,
  autoFocus,
  active = true,
  onChange,
  readOnly = false,
  embedded = false,
  placeholder,
  onScrollAttempt,
  visibleViewport,
  onCaretChange,
  onCollapseDraft,
  mediaState,
  onMediaAction,
  onNoteAction,
  getCurrentDocument,
}: EditorProps) {
  const desktop = useDesktop();
  const frame = useRef<HTMLIFrameElement>(null);
  const command = useContext(WorkspaceShortcut);
  const shortcut = useRef(command);
  shortcut.current = command;
  const [height, setHeight] = useState(44);
  const document = useEditorDocument(
    note,
    dark,
    autoFocus && active,
    onChange,
    readOnly,
    {
      embedded,
      initialDesktop: desktop,
      trackCaret: embedded,
      collapseDraft: !!onCollapseDraft,
      placeholder,
      mediaEnabled: Boolean(onMediaAction),
      initialReveal: active ? mediaState?.reveal : undefined,
      initialContext: mediaState?.noteContext,
    },
    getCurrentDocument,
  );
  const liveDocument = useRef(document);
  liveDocument.current = document;
  const viewport = useRef(visibleViewport);
  viewport.current = visibleViewport;
  const caret = useRef(onCaretChange);
  caret.current = onCaretChange;
  const collapse = useRef(onCollapseDraft);
  collapse.current = onCollapseDraft;
  const updateViewport = () => {
    if (!caret.current) return;
    frame.current?.contentWindow?.postMessage({
      type: "editor-viewport",
      documentToken: liveDocument.current.documentToken,
      viewport: viewport.current ?? null,
    }, "*");
  };
  const scrollAttempt = useRef(onScrollAttempt);
  scrollAttempt.current = onScrollAttempt;
  const currentActive = useRef(active);
  currentActive.current = active;
  const currentReadOnly = useRef(readOnly);
  currentReadOnly.current = readOnly;
  const currentMediaAction = useRef(onMediaAction);
  currentMediaAction.current = onMediaAction;
  const currentNoteAction = useRef(onNoteAction);
  currentNoteAction.current = onNoteAction;
  const currentMediaState = useRef({ ...mediaState, dark, desktop });
  currentMediaState.current = { ...mediaState, dark, desktop };
  const updateActivity = () => {
    frame.current?.contentWindow?.postMessage(
      { type: "editor-activity", active: currentActive.current },
      "*",
    );
  };
  const updateMedia = () => {
    frame.current?.contentWindow?.postMessage(
      { type: "media-state", ...currentMediaState.current },
      "*",
    );
  };
  const updateDocumentPatch = () => {
    if (liveDocument.current.documentPatch) frame.current?.contentWindow?.postMessage(
      { type: "editor-document-patch", patch: liveDocument.current.documentPatch }, "*",
    );
  };
  useEffect(updateViewport, [visibleViewport, document.html]);
  useEffect(updateActivity, [active, document.html]);
  useEffect(updateMedia, [mediaState, dark, desktop, document.html]);
  useEffect(updateDocumentPatch, [document.documentPatch, document.html]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === "ready") {
        if (event.data.documentToken !== liveDocument.current.documentToken) return;
        if (!event.data.waitingForPhoto) liveDocument.current.ready();
        updateActivity(); updateMedia(); updateDocumentPatch(); updateViewport();
      }
      else if (event.data?.type === "workspace-shortcut") {
        if (currentActive.current && event.data.documentToken === liveDocument.current.documentToken &&
            window.document.activeElement === frame.current && isWebShortcut(event.data.action))
          shortcut.current?.(event.data.action);
      }
      else if (event.data?.type === "collapse-draft") {
        if (currentActive.current && event.data.documentToken === liveDocument.current.documentToken)
          collapse.current?.();
      }
      else if (event.data?.type === "caret") {
        const { documentToken, focused, top, bottom, menuTop, menuBottom, reveal } = event.data;
        if (!currentActive.current || documentToken !== liveDocument.current.documentToken ||
            typeof focused !== "boolean" || !Number.isFinite(top) || !Number.isFinite(bottom) ||
            top <= -100000 || bottom < top || bottom >= 100000) return;
        const menu = Number.isFinite(menuTop) && Number.isFinite(menuBottom) &&
          menuTop > -100000 && menuBottom >= menuTop && menuBottom < 100000;
        caret.current?.({ focused, top, bottom, reveal: reveal === true, ...(menu ? { menuTop, menuBottom } : {}) });
      }
      else if (event.data?.type === "photo-ready") {
        if (event.data.documentToken === liveDocument.current.documentToken) liveDocument.current.ready();
      }
      else if (event.data?.type === "url-open") {
        if (!currentActive.current || event.data.documentToken !== liveDocument.current.documentToken ||
            !navigator.userActivation?.isActive) return;
        const href = event.data.href;
        if (webLink(href) || (typeof href === "string" && /^mailto:[^\s<>\\?@]+@[^\s<>\\?@]+$/i.test(href)))
          window.open(href, "_blank", "noopener,noreferrer");
      }
      else if (event.data?.type === "note-action") {
        const action = noteAction(event.data, liveDocument.current.documentToken);
        if (action && currentActive.current && !currentReadOnly.current) currentNoteAction.current?.(action);
      }
      else if (mediaAction(event.data)) {
        const action = mediaAction(event.data)!;
        if (!currentActive.current || currentReadOnly.current && action.type === "meeting-record") return;
        currentMediaAction.current?.(action);
      }
      else if (
        event.data?.type === "scrollAttempt" &&
        typeof event.data.deltaY === "number" &&
        Number.isFinite(event.data.deltaY)
      ) {
        scrollAttempt.current?.(event.data.deltaY);
      } else if (
        event.data?.type === "height" &&
        event.data.documentToken === liveDocument.current.documentToken &&
        typeof event.data.height === "number" &&
        Number.isFinite(event.data.height)
      ) {
        setHeight(Math.max(44, Math.min(100000, event.data.height)));
      } else if (
        event.data?.type === "change" &&
        event.data.content?.type === "doc"
      )
        liveDocument.current.change(event.data.content, event.data);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  return (<>
    {active && document.openingContent && (
      <OpeningText
        content={document.openingContent}
        dark={dark}
        continuing={autoFocus}
        hasParent={!!mediaState?.noteContext?.parent}
        revealPath={mediaState?.reveal?.path}
        recordingId={mediaState?.recording?.meetingId}
        photos={mediaState?.photos}
        noteLinks={mediaState?.noteLinks}
      />
    )}
    <iframe
      ref={frame}
      data-note-id={note.id}
      aria-hidden={!active}
      tabIndex={active ? undefined : -1}
      onLoad={() => { updateActivity(); updateMedia(); updateDocumentPatch(); updateViewport(); }}
      title={
        embedded
          ? "Заметка дня"
          : readOnly
            ? "Версия заметки"
            : "Редактор заметки"
      }
      srcDoc={document.html}
      sandbox="allow-scripts"
      className="rich-editor"
      style={{
        position: "relative",
        // WebKit can paint a solid canvas before the frame gets its theme.
        ...(active && document.openingContent?.content?.[0]?.type === "photo" ? { opacity: 0 } : {}),
        ...(embedded ? { height, minHeight: 44, flex: "none" } : {}),
        ...(!active ? { pointerEvents: "none" } : {}),
      }}
    />
  </>);
}
