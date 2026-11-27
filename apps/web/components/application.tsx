'use client';
import { useEffect, useMemo, useState } from 'react';
import { Workspace } from '../../../packages/app/src/Workspace';
import { NotesRepository } from '../../../packages/app/src/repository';
import { apiRemote } from '../../../packages/app/src/remote';
import { AuthScreen } from '../../../packages/app/src/AuthScreen';
import { RichEditor } from './editor';

type Session = { authenticated: boolean; user: { id: string }; providers: { id: string; enabled: boolean }[]; development: boolean };
export const webStorage = {
  async getItem(key: string) { return localStorage.getItem(key); },
  async setItem(key: string, value: string) { localStorage.setItem(key, value); },
};
function Notes({ userId, initialNoteId }: { userId: string; initialNoteId?: string }) {
  const repository = useMemo(() => new NotesRepository(webStorage, `doompile:v2:${userId}`, apiRemote('', userId)), [userId]);
  useEffect(() => {
    const sync = () => { void repository.sync(); };
    window.addEventListener('online', sync); window.addEventListener('focus', sync);
    return () => { window.removeEventListener('online', sync); window.removeEventListener('focus', sync); };
  }, [repository]);
  return <Workspace repository={repository} synced initialNoteId={initialNoteId} brandImageSource={{ uri: '/brand/app-192.png' }} renderEditor={props => <RichEditor key={props.note.id} {...props} />} />;
}
export function Application({ initialNoteId }: { initialNoteId?: string }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    fetch('/api/session', { cache: 'no-store', signal: AbortSignal.timeout(10000) }).then(async response => {
      if (!response.ok) throw new Error('session');
      const data = await response.json() as Session;
      if (alive) { setSession(data); setError(null); }
    }).catch(() => { if (alive) setError('Не удалось подключиться. Проверь интернет и попробуй ещё раз.'); });
    return () => { alive = false; };
  }, [attempt]);
  if (session?.authenticated && session.user) return <Notes userId={session.user.id} initialNoteId={initialNoteId} />;
  const returnTo = typeof window === 'undefined' ? '/' : window.location.pathname + window.location.search;
  const actions = (session?.providers || []).filter(p => p.enabled).map(p => ({ label: p.id === 'yandex' ? 'Войти с Яндекс' : 'Войти с Google', onPress: () => { location.href = `/api/auth/${p.id}?returnTo=${encodeURIComponent(returnTo)}`; } }));
  if (session?.development) actions.push({ label: 'Войти для проверки', onPress: () => { void fetch('/api/auth/development', { method: 'POST' }).then(() => { location.reload(); }); } });
  return <AuthScreen actions={actions} loading={!session && !error} error={error || (session && !actions.length ? 'Вход пока не настроен на сервере.' : null)} onRetry={() => setAttempt(x => x + 1)} brandImageSource={{ uri: '/brand/app-192.png' }} />;
}
