# Быстрый старт Doompile

Открой [Doompile](https://doompile.space/doompile), войди и нажми кнопку добавления заметки. Внутри заметки доступны заголовок и визуальный редактор. Приложения iOS/macOS используют тот же интерфейс и аккаунт.

## Локальный запуск

```sh
mise install
mise exec -- npm ci
mise exec -- npm run shared:generate
DOOMPILE_DEV_LOGIN=1 mise exec -- npm run dev
```

Открой [localhost:3000](http://localhost:3000). Тестовый вход включается только в development. Сервер разработки слушает loopback.

## Свой сервер

Нужны Linux, Docker Compose и HTTPS-домен. Передай настройки экземпляра и OAuth через окружение или менеджер секретов. В этой среде используй настроенный setec и `python3 ~/.agents/common/scripts/agent_secrets.py -- <команда>`; секреты в Git не добавляются.

| Переменная | Назначение |
| --- | --- |
| `DOOMPILE_PUBLIC_URL` | HTTPS origin без `/doompile` |
| `DOOMPILE_DATA_PATH` | Постоянная папка SQLite |
| `DOOMPILE_S3_DATA_PATH` | Существующее хранилище для резервных копий старых данных |
| `DOOMPILE_MACOS_RELEASES_PATH` | Публичные подписанные Mac releases |
| `DOOMPILE_S3_ACCESS_KEY`, `DOOMPILE_S3_SECRET_KEY` | Доступ к существующему хранилищу |
| `DOOMPILE_YANDEX_CLIENT_ID`, `DOOMPILE_YANDEX_CLIENT_SECRET` | OAuth Яндекса |
| `DOOMPILE_GOOGLE_CLIENT_ID`, `DOOMPILE_GOOGLE_CLIENT_SECRET` | OAuth Google |

Зарегистрируй callback `/api/auth/yandex/callback` или `/api/auth/google/callback` на своём origin. Подробности — в [настройке входа](authentication.md).

```sh
docker compose -f infra/compose.yml up -d --build --wait
```

Проксируй HTTPS origin на приватный `127.0.0.1:3102`. Проверь `/api/health`, открой `/doompile`. Порты приложения, SQLite и MinIO остаются приватными. Настройку двух окружений, обновления и проверяемые резервные копии смотри в [эксплуатации](server-operations.md).

## Клиенты

- Веб: `/doompile`.
- [iOS](../apps/ios/README.md): новая сборка прежнего приложения через TestFlight.
- [macOS](../apps/macos/README.md): новый клиент через существующий канал обновления.

Из браузерных расширений сохранена только подмена поиска в Safari на iOS. Выбор поисковой системы находится в настройках iOS-приложения. Остальные браузерные и системные расширения удалены.
