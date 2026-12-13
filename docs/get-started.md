# Быстрый старт Doompile

Открой [Doompile](https://doompile.space/doompile), войди и отправь сообщение внизу экрана Daily. После синхронизации войди в тот же аккаунт на другом устройстве и открой этот день. О том, как организовать встречи, собрать задачи и перенести материалы, читай в [руководстве](product.md).

## Локальный запуск

```sh
mise install
mise exec -- npm ci
mise exec -- npm run editor:build
DOOMPILE_DEV_LOGIN=1 mise exec -- npm run dev
```

Открой [localhost:3000](http://localhost:3000). Тестовый вход включается только в development. Сервер разработки слушает loopback.

## Свой сервер

Нужны Linux, Docker Compose и HTTPS-домен. Передай настройки экземпляра и OAuth через окружение или менеджер секретов. В этой среде используй настроенный setec и `python3 ~/.agents/common/scripts/agent_secrets.py -- <команда>`; секреты в Git не добавляются.

| Переменная | Назначение |
| --- | --- |
| `DOOMPILE_PUBLIC_URL` | HTTPS origin без `/doompile` |
| `DOOMPILE_DATA_PATH` | Постоянная папка SQLite |
| `DOOMPILE_S3_DATA_PATH` | Постоянная папка объектного хранилища для аудио и изображений |
| `DOOMPILE_MACOS_RELEASES_PATH` | Публичные подписанные Mac releases |
| `DOOMPILE_S3_ACCESS_KEY`, `DOOMPILE_S3_SECRET_KEY` | Доступ к приватному хранилищу |
| `DOOMPILE_YANDEX_CLIENT_ID`, `DOOMPILE_YANDEX_CLIENT_SECRET` | OAuth Яндекса |
| `DOOMPILE_GOOGLE_CLIENT_ID`, `DOOMPILE_GOOGLE_CLIENT_SECRET` | OAuth Google |

Зарегистрируй callback `/api/auth/yandex/callback` или `/api/auth/google/callback` на своём origin. Подробности — в [настройке входа](authentication.md).

```sh
docker compose -f infra/compose.yml up -d --build --wait
```

Проксируй HTTPS origin на приватный `127.0.0.1:3102`. Проверь `/api/health`, открой `/doompile`. Порты приложения, SQLite и MinIO остаются приватными. Настройку двух окружений, обновления и проверяемые резервные копии смотри в [эксплуатации](server-operations.md).

## Клиенты

- Веб: `/doompile`.
- [iOS](../apps/ios/README.md): приложение через TestFlight.
- [macOS](../apps/macos/README.md): подписанная сборка с автообновлением.

Из браузерных расширений сохранена только подмена поиска в Safari на iOS. Выбор поисковой системы находится в настройках iOS-приложения. Также на iPhone можно отправить материал в инбокс через системное меню «Поделиться».
