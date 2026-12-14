"use client";
import { useEffect, useRef, useState } from "react";
import { OpeningText } from "../../../packages/app/src/OpeningText";
import { useEditorDocument } from "../../../packages/app/src/useEditorDocument";
import type { EditorProps } from "../../../packages/app/src/Workspace";
import { webLink } from "../../../packages/editor/src/external-links";
import type { EditorMediaAction } from "../../../packages/editor/src/media";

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
  mediaState,
  onMediaAction,
  getCurrentDocument,
}: EditorProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(60);
  const document = useEditorDocument(
    note,
    dark,
    autoFocus && active,
    onChange,
    readOnly,
    {
      embedded,
      placeholder,
      mediaEnabled: Boolean(onMediaAction),
      initialReveal: active ? mediaState?.reveal : undefined,
    },
    getCurrentDocument,
  );
  const liveDocument = useRef(document);
  liveDocument.current = document;
  const scrollAttempt = useRef(onScrollAttempt);
  scrollAttempt.current = onScrollAttempt;
  const currentActive = useRef(active);
  currentActive.current = active;
  const currentReadOnly = useRef(readOnly);
  currentReadOnly.current = readOnly;
  const currentMediaAction = useRef(onMediaAction);
  currentMediaAction.current = onMediaAction;
  const currentMediaState = useRef({ ...mediaState, dark });
  currentMediaState.current = { ...mediaState, dark };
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
  useEffect(updateActivity, [active, document.html]);
  useEffect(updateMedia, [mediaState, dark, document.html]);
  useEffect(updateDocumentPatch, [document.documentPatch, document.html]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === "ready") {
        if (event.data.documentToken !== liveDocument.current.documentToken) return;
        if (!event.data.waitingForPhoto) liveDocument.current.ready();
        updateActivity(); updateMedia(); updateDocumentPatch();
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
        typeof event.data.height === "number" &&
        Number.isFinite(event.data.height)
      ) {
        setHeight(Math.max(60, Math.min(100000, event.data.height)));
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
      onLoad={() => { updateActivity(); updateMedia(); updateDocumentPatch(); }}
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
        ...(embedded ? { height, minHeight: 60, flex: "none" } : {}),
        ...(!active ? { pointerEvents: "none" } : {}),
      }}
    />
  </>);
}
