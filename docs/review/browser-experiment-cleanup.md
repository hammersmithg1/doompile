# Очистка браузерных экспериментов

Сохранены iOS Safari Search в `apps/ios/GigaSearch`, выбор провайдера в настройках
приложения и передача запроса выбранному сервису. Удалены Chromium/Firefox/Яндекс
пакеты, Safari target для macOS, web-demo установки, OpenSearch, gateway, архивы
расширений, их build/test scripts и отдельные настройки подписи Mac-расширения.

## Ревью

Проверен весь diff кандидата `dbdc6668ac148ce773d8121a630f1070e4251aba`.
Ветви iOS в native bridge/handler сохраняют прежние ключи, App Group и провайдеры;
web-ресурсы iOS расширения не изменены. Mac сохраняет свою идентичность,
Associated Domains, Sparkle, прежний путь локальных данных и Developer ID подпись.

Исправлен остаток в fingerprint: iOS bridge и Safari resources больше не
инвалидируют Mac shell. Удалены старые clipper-исключения Docker и исправлены
документы, утверждавшие, что не осталось ни одного браузерного расширения.

## Проверки и визуальные состояния

- 34 профильных Python-теста: подпись, генерация Apple-проектов и preview cache.
  `py_compile`, `bash -n`, `git diff --check` прошли. Design exports синхронизированы.
- Локальная генерация TypeScript routes прошла; последующий typecheck обнаружил
  оставшиеся generated `.next/dev/types` от удалённого demo. Этот временный кэш
  удалён. Полная TypeScript-проверка выполняется в чистом checkout основного CI.
- [Native navigation](https://github.com/hammersmithg1/doompile/actions/runs/49033290956)
  прошёл на точном кандидате. Этот сценарий не снимает профиль Mac.
- [Native daily/profile](https://github.com/hammersmithg1/doompile/actions/runs/49035314648)
  прошёл на том же кандидате с готовым shell: `CACHE_HIT=true`,
  `native_build_performed=false`, `runner_build_performed=false`.
  Фактически открыты и просмотрены профиль в тёмной теме и после горячего
  переключения в светлую. Пункт Agentic Search отсутствует, настройки темы и
  синхронизации, боковая панель и типографика не повреждены.
  [Тёмный профиль](../../.agents/local/native-preview/49035314648/native-preview-macos/captures/348D4F9C-E728-422D-90D9-24145A780B29.png),
  [светлый профиль](../../.agents/local/native-preview/49035314648/native-preview-macos/captures/311ADF57-4D73-451F-87E9-2EE854647CCA.png).
- Сохранённый iOS экран не меняет видимое поведение. Повторно просмотрены ранее
  полученные нативные light/dark captures из
  [iOS review](../../.agents/local/agentic-search-release/native-review/captures.json).
  Полный iOS сценарий выбора/сохранения провайдера сохранён в NotesTests.

После визуального ревью изменены только документы. Обязательные release gates,
immutable staging image, API/persistence/backup и availability проверяются при
выпуске main без повторного локального полного прогона.
