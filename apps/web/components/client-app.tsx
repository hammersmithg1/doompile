'use client';
import dynamic from 'next/dynamic';
const Application = dynamic(() => import('./application').then(m => m.Application), { ssr: false });
export default function ClientApp(props: { initialNoteId?: string }) { return <Application {...props} />; }
