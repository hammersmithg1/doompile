'use client';
import { useEffect, useRef } from 'react';
import { useEditorDocument } from '../../../packages/app/src/useEditorDocument';
import type { EditorProps } from '../../../packages/app/src/Workspace';

export function RichEditor({ note, dark, autoFocus, onChange, readOnly = false }: EditorProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const document = useEditorDocument(note, dark, autoFocus, onChange, readOnly);
  const current = useRef(document.change);
  current.current = document.change;
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'change' || event.data.content?.type !== 'doc') return;
      current.current(event.data.content);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  return <iframe ref={frame} title={readOnly ? "Версия заметки" : "Редактор заметки"} srcDoc={document.html} sandbox="allow-scripts" className="rich-editor" />;
}
