import { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Linking, NativeModules, Platform, SafeAreaView, StatusBar, TurboModuleRegistry, View, useColorScheme, requireNativeComponent, type ViewProps, type NativeSyntheticEvent, type TurboModule } from 'react-native';
import type { JSONContent } from '@tiptap/core';
import { Workspace, type EditorProps, type EditorCaret } from './src/Workspace';
import { NotesRepository } from './src/repository';
import { Photos } from "./src/photos";
import { assets } from "./src/delivery";
import { readCache } from "./src/cache";
import { clearDeviceAlerts } from "./src/useDeviceActions";
import { clearSharedDestination } from "./src/useSharedInbox";
import { InboxInset } from './src/inbox-inset';
import { draftPrefix } from './src/drafts';
import type { Storage } from './src/model';
import { apiRemote } from './src/remote';
import { AuthScreen } from './src/AuthScreen';
import { OpeningDailyLine, OpeningText } from './src/OpeningText';
import { useEditorDocument } from './src/useEditorDocument';
import { backSwipeEdge } from './src/navigation';
import { noteAction } from '../editor/src/note-context';
import { appColors } from './src/theme';
import { fetchWithTimeout } from './src/network';
import type { EditorMediaAction } from './src/recording-types';
import { DetachedRecordingStatus } from './src/DetachedRecordingStatus';
import { interruptedReviewFixture } from './src/review-fixtures';

const storage = NativeModules.NotesStorage as Storage;
type Session = { token: string; user: { id: string } };
function validSession(value: unknown): value is Session {
  const session = value as Partial<Session> | null;
  return Boolean(session && typeof session.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(session.token) && typeof session.user?.id === 'string' && /^[0-9a-f-]{36}$/.test(session.user.id));
}
type NativeProps = { apiOrigin: string; reviewMode?: boolean; reviewReset?: boolean; reviewStorageKey?: string };
const reviewRecordingOwner = (key: string) => key.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0]?.toLowerCase() ?? '00000000-0000-4000-8000-000000000001';
const EditorView = requireNativeComponent<ViewProps & {
  html: string; dark: boolean; embedded: boolean; active: boolean;
  onDocumentChange: (event: NativeSyntheticEvent<{ content: string; text: string; documentToken?: string; changeSequence?: number; mediaRevision?: number }>) => void;
  onHeightChange: (event: NativeSyntheticEvent<{ height: number }>) => void;
  onScrollAttempt: (event: NativeSyntheticEvent<{ deltaY: number }>) => void;
  visibleViewport?: string;
  onCaretChange?: (event: NativeSyntheticEvent<EditorCaret>) => void;
  onDraftCollapse?: (event: NativeSyntheticEvent<{ documentToken: string }>) => void;
  mediaState?: string;
  documentPatch?: string;
  onMediaAction?: (event: NativeSyntheticEvent<{ message: string }>) => void;
}>('DPEditor');
function RichEditor({
  note,
  dark,
  autoFocus,
  active = true,
  onChange,
  readOnly = false,
  embedded = false,
  placeholder,
  onScrollAttempt,
  onCaretChange,
  onCollapseDraft,
  visibleViewport,
  mediaState,
  onMediaAction,
  onNoteAction,
  getCurrentDocument,
}: EditorProps) {
  const [height, setHeight] = useState<number>();
  const document = useEditorDocument(
    note,
    dark,
    autoFocus && active,
    onChange,
    readOnly,
    {
      embedded,
      initialDesktop: Platform.OS === "macos",
      backSwipeEdge: Platform.OS === "ios" && !embedded ? backSwipeEdge : undefined,
      placeholder,
      mediaEnabled: Boolean(onMediaAction),
      initialReveal: active ? mediaState?.reveal : undefined,
      initialContext: mediaState?.noteContext,
      trackCaret: embedded,
      collapseDraft: !!onCollapseDraft,
    },
    getCurrentDocument,
  );
  // A ready bridge doesn't mean WebKit has composited a frame. Leave a
  // bounded, noninteractive backdrop behind the opaque document until it
  // changes or closes. Never show the old text behind a replacement load.
  const firstToken = useRef(document.documentToken).current;
  const opening = active && firstToken === document.documentToken ? document.openingContent : undefined;
  const revealPath = mediaState?.reveal?.path;
  const recordingId = mediaState?.recording?.meetingId;
  const photos = mediaState?.photos;
  const noteLinks = mediaState?.noteLinks;
  const hasParent = !!mediaState?.noteContext?.parent;
  const backdrop = useMemo(() => opening ? (
    <OpeningText
      content={opening} dark={dark} continuing={autoFocus} revealPath={revealPath} hasParent={hasParent}
      recordingId={recordingId} photos={photos} noteLinks={noteLinks}
    />
  ) : null, [opening, dark, autoFocus, revealPath, recordingId, photos, noteLinks, hasParent]);
  return (
    <>
      {backdrop}
      {active && document.openingLine && firstToken === document.documentToken && (
        <OpeningDailyLine content={document.openingLine} dark={dark} placeholder={placeholder} />
      )}
      <EditorView
        style={embedded ? { height: height ?? 44, minHeight: 44 } : { flex: 1, minHeight: 0 }}
        html={document.html}
        dark={dark}
        embedded={embedded}
        active={active}
        pointerEvents={active ? 'auto' : 'none'}
        accessibilityElementsHidden={!active}
        visibleViewport={embedded ? JSON.stringify(visibleViewport ?? null) : undefined}
        mediaState={JSON.stringify({ ...mediaState, dark })}
        documentPatch={JSON.stringify(document.documentPatch ?? {})}
        onMediaAction={(event) => {
          if (!active) return;
          try {
            const message = JSON.parse(event.nativeEvent.message);
            if (message.type === 'note-action') {
              const action = noteAction(message, document.documentToken);
              if (!readOnly && action) onNoteAction?.(action);
              return;
            }
            const action = message as EditorMediaAction;
            if (readOnly && action.type === 'meeting-record') return;
            if (['meeting-record', 'audio-playback', 'note-open'].includes(action.type))
              onMediaAction?.(action);
          } catch {
            /* Ignore malformed media bridge events. */
          }
        }}
        onCaretChange={embedded ? (event) => onCaretChange?.(event.nativeEvent) : undefined}
        onDraftCollapse={onCollapseDraft ? (event) => {
          if (active && event.nativeEvent.documentToken === document.documentToken) onCollapseDraft();
        } : undefined}
        onScrollAttempt={(event) => onScrollAttempt?.(event.nativeEvent.deltaY)}
        onHeightChange={(event) => {
          const next = event.nativeEvent.height;
          if (Number.isFinite(next)) setHeight(Math.max(44, Math.min(100000, next)));
        }}
        onDocumentChange={(event) => {
          try {
            const content = JSON.parse(event.nativeEvent.content) as JSONContent;
            if (content.type !== 'doc') return;
            document.change(content, event.nativeEvent);
            if (document.openingContent && event.nativeEvent.documentToken === document.documentToken) document.ready();
          } catch {
            /* Ignore malformed bridge events. */
          }
        }}
      />
    </>
  );
}

function Notes({ apiOrigin, session, reviewMode, reviewStorageKey, onUnauthorized }: { apiOrigin: string; session: Session | null; reviewMode?: boolean; reviewStorageKey: string; onUnauthorized: () => void }) {
  const repository = useMemo(() => new NotesRepository(storage, reviewMode ? reviewStorageKey : `doompile:v2:${apiOrigin}:${session!.user.id}`, session ? apiRemote(apiOrigin, session.user.id, session.token, onUnauthorized) : undefined), [apiOrigin, session, reviewMode, reviewStorageKey]);
  const reviewAudioOwner = reviewRecordingOwner(reviewStorageKey);
  return <Workspace key={repository.key} repository={repository} synced={Boolean(session)} recordingEnvironment={{ apiOrigin, userId: session?.user.id ?? reviewAudioOwner, token: session?.token, offline: !session }} renderEditor={props => <RichEditor key={props.note.id} {...props} />} />;
}
export default function Application({ apiOrigin, reviewMode = false, reviewReset = false, reviewStorageKey = 'doompile:v2:review' }: NativeProps) {
  const loopbackPreview = reviewMode && !reviewReset &&
    (reviewStorageKey.startsWith('doompile:v2:https://preview.invalid:files:') ||
      reviewStorageKey.startsWith('doompile:v2:https://preview.invalid:agents:')) &&
    typeof NativeModules.DPAudioRecorder?.resetReviewRecordings === 'function';
  const reviewOrigin = 'http://127.0.0.1:4217';
  const dark = useColorScheme() === 'dark';
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const active = useRef(true);
  useEffect(() => {
    if (!reviewMode || !ready) return;
    // Bundled previews do not connect to Metro. Hide its separate Debug
    // loading window after the review screen has mounted.
    TurboModuleRegistry.get<TurboModule & { hide(): void }>('DevLoadingView')?.hide();
  }, [reviewMode, ready]);
  useEffect(() => {
    active.current = true;
    void (async () => {
      try {
        if (reviewMode) {
          if (reviewReset) {
            await NativeModules.DPAudioRecorder?.resetReviewRecordings?.(reviewRecordingOwner(reviewStorageKey));
            if(reviewStorageKey.startsWith("doompile:v2:https://preview.invalid:")){
              const cache=readCache(await storage.getItem(reviewStorageKey));
              const photos=new Photos(storage,{apiOrigin,userId:reviewRecordingOwner(reviewStorageKey),offline:true});
              const ids = cache.notes.flatMap(note => assets(note.content)
                .filter(asset => asset.kind === "photo").map(asset => asset.id));
              await photos.clearReview([...new Set(ids)]);
            }
            if (reviewStorageKey.startsWith('doompile:v2:https://preview.invalid:calendar:')) await NativeModules.DPCalendar?.disconnect?.();
            await storage.setItem('doompile:calendar:' + reviewStorageKey, '');
            await storage.setItem('doompile:prefs:contacts:' + reviewStorageKey, '');
            await storage.setItem('doompile:prefs:tasks:' + reviewStorageKey, '');
            await storage.setItem(draftPrefix(reviewStorageKey) + 'text', '');
            await storage.setItem(draftPrefix(reviewStorageKey) + 'photos', '');
            await storage.setItem(reviewStorageKey, JSON.stringify({ version: 2, notes: [], pending: [] }));
          } else if (loopbackPreview) {
            const response = await fetch(reviewOrigin + '/session', { credentials: 'omit', cache: 'no-store' });
            const preview: unknown = await response.json();
            if (!validSession(preview)) throw new Error('preview');
            if (active.current) setSession(preview);
          } else if (typeof NativeModules.DPAudioRecorder?.resetReviewRecordings === 'function') {
            // The native export exists only in Debug. Preview JS is minified
            // with --dev false, so __DEV__ cannot identify a preview shell.
            const fixture = await interruptedReviewFixture(reviewStorageKey, () => storage.getItem(reviewStorageKey), true);
            if (fixture !== null) await storage.setItem(reviewStorageKey, fixture);
          }
        } else {
          const raw = await storage.getItem(`session:${apiOrigin}`);
          if (raw) {
            const saved: unknown = JSON.parse(raw);
            if (!validSession(saved)) { await storage.setItem(`session:${apiOrigin}`, ''); throw new Error('session'); }
            if (active.current) setSession(saved);
          }
        }
      } catch { if (active.current) setError('Не удалось прочитать данные приложения. Попробуй открыть его ещё раз.'); }
      finally { if (active.current) setReady(true); }
    })();
    return () => { active.current = false; generation.current++; };
  }, [apiOrigin, reviewMode, reviewReset, reviewStorageKey]);
  async function connect() {
    const attempt = ++generation.current;
    setPairing(true); setError(null);
    try {
      if (!/^https:\/\//.test(apiOrigin)) throw new Error('origin');
      const request = async (body: unknown) => {
        const response = await fetchWithTimeout(`${apiOrigin}/api/auth/device`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!response.ok) throw new Error('connect');
        return response.json();
      };
      const flow = await request({ label: `Doompile ${Platform.OS === 'macos' ? 'macOS' : 'iOS'}` });
      if (!active.current || generation.current !== attempt) return;
      await Linking.openURL(flow.verificationUrl);
      for (let count = 0; count < 200 && active.current && generation.current === attempt; count++) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        if (!active.current || generation.current !== attempt) return;
        const result = await request({ code: flow.code, secret: flow.secret });
        if (!active.current || generation.current !== attempt) return;
        if (result.status === 'approved') {
          const value = { token: result.token, user: result.user } as Session;
          if (!validSession(value)) throw new Error('session');
          await storage.setItem(`session:${apiOrigin}`, JSON.stringify(value));
          if (active.current && generation.current === attempt) { setSession(value); setPairing(false); }
          return;
        }
      }
      throw new Error('expired');
    } catch {
      if (active.current && generation.current === attempt) { setError('Не удалось войти. Проверь подключение и попробуй ещё раз.'); setPairing(false); }
    }
  }
  useEffect(() => {
    if (ready && !reviewMode && !session) clearSharedDestination();
  }, [ready, session, reviewMode]);
  const activeSession = useRef(session);
  activeSession.current = session;
  // Resolve local session/reset state before mounting either screen's Images.
  const content = !ready ? null : (reviewMode || session) ? <Notes apiOrigin={loopbackPreview ? reviewOrigin : apiOrigin} session={session} reviewMode={reviewMode} reviewStorageKey={reviewStorageKey} onUnauthorized={() => {
    if (activeSession.current?.token !== session?.token) return;
    setSession(null);
    if (reviewMode) return;
    clearDeviceAlerts();
    void storage.setItem(`session:${apiOrigin}`, '').catch(() => {});
    setError('Сеанс завершён. Войди ещё раз, чтобы продолжить синхронизацию.');
  }} /> : <AuthScreen
    loading={!ready || pairing} error={error}
    status={pairing ? 'Подтверди вход в открывшемся браузере. Заметки появятся здесь автоматически.' : undefined}
    actions={pairing ? [{ label: 'Отменить', onPress: () => { generation.current++; setPairing(false); void storage.setItem(`session:${apiOrigin}`, '').catch(() => {}); } }] : [{ label: 'Войти в Doompile', onPress: () => { void connect(); }, disabled: !ready }]}
  />;
  const Container = Platform.OS === 'ios' ? SafeAreaView : View;
  const [docked, setDocked] = useState(false);
  const [height, setHeight] = useState(0);
  const [safeEnd, setSafeEnd] = useState(0);
  // A zero-height sibling measures the real lower safe edge even on devices
  // with no home indicator. Extend the keyboard-avoiding frame itself, so the
  // keyboard still leaves exactly the composer's own 8 pt of spacing.
  const inset = height && safeEnd ? height - safeEnd : 0;
  const extra = docked ? Math.max(0, Math.min(24, inset - 12)) : 0;
  return (
    <Container style={{ flex: 1, backgroundColor: appColors(dark).background }}
      onLayout={event => setHeight(event.nativeEvent.layout.height)}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      <KeyboardAvoidingView style={{ flex: 1, marginBottom: -extra }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <InboxInset.Provider value={Platform.OS === 'ios' ? setDocked : null}>
          {content}
          {ready && !session && !reviewMode ? <DetachedRecordingStatus dark={dark} /> : null}
        </InboxInset.Provider>
      </KeyboardAvoidingView>
      {Platform.OS === 'ios' && <View collapsable={false} pointerEvents="none" style={{ height: 0 }}
        onLayout={event => setSafeEnd(event.nativeEvent.layout.y)} />}
    </Container>
  );
}
