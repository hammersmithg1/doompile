<div align="center">
  <img src="apps/web/public/brand/app-192.png" width="88" alt="">
  <h1>Doompile</h1>
  <p><strong>Save it. Forget it.</strong></p>
  <p>Инбокс, заметки, встречи и задачи на web, iPhone и Mac.</p>
  <p><a href="https://doompile.space/doompile">Открыть Doompile</a> · <a href="https://doompile.space/doompile/downloads/macos/latest.zip">Скачать для Mac</a></p>
</div>

Открывается сегодняшний день. Отправь в нижнее поле ссылку, мысль или снимок, удерживай микрофон для голосовой записи. Разобрать сохранённое можно позже. Сообщение разворачивается в обычную заметку со ссылкой из дня. В «Задачах» видны и отдельные задачи, и чекбоксы из любых заметок. У каждой задачи есть своя страница для подробностей. У повторяющейся встречи есть повестка, записи, итоги и подготовка к следующей дате.

- [Как пользоваться и переехать из других приложений](docs/product.md)
- [Первый запуск и свой сервер](docs/get-started.md) · [вход](docs/authentication.md)
- [Устройство приложения](docs/architecture.md) · [правила работы](.agents/AGENTS.md)
- [Интерфейс и дизайн-ревью](docs/design/system.md) · [проверки iOS и macOS](docs/native-preview.md)
- [Эксплуатация и резервные копии](docs/server-operations.md) · [подпись Apple](docs/apple-signing-setup.md)

## Локальная разработка

```sh
mise install
mise exec -- npm ci
mise exec -- npm run editor:build
DOOMPILE_DEV_LOGIN=1 mise exec -- npm run dev
```

[Тестовый вход](http://127.0.0.1:3000) работает только в режиме разработки. Держи сервер на loopback. После изменения исходников редактора повтори `npm run editor:build`. Дизайн-экспорты уже в Git, для их обновления используй `npm run shared:generate`.

[MIT](LICENSE) · [Sora OFL](packages/design/fonts/OFL.txt) · [Lucide](packages/design/ICONS-LICENSE.txt)
