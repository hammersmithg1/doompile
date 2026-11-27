# Doompile 2: релизное ревью MVP — PASS

27 ноября 2026. Кандидат **`06abc9b2acb96647f7461d93f1405271d9064e4e`**, CI run **46024242579**. Проверены фактические web, iOS и macOS. Известных незакрытых визуальных дефектов в проверенной матрице нет. Этот отчёт подтверждает готовность кандидата; публикация сборок и доступность после выпуска проверяются отдельно.

Web UI совпадает с проверенным и staged `ffb2827`: финальное изменение касается только native bootstrap и его проверок. Один React Native интерфейс и общий Tiptap используются на всех трёх платформах. React/React DOM закреплены ровно на **19.2.0**; version guard сверяет зависимости и нативные renderer.

## Проверки — PASS

- Финальный [infra/ops check на 06abc9b](../../runtime/diagnostics/mvp-review/ops-check-06abc9b.log): **exit 0**, 30 app/server и 39 infra проверок, production build, TypeScript, version/design guards.
- Все четыре hosted job run `46024242579` завершились успешно: `check`, **UI 12/12**, iOS и macOS.
- Локальный полный [production verify:ui](../../runtime/diagnostics/mvp-review/production-appearance-full/verify.log): **12/12 PASS, 6,9 минуты**. [Provenance](../../runtime/diagnostics/mvp-review/production-appearance-full/provenance.json) хранит build ID и SHA-256 всех 43 PNG. Свежий [целевой прогон](../../runtime/diagnostics/mvp-review/production-appearance-final/targeted.log): **2/2 PASS, 5,3 минуты**.
- Регрессии данных подтверждают сохранение независимых заметок двух вкладок, обеих версий одновременного конфликта, очереди при подтверждении чужой версии, поведение при ошибке записи, изоляцию слишком большой заметки и отмену компактного удаления после серверного подтверждения. Core suite: **19/19 PASS**.

## Web — PASS

Проверены Chromium **1440×900**, WebKit/iPhone **390×664**, а также оба браузера на коротких экранах **320×400 и 390×400 CSS px**, в светлой и тёмной темах. Матрица включает вход, загрузку и готовность локального хранилища, пустой/заполненный список, создание, заголовок, rich text и форматирование, сохранение/reload, обновление выбранной заметки с другого устройства, удаление/отмену, offline restart/reconnect и две вкладки.

На узких экранах все восемь действий редактора целиком доступны без горизонтальной прокрутки, размер целей не меньше 44×44. Длинный заголовок полностью доступен прокруткой и оставляет место телу. Проверяется настоящий ввод и видимость последнего набранного символа относительно внешнего viewport. Кнопка создания недоступна до готовности IndexedDB; первый доступный клик создаёт заметку. Отдельная регрессия удерживает настоящий таймер инициализации Tiptap, затем подтверждает сохранённый фокус заголовка и адресата следующего символа.

Независимо осмотрены **20 свежих PNG** auth/editor/compact/delete-undo и **18 дополнительных кадров** loading/ready/focus/offline/conflict из полного прогона — **визуальный PASS**. [Финальный provenance](../../runtime/diagnostics/mvp-review/production-appearance-final/provenance.json) содержит source/editor hashes, build ID, 25 PNG и список осмотренных состояний. Офлайн включается после проверки service worker и фактического precache; ожидание синхронизации видно также при закрытом редакторе.

Общий Appearance hook использует `useSyncExternalStore`, поэтому актуальная тема применяется и при рендере от изменения размера. Быстрый regression смены темы сохранён без искусственных событий, повторной эмуляции или дополнительных ожиданий. Тема RN-контейнера и редактора проверяется фактически перед снимком.

## iOS — PASS

Финальный Release run `46024242579`, source `06abc9b`: весь XCTest прошёл, включая точный Unicode-текст до/после форматирования, восстановление после запуска, отмену и ввод после длинного заголовка. Независимо открыты все **11 PNG** в [ios-review](../../.agents/local/native-review/46024242579/ios-review/), экран **402×874 pt**, исходные PNG **1206×2622**. Вход, пустой/заполненный список и редактор обеих тем, восстановление, Undo и длинный заголовок с software keyboard — **PASS**. Финальный тёмный пустой список показывает правильные icon и полный wordmark.

Независимо осмотрены реальные промежуточные кадры появления клавиатуры без интерполяции: [light](../../.agents/local/native-review/46024242579/ios-motion-light/actual/review-contact.png), [dark](../../.agents/local/native-review/46024242579/ios-motion-dark/actual/review-contact.png). Заголовок, курсор и существующий текст остаются над клавиатурой; toolbar доступен, наложений нет. [Итоговое ревью и hashes](../../runtime/diagnostics/mvp-review/native-06-ios-review/review.json) связывают PNG, видео, точные PTS и source SHA.

Native bootstrap ждёт `ready` перед монтированием Auth/Notes images. Это устраняет преждевременный переход между экранами, с которым согласовывалась геометрия ошибочно переиспользованного bitmap; точный старый порядок callbacks остаётся inference. На каждом запуске проверяется фактически отрисованный wordmark в трёх областях, с ограниченным ожиданием готовности. Небезопасные изменения recycling/vendor-кода не применялись.

Первый холодный main run `46027098980` выявил недостаточное ожидание XCTest после перезапуска: WebKit сообщил запуск WebContent за **32,246 s**, при лимите поиска поля **15 s**. Фактическое видео после этого лимита показывает полностью восстановленные заголовок, текст и форматирование; кадр отдельно осмотрен двумя ревьюерами. [Диагностика](../../runtime/diagnostics/mvp-review/native-main-readiness/) связывает исходное видео, PTS и hashes кадров. Ожидание поля согласовано с общим native readiness budget **45 s**; точное сравнение всего сохранённого текста сохранено. Продуктовый код не менялся; повторный main pipeline обязан пройти этот же строгий сценарий перед выпуском.

## macOS — PASS

Финальный Release run `46024242579`, source `06abc9b`: весь XCTest и проверки сохранения прошли. Независимо открыты все **13 PNG рабочего стола 1024×768 px** [macos-review](../../.agents/local/native-review/46024242579/macos-review/): обе темы входа, пустого/заполненного списка и редактора, восстановление, Undo, длинный заголовок, меню приложения и «Правка». Точный русский текст и статус сохранения корректны; Status доступен в accessibility tree.

Осмотрены промежуточные кадры всего 59-секундного notebook video: boot, редактирование, повторный запуск, отмена, рост/прокрутка заголовка и последующий ввод в тело — **PASS**. [Capture provenance](../../.agents/local/native-review/46024242579/macos-review/provenance.json) и [review/hashes](../../runtime/diagnostics/mvp-review/native-06-mac-motion/review.json) сохраняют исходные attachments и source SHA. Universal **arm64/x86_64**, lipo, build metadata, Sparkle signing/feed, tamper rejection и ZIP — **PASS**.

## Docker staging — PASS

Проверен неизменяемый web release **`r20261127t144246z-ffb2827c0376`**, image **`sha256:528304d9f09faf1b2d6915c7188f846ac39dcc70935e4280e09c9bfed93d1a1c`**. [Результат](../../runtime/diagnostics/mvp-review/staging-ffb2827c0376/staging-candidate-result.json) подтверждает container/health metadata и React/DOM 19.2.0. Четыре быстрых resize/theme перехода прошли на реальном Docker. Открыты configured Яндекс auth desktop/iPhone и editor light/dark — визуальный PASS.

Синтетическая заметка прошла UI → раздельный ввод title/body → серверное сохранение → reload → удаление. Анонимный доступ к заметкам закрыт; production development login недоступен. SQLite: UID/GID 1000, каталог 700, integrity `ok`. Временные пользователь, сеансы, каталог заметок и helper удалены. Старые диагностические материалы не используются как финальный PASS.
