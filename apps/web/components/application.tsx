'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Workspace } from '../../../packages/app/src/Workspace';
import { NotesRepository } from '../../../packages/app/src/repository';
import { apiRemote } from '../../../packages/app/src/remote';
import { AuthScreen } from '../../../packages/app/src/AuthScreen';
import { Icon } from '../../../packages/app/src/Ui';
import { appColors, useAppColorScheme } from '../../../packages/app/src/theme';
import { Transfers } from "./transfers";
import { RichEditor } from './editor';
import { browserStorage } from '../lib/client/browser-storage';

type Session = { authenticated: boolean; user: { id: string } | null; providers: { id: string; enabled: boolean }[]; development: boolean };
const sessionKey = 'doompile:v2:validated-session';
const validUserId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
function cachedSession(): Session | null {
  try {
    const id: unknown = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
    return validUserId(id) ? { authenticated: true, user: { id }, providers: [], development: false } : null;
  } catch { return null; }
}
function cacheSession(session: Session) {
  try {
    if (session.authenticated && validUserId(session.user?.id)) sessionStorage.setItem(sessionKey, JSON.stringify(session.user.id));
    else sessionStorage.removeItem(sessionKey);
  } catch { /* Session caching is optional; note storage handles its own errors. */ }
}

export const webStorage = browserStorage;
function MacDownload() {
  const colors = appColors(useAppColorScheme() === 'dark');
  return (
    <a
      className="mac-download"
      href="/doompile/downloads/macos/latest.zip"
      style={{ color: colors.text, borderColor: colors.line, outlineColor: colors.accent }}
    >
      <Icon name="download" size={18} color="currentColor" />
      Скачать для Mac
    </a>
  );
}

function Notes({ userId, initialNoteId, onUnauthorized }: { userId: string; initialNoteId?: string; onUnauthorized: () => void }) {
  const repository = useMemo(() => new NotesRepository(webStorage, `doompile:v2:${userId}`, apiRemote('', userId, undefined, onUnauthorized)), [userId]);
  // Mobile keyboards can shrink and pan the visual viewport while leaving
  // the layout viewport unchanged. Let the feed measure the visible height.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const style = document.body.style;
    const restore = () => {
      delete document.body.dataset.visualKeyboard;
      style.removeProperty("height");
      style.removeProperty("position");
      style.removeProperty("top");
    };
    const resize = () => {
      if (viewport.scale !== 1 || viewport.height <= 0 ||
          (viewport.height >= window.innerHeight - 1 && viewport.offsetTop < 1)) return restore();
      document.body.dataset.visualKeyboard = "true";
      style.height = Math.round(viewport.height) + "px";
      style.position = "relative";
      style.top = Math.round(viewport.offsetTop) + "px";
    };
    resize();
    window.addEventListener("resize", resize);
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      window.removeEventListener("resize", resize);
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
      restore();
    };
  }, []);
  useEffect(() => {
    const sync = () => { void repository.sync(); };
    window.addEventListener('online', sync); window.addEventListener('focus', sync);
    return () => { window.removeEventListener('online', sync); window.removeEventListener('focus', sync); };
  }, [repository]);
  return <Workspace key={repository.key} repository={repository} synced renderTransfers={props => <Transfers {...props} repository={repository} userId={userId} />} recordingEnvironment={{ userId, apiOrigin: '' }} initialNoteId={initialNoteId} brandImageSource={{ uri: '/brand/app-192.png' }} renderEditor={props => <RichEditor key={props.note.id} {...props} />} />;
}
export function Application({ initialNoteId }: { initialNoteId?: string }) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const validation = useRef(0);
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      const request = ++validation.current;
      try {
        const response = await fetch('/api/session', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error('session');
        const data = await response.json() as Session;
        if (!data || typeof data.authenticated !== 'boolean' || !Array.isArray(data.providers) || (data.authenticated && !validUserId(data.user?.id))) throw new Error('session');
        if (!alive || request !== validation.current) return;
        cacheSession(data);
        setSession(data); setError(null);
      } catch {
        if (!alive || request !== validation.current) return;
        // Only this previously authenticated tab can reopen its local account
        // offline. A network/server failure while online does not grant access.
        const cached = navigator.onLine === false ? cachedSession() : null;
        if (cached) { setSession(cached); setError(null); }
        else setError('Не удалось подключиться. Проверь интернет и попробуй ещё раз.');
      }
    };
    void refresh();
    const online = () => { void refresh(); };
    const focus = () => { if (navigator.onLine) void refresh(); };
    window.addEventListener('online', online); window.addEventListener('focus', focus);
    return () => { alive = false; window.removeEventListener('online', online); window.removeEventListener('focus', focus); };
  }, [attempt]);
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let alive = true;
    let observer: PerformanceObserver | undefined;
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(() => navigator.serviceWorker.ready).then(registration => {
      if (!alive) return;
      const seed = (entries: PerformanceEntry[]) => {
        const urls = entries.map(entry => entry.name).filter(value => {
          const url = new URL(value);
          return url.origin === location.origin && (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/brand/'));
        });
        if (urls.length) registration.active?.postMessage({ type: 'CACHE_SHELL_ASSETS', urls });
      };
      seed(performance.getEntriesByType('resource'));
      // Account loading and editor mounting can request additional chunks before
      // this first tab is controlled by the newly installed worker.
      if ('PerformanceObserver' in window) {
        observer = new PerformanceObserver(list => seed(list.getEntries()));
        observer.observe({ type: 'resource', buffered: true });
      }
    }).catch(() => {});
    return () => { alive = false; observer?.disconnect(); };
  }, []);
  const noteId = initialNoteId || (typeof window !== 'undefined' ? /^\/notes\/([0-9a-f-]{36})$/i.exec(window.location.pathname)?.[1] : undefined);
  if (session?.authenticated && session.user) {
    const id = session.user.id;
    return <Notes key={id} userId={id} initialNoteId={noteId} onUnauthorized={() => {
      if (cachedSession()?.user?.id === id) { try { sessionStorage.removeItem(sessionKey); } catch {} }
      setSession(current => current?.user?.id === id ? null : current);
      setAttempt(value => value + 1);
    }} />;
  }
  const returnTo = typeof window === 'undefined' ? '/' : window.location.pathname + window.location.search;
  const actions = (session?.providers || []).filter(p => p.enabled).map(p => ({ label: p.id === 'yandex' ? 'Войти через Яндекс' : 'Войти через Google', onPress: () => { location.href = `/api/auth/${p.id}?returnTo=${encodeURIComponent(returnTo)}`; } }));
  if (session?.development) actions.push({ label: 'Войти для проверки', onPress: () => { void fetch('/api/auth/development', { method: 'POST' }).then(() => { location.reload(); }); } });
  return (
    <AuthScreen
      actions={actions}
      loading={!session && !error}
      error={error || (session && !actions.length ? 'Вход пока не настроен на сервере.' : null)}
      onRetry={() => setAttempt(x => x + 1)}
      brandImageSource={{ uri: '/brand/app-192.png' }}
      footer={session && !noteId ? <MacDownload /> : null}
    />
  );
}
