'use client';

import { useEffect, useRef, useState } from 'react';
import styles from '../styles.module.css';
import { aliceQueryUrl } from '../../../lib/default-search';

export default function SearchGateway() {
  const [query, setQuery] = useState('');
  const [ready, setReady] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const readQuery = () => {
      generation.current++;
      clearTimeout(timer);
      const url = new URL(location.href);
      const value = url.searchParams.get('q') ?? new URLSearchParams(url.hash.slice(1)).get('q') ?? '';
      setQuery(value.slice(0, 100000));
      setReady(false); setCopied(false); setError('');
      if (new URLSearchParams(url.hash.slice(1)).get('engine') === 'alice' && value.trim()) {
        location.replace(aliceQueryUrl(value.slice(0, 100000)));
        return;
      }
      // Another native search can change only this document's fragment.
      timer = setTimeout(() => setReady(true), 900);
    };
    readQuery();
    window.addEventListener('hashchange', readQuery);
    return () => { generation.current++; clearTimeout(timer); window.removeEventListener('hashchange', readQuery); };
  }, []);
  async function copyAndOpen() {
    const current = generation.current;
    try {
      await navigator.clipboard.writeText(query);
      if (current !== generation.current) return;
      setCopied(true); setError('');
      location.assign('https://giga.chat/');
    } catch { if (current === generation.current) setError('Не удалось скопировать. Выделите текст запроса ниже и скопируйте его вручную.'); }
  }
  return <main className={`${styles.page} ${styles.gateway}`}>
    <section className={`${styles.card} ${styles.gatewayCard}`}>
      <a className={styles.brand} href="/giga_defaultsearch_demo"><img src="/brand/wordmark.svg" alt="Doompile" width="132" height="30" /></a>
      <h1>{ready ? query.trim() ? 'Передайте запрос в GigaChat' : 'Введите вопрос для GigaChat' : 'Открываем поиск…'}</h1>
      {ready && <>
        <p>Без помощника для автоматической отправки запрос передаётся вручную: скопируйте его, откройте GigaChat и вставьте в поле чата.</p>
        {query.trim() && <><blockquote className={styles.query}>{query}</blockquote>
          <button type="button" className={styles.primary} onClick={() => void copyAndOpen()}>{copied ? 'Запрос скопирован' : 'Скопировать и открыть GigaChat'}</button>
          <p className={styles.note}>Это ручной переход: вставьте запрос в поле GigaChat и отправьте его.</p></>}
        {error && <p role="alert">{error}</p>}
        <div className={styles.actions}><a className={styles.secondary} href="/giga_defaultsearch_demo">Настроить поиск</a></div>
      </>}
    </section>
  </main>;
}
