'use client';
import { useEffect, useRef, useState } from 'react';
import { useEditorDocument } from '../../../packages/app/src/useEditorDocument';
import type { EditorProps } from '../../../packages/app/src/Workspace';

export function RichEditor({ note, dark, autoFocus, onChange, readOnly = false, embedded = false, placeholder }: EditorProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const document = useEditorDocument(note, dark, autoFocus, onChange, readOnly, { embedded, placeholder });
  const current = useRef(document.change);
  current.current = document.change;
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'height' && typeof event.data.height === 'number' && Number.isFinite(event.data.height)) {
        setHeight(Math.max(100, Math.min(100000, event.data.height)));
      } else if (event.data?.type === 'change' && event.data.content?.type === 'doc') current.current(event.data.content);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  return <iframe ref={frame} title={readOnly ? "Версия заметки" : embedded ? "Заметка дня" : "Редактор заметки"} srcDoc={document.html} sandbox="allow-scripts" className="rich-editor" style={embedded ? { height, minHeight: 100, flex: 'none' } : undefined} />;
}
