<div align="center">
  <img src="apps/web/public/brand/app-192.png" width="88" alt="">
  <h1>Doompile</h1>
  <p><strong>Save it. Forget it.</strong></p>
  <p>Минималистичный заметочник для web, iOS и macOS.</p>
  <p><a href="https://doompile.space/doompile">Открыть Doompile</a> · <a href="https://doompile.space/doompile/downloads/macos/latest.zip">Скачать для Mac</a></p>
</div>

Главный экран — список заметок. Нажми кнопку добавления, напиши заголовок и текст в визуальном редакторе. На телефоне заметка открывается отдельным экраном, на широком экране — рядом со списком.

Интерфейс и поведение общие: React Native на iOS/macOS и React Native Web в браузере. Один редактор Tiptap работает в браузере и нативном WebView. Приложение сохраняет изменения на устройстве и отправляет их в аккаунт, когда доступен сервер.

```sh
mise install
mise exec -- npm ci
mise exec -- npm run shared:generate
DOOMPILE_DEV_LOGIN=1 mise exec -- npm run dev
```

Открой [localhost:3000](http://localhost:3000). Локальный тестовый вход доступен только в development с `DOOMPILE_DEV_LOGIN=1`.

- [Архитектура и проверки](docs/architecture.md)
- [Первый запуск и свой сервер](docs/get-started.md)
- [Вход в аккаунт](docs/authentication.md)
- [Сервер, резервные копии и доставка](docs/server-operations.md)
- [Подпись и выпуск Apple](docs/apple-signing-setup.md)
- [Бренд и дизайн-ревью](docs/design/system.md)

Новая версия заменяет предыдущие приложения. Web Clipper, расширения Safari, Share/Action, быстрый ввод, вложения, теги и прежнее ядро синхронизации удалены. Бренд, идентификаторы Apple и канал обновления Mac сохранены. Сервер новой версии использует отдельную базу заметок; старые данные остаются в резервных копиях.

[MIT](LICENSE) · [Sora OFL](packages/design/fonts/OFL.txt) · [Lucide](packages/design/ICONS-LICENSE.txt)
