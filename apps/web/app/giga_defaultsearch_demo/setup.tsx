'use client';

import { useEffect, useRef, useState } from 'react';
import { detectSearchBrowser, detectSearchPlatform, nativeProviderForm, providerQueryUrl, providerSearchTemplate, searchProviders,
  type SearchBrowser, type SearchInstallConfig, type SearchPlatform, type SearchProvider } from '../../lib/default-search';
import styles from './styles.module.css';

const browsers: { id: SearchBrowser; name: string }[] = [
  { id: 'safari', name: 'Safari' }, { id: 'chrome', name: 'Chrome' },
  { id: 'yandex', name: 'Яндекс Браузер' }, { id: 'firefox', name: 'Firefox' },
];

export default function SearchSetup({ config, provider }: { config: SearchInstallConfig; provider: SearchProvider }) {
  const [browser, setBrowser] = useState<SearchBrowser>('chrome');
  const [platform, setPlatform] = useState<SearchPlatform>('unknown');
  const [installed, setInstalled] = useState('');
  const [testInstall, setTestInstall] = useState(false);
  const [copied, setCopied] = useState('');
  const [ready, setReady] = useState(false);
  const detailRef = useRef<HTMLDivElement>(null);
  const selected = searchProviders.find(item => item.id === provider)!;
  useEffect(() => {
    setBrowser(detectSearchBrowser(navigator.userAgent) ?? 'chrome');
    setPlatform(detectSearchPlatform(navigator.userAgent, navigator.maxTouchPoints));
    setReady(true);
    const refresh = () => setInstalled(document.documentElement.dataset.doompileAgenticSearch ?? '');
    refresh();
    document.addEventListener('doompile-agentic-search-ready', refresh);
    return () => document.removeEventListener('doompile-agentic-search-ready', refresh);
  }, []);
  const name = browsers.find(item => item.id === browser)!.name;
  const mobile = platform === 'ios' || platform === 'android';
  const safariMobile = browser === 'safari' && platform === 'ios';
  const safariBuiltIn = browser === 'safari' && (provider === 'google' || provider === 'yandex');
  const safariExtension = browser === 'safari' && !safariBuiltIn;
  const supported = browser === 'safari' ? platform === 'mac' || safariMobile || platform === 'unknown' : !mobile;
  const settings = browser === 'firefox' ? 'about:preferences#search' : 'chrome://settings/searchEngines';
  const archive = browser === 'firefox' ? '/downloads/extensions/agentic-search-firefox.zip' : '/downloads/extensions/agentic-search-chromium.zip';
  const installUrl = browser === 'firefox' ? config.firefoxInstallUrl : config.chromeStoreUrl;
  const template = providerSearchTemplate(provider);
  const nativeForm = nativeProviderForm(provider);
  const safariLink = safariMobile ? 'doompile://settings/agentic-search' : 'doompile://agentic-search?provider=' + provider;
  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); setCopied(label); }
    catch { setCopied('Выделите и скопируйте адрес ниже.'); }
  }
  function showTestInstall() {
    setTestInstall(true);
    requestAnimationFrame(() => detailRef.current?.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'nearest',
    }));
  }

  return <main className={styles.page}><div className={styles.content}>
    <header className={styles.header}>
      <a className={styles.brand} href="/doompile"><img src="/brand/wordmark.svg" alt="Doompile" width="132" height="30" /></a>
      <span className={styles.badge}>Тестовая страница</span>
    </header>
    <section className={styles.hero}>
      <p className={styles.eyebrow}>Поиск по умолчанию</p>
      <h1>{selected.name} — прямо<br className={styles.desktopBreak} /> из адресной строки</h1>
      <p className={styles.lead}>{provider === 'giga' ? 'Добавьте GigaChat в список поиска браузера. Без помощника передача вопроса будет ручной; автоматическая отправка доступна с расширением.' : 'Выберите сервис и добавьте его в настройки браузера. Там, где это возможно, расширение не нужно.'}</p>
    </section>
    <section className={styles.card} aria-labelledby="browser-title">
      <div className={styles.provider}>
        <label htmlFor="search-provider">Куда отправлять запросы</label>
        <select id="search-provider" value={provider} onChange={event => {
          location.assign('/giga_defaultsearch_demo?engine=' + encodeURIComponent(event.target.value));
        }}>{searchProviders.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
      </div>
      <p className={styles.note}>Выбор на странице меняет инструкцию. Поиск по умолчанию подтверждается отдельно в браузере.</p>
      <h2 id="browser-title">Выберите браузер</h2>
      <div className={styles.tabs} role="group" aria-label="Браузер для настройки">
        {browsers.map(item => <button key={item.id} type="button" aria-pressed={browser === item.id}
          onClick={() => { setBrowser(item.id); setTestInstall(false); setCopied(''); }}>{item.name}</button>)}
      </div>
      <div className={styles.flow}>
        <div>
          <h3>{safariExtension ? 'Подключить в ' + name : 'Добавить поиск в ' + name}</h3>
          {safariExtension ? <>
            <p>Safari не добавляет произвольные поисковики в свой список. Для {selected.name} используется расширение в приложении Doompile.</p>
            <ol className={styles.steps}>
              <li>Установите или обновите Doompile на этом устройстве.</li>
              <li>{safariMobile ? 'Нажмите кнопку ниже, выберите ' + selected.name + ' в Doompile и нажмите «Разрешить в Safari».' : 'Откройте настройки расширения кнопкой ниже.'}</li>
              <li>Включите Agentic Search и разрешите доступ ко всем сайтам.</li>
            </ol>
          </> : safariBuiltIn ? <>
            <p>Расширение не нужно: выберите {selected.name} в штатных настройках Safari.</p>
            <ol className={styles.steps}>
              <li>{safariMobile ? 'Откройте Настройки → Приложения → Safari → Поисковая машина.' : 'Откройте Safari → Настройки → Поиск.'}</li>
              <li>Выберите {selected.name} в списке поисковых систем.</li>
              <li>Если Agentic Search уже включён, выберите в Doompile «Как в Safari».</li>
            </ol>
            {provider === 'yandex' && <p className={styles.note}>Наличие Яндекса в списке зависит от региона. Если его нет, подключите через Doompile кнопкой ниже.</p>}
          </> : <>
            <p>Используется штатный выбор поисковой системы. Устанавливать расширение для добавления поиска не нужно.</p>
            <p className={styles.note}>Если {selected.name} уже есть в списке браузера, достаточно выбрать его по умолчанию.</p>
            {browser === 'firefox' ? <ol className={styles.steps}>
              <li>Нажмите правой кнопкой на адресную строку этой страницы и выберите «Добавить {selected.name}».</li>
              <li>Откройте Настройки → Поиск.</li>
              <li>Выберите {selected.name} в поле «Поисковая система по умолчанию».</li>
            </ol> : browser === 'yandex' ? <ol className={styles.steps}>
              <li>Нажмите правой кнопкой на Умную строку → «Управление поисковыми системами».</li>
              <li>Если сервиса нет в списке, нажмите «Добавить» и скопируйте поля ниже.</li>
              <li>В меню добавленного сервиса выберите «Использовать по умолчанию».</li>
            </ol> : <ol className={styles.steps}>
              <li>Откройте Настройки → Поисковая система → Управление поисковыми системами и поиском по сайту.</li>
              <li>Найдите {selected.name}. Если его нет, нажмите «Добавить» рядом с «Поиском по сайту» и скопируйте поля ниже.</li>
              <li>В меню сервиса выберите «Использовать по умолчанию». Для неактивного поиска сначала нажмите «Активировать».</li>
            </ol>}
            {browser !== 'yandex' && <div className={styles.actions}><button type="button" className={styles.primary} disabled={!supported}
              onClick={() => void copy(settings, 'Адрес настроек скопирован. Вставьте его в адресную строку.')}>Скопировать адрес настроек</button></div>}
            {browser !== 'yandex' && <code className={styles.code}>{settings}</code>}
            <p className={styles.note}>Сайт не может открыть внутренние настройки браузера или подтвердить выбор за вас.</p>
          </>}
          {!supported && <p className={styles.notice}>Этот сценарий предназначен для {browser === 'safari' ? 'Safari на Mac или iPhone' : 'настольного браузера'}. {platform === 'ios' ? 'На iPhone выберите Safari.' : 'Откройте страницу на компьютере.'}</p>}
          {browser === 'safari' && (safariExtension || provider === 'yandex') && <>
            <div className={styles.actions}>
              <a className={styles.primary} aria-disabled={!supported} href={supported ? safariLink : undefined}>{safariMobile ? 'Открыть настройки Doompile' : 'Включить ' + selected.name + ' в Safari'}</a>
              {!safariMobile && <a className={styles.secondary} href="/downloads/macos/latest.zip">Скачать Doompile для Mac</a>}
            </div>
            {!safariMobile && <p className={styles.note}>{config.trustedSafariDownload ? 'Для обычной установки нужен Safari 18.4 или новее.' : 'Сейчас доступна тестовая сборка Mac. Неподписанное расширение включается через меню разработчика Safari; для обычной установки нужна сборка с Developer ID.'}</p>}
          </>}
        </div>
        <aside className={styles.test} aria-labelledby="test-title">
          <h3 id="test-title">Проверить передачу запроса</h3>
          <p>{browser === 'safari' ? 'Скопируйте вопрос и вставьте его в адресную строку Safari. Так проверяется выбранный поиск по умолчанию.' : 'Откройте выбранный сервис с этим вопросом.'}</p>
          <form action={nativeForm?.action} method="get" onSubmit={event => {
            if (nativeForm && browser !== 'safari') return;
            event.preventDefault();
            const query = String(new FormData(event.currentTarget).get(nativeForm?.parameter ?? 'q') ?? '');
            if (!query.trim()) return;
            if (browser === 'safari') void copy(query, 'Вопрос скопирован. Вставьте его в адресную строку Safari и запустите поиск.');
            else location.assign(providerQueryUrl(provider, query, location.origin));
          }}>
            <label htmlFor="search-question">Вопрос</label>
            <input id="search-question" name={nativeForm?.parameter ?? 'q'} defaultValue="Почему небо голубое?" required maxLength={4000} />
            <button className={styles.secondary} type="submit" disabled={!ready}>{browser === 'safari' ? 'Скопировать вопрос для Safari' : 'Проверить поиск'}</button>
          </form>
          {provider === 'giga' && browser !== 'safari' ? <p className={styles.note}>Без помощника для GigaChat откроется страница с текстом запроса и ручной передачей. Автоматическая отправка доступна с расширением.</p>
            : <p className={styles.note}>Сервис может попросить войти в аккаунт или подтвердить отправку. Для Claude URL может только заполнить поле.</p>}
        </aside>
      </div>
      {browser !== 'safari' && <details className={styles.details} open={browser !== 'firefox'}>
        <summary>Поля для ручного добавления {selected.name}</summary>
        <div className={styles.engineFields}>
          {[['Название', selected.name], ['Ключ', selected.keyword], ['URL с параметром %s', template]].map(([label, value]) => <div key={label}>
            <label>{label}</label><code className={styles.code}>{value}</code>
            <button type="button" className={styles.secondary} onClick={() => void copy(value, label + ': скопировано.')}>Скопировать {label.toLowerCase()}</button>
          </div>)}
        </div>
        {browser === 'firefox' && <p>В Firefox 140 и новее эти поля можно добавить через Настройки → Поиск → Поисковые сокращения → Добавить.</p>}
      </details>}
      {provider === 'giga' && browser !== 'safari' && <details className={styles.details}>
        <summary>Помощник для автоматической отправки в GigaChat</summary>
        <p>Сам поисковик можно добавить без расширения. Помощник нужен, чтобы запрос автоматически отправлялся в форму GigaChat, в том числе после входа через Sber ID.</p>
        {installed && <p className={styles.connected} role="status">Помощник подключён · {installed}. Текущий поиск по умолчанию проверяется в настройках браузера.</p>}
        <div className={styles.actions}>{installUrl
          ? <a className={styles.secondary} href={supported ? installUrl : undefined}>Добавить помощника в {name}</a>
          : <button className={styles.secondary} type="button" disabled={!supported} onClick={showTestInstall}>Показать тестовую установку помощника</button>}</div>
        {!installUrl && <p className={styles.note}>Обычная установка появится после публикации в магазине. Сейчас доступен исходный ZIP для тестирования.</p>}
      </details>}
      {testInstall && <div className={styles.details} ref={detailRef}>
        <h3>Тестовая установка помощника</h3>
        <ol className={styles.steps}>
          <li><a href={archive} download>Скачайте ZIP расширения</a> и распакуйте его.</li>
          {browser === 'firefox' ? <><li>Откройте <code>about:debugging#/runtime/this-firefox</code>.</li><li>Нажмите «Загрузить временное дополнение» и выберите <code>manifest.json</code>.</li><li>Такое дополнение работает до перезапуска Firefox.</li></>
            : <><li>Откройте <code>{browser === 'yandex' ? 'browser://extensions' : 'chrome://extensions'}</code> и включите режим разработчика.</li><li>Нажмите «Загрузить распакованное расширение» и выберите папку.</li><li>Выберите GigaChat в настройках поиска.</li></>}
        </ol>
      </div>}
      <p className={styles.copyStatus} role="status" aria-live="polite">{copied}</p>
    </section>
    <footer className={styles.footer}><p>Настройка меняет поиск в адресной строке. Браузер по умолчанию и обычные переходы по сайтам остаются прежними.</p><a href="/giga_defaultsearch_demo/privacy">Как работает поиск</a></footer>
  </div></main>;
}
