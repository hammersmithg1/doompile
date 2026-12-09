# Firefox: необязательный помощник GigaChat

Это опциональный адаптер для GigaChat. Для провайдеров с рабочим URL запроса
основной путь — обычная регистрация OpenSearch без расширения. В просмотренном
веб-клиенте GigaChat 0.17.1 не подтверждён параметр произвольного чат-запроса:
`prompt` выбирает подготовленный сервером текст, а не содержит запрос пользователя.

Этот manifest собирается с общими файлами из `../shared`. Он не регистрирует
поисковик и не меняет поиск по умолчанию. Пользователь добавляет нужный сервис
через штатный OpenSearch или настройки Firefox. Помощник нужен только для
автоматической передачи уже выбранного запроса в форму GigaChat.

Страница `/giga_defaultsearch_demo` может предложить установку подписанного XPI
обычной ссылкой. Отдельная публичная карточка на addons.mozilla.org для этого не
нужна. Сервер должен отдавать XPI с `Content-Type: application/x-xpinstall`.
Не используйте удалённые `InstallTrigger` и `window.external.AddSearchProvider`.

Выбранный пользователем поисковик направляет запросы на URL gateway.
DNR перенаправляет запрос до загрузки страницы; общий background сохраняет текст
в памяти сессии, а скрипт GigaChat передаёт его после входа. Для браузера
объявлены только домены Doompile и GigaChat. Обычные запросы других поисковиков и
переходы по ссылкам не перехватываются.

`background.scripts` используется вместо `background.service_worker`: Firefox
выполняет Manifest V3 background как непостоянную страницу. Минимальная версия
140 поддерживает встроенное согласие на передачу данных; для Android указан
соответствующий минимальный уровень 142. Описанный здесь сценарий установки
с сайта относится к настольному Firefox. Manifest явно
объявляет `searchTerms`, потому что текст запроса отправляется в GigaChat;
объявление `none` было бы неверным. Аналитики и отправки запросов серверу
Doompile в штатном DNR-потоке нет. Канонический URL хранит запрос во фрагменте,
который сервер не получает даже при загрузке резервной страницы gateway.

## Подпись и доставка

Неподписанный ZIP пригоден для разработки, но не для обычной установки в
Firefox Release. Он не должен появляться на странице как готовое расширение.
Сначала нужен подписанный Mozilla XPI.

Обязательные ENV через setec:

- `WEB_EXT_API_KEY` — AMO JWT issuer из developer API credentials.
- `WEB_EXT_API_SECRET` — AMO JWT secret.

Опциональные ENV:

- `WEB_EXT_AMO_BASE_URL` — альтернативный AMO API; штатный адрес
  `https://addons.mozilla.org/api/v5/`.
- `WEB_EXT_APPROVAL_TIMEOUT` — время ожидания подписи, миллисекунды.

Для подписи подготовленного общего пакета используйте закреплённый
`web-ext@10.9.0` и `--channel unlisted`. Например, после сборки Firefox-папки:

```sh
python3 ~/.agents/common/scripts/agent_secrets.py -- \
  npx --yes web-ext@10.9.0 sign --channel unlisted \
  --source-dir <prepared-firefox-directory> \
  --artifacts-dir <private-signed-output-directory>
```

Не передавайте ключи в аргументах CLI, не записывайте их в конфиги и не
публикуйте вывод JWT. Прежде чем включать кнопку установки на странице,
проверьте подпись, версию manifest и HTTP Content-Type доставленного XPI.

## Основания выбора

- [Mozilla: native search provider и первое подтверждение](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/chrome_settings_overrides).
- [Mozilla: современные способы добавления поисковика](https://support.mozilla.org/en-US/kb/add-custom-search-engine-firefox).
- [Mozilla: установка подписанного XPI с собственного сайта](https://extensionworkshop.com/documentation/publish/self-distribution/).
- [Mozilla: Firefox Manifest V3 background](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background).
- [Mozilla: data collection permissions](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings).
- [Mozilla: команды подписи и ENV](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/).
