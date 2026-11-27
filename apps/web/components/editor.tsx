'use client';
import { useEffect, useMemo, useRef } from 'react';
import { editorDocument } from '../../../packages/editor/src/document';
import type { EditorProps } from '../../../packages/app/src/Workspace';

export function RichEditor({ note, dark, autoFocus, onChange }: EditorProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const current = useRef({ note, onChange });
  current.current = { note, onChange };
  const html = useMemo(() => editorDocument(current.current.note.content, dark, autoFocus), [note.id, dark]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'change' || event.data.content?.type !== 'doc') return;
      current.current.onChange(event.data.content);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  return <iframe ref={frame} title="Редактор заметки" srcDoc={html} sandbox="allow-scripts" className="rich-editor" />;
}
