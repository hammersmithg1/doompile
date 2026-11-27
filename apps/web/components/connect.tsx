'use client';
import { useEffect, useState } from 'react';
import { AuthScreen } from '../../../packages/app/src/AuthScreen';

export default function Connect({ code }: { code: string }) {
  const [state, setState] = useState<{ signedIn: boolean; label?: string; approved?: boolean; providers?: { id: string; enabled: boolean }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const response = await fetch('/api/session', { cache: 'no-store' });
        if (!response.ok) throw new Error('session');
        const session = await response.json();
        if (!session.authenticated) { if (alive) setState({ signedIn: false, providers: session.providers }); return; }
        const approval = await fetch(`/api/auth/device/approve?code=${encodeURIComponent(code)}`, { cache: 'no-store' });
        if (!approval.ok) throw new Error('expired');
        const flow = await approval.json();
        if (alive) setState({ signedIn: true, ...flow });
      } catch { if (alive) setError('Подключение истекло или недоступно. Начни вход заново в приложении.'); }
    })();
    return () => { alive = false; };
  }, [code]);
  async function approve() {
    setBusy(true); setError(null);
    try {
      const response = await fetch('/api/auth/device/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      if (!response.ok) throw new Error('approve');
      setState(current => ({ ...current!, approved: true }));
    } catch { setError('Не удалось подключить приложение. Попробуй ещё раз.'); }
    finally { setBusy(false); }
  }
  const actions = state?.approved ? [{ label: 'К заметкам', onPress: () => { location.href = '/doompile'; } }] : state?.signedIn ? [{ label: `Подключить ${state.label || 'Doompile'}`, onPress: () => { void approve(); }, disabled: busy }] : (state?.providers || []).filter(p => p.enabled).map(p => ({ label: p.id === 'yandex' ? 'Войти через Яндекс' : 'Войти через Google', onPress: () => { location.href = `/api/auth/${p.id}?returnTo=${encodeURIComponent(`/connect?code=${code}`)}`; } }));
  return <AuthScreen loading={(!state && !error) || busy} error={error} actions={actions} status={state?.approved ? 'Приложение подключено. Вернись в Doompile.' : 'Подключение приложения к твоим заметкам'} brandImageSource={{ uri: '/brand/app-192.png' }} />;
}
