  # SCBC Wiki (Engine)

Движок **SCBC Wiki** на базе [Quartz v4](https://quartz.jzhao.xyz/) с редакционно-майнкрафтовой темой **«Полированный сланец и пергамент картографа»**. Контент вынесен в отдельный публичный репозиторий [`techno-c-a-t/scbc-wiki-content`](https://github.com/techno-c-a-t/scbc-wiki-content).

## Локальный запуск (Node.js)

```bash
npm install
npm run dev          # локальный сервер с контентом из ../scbc-wiki-content
npm run build:local  # сборка в public/ + копирование CNAME
```

## Запуск в Docker (Статический Quartz + Wiki Daemon)

Стек состоит из двух контейнеров:
1. **`scbc-wiki`** — статический сайт на `nginxinc/nginx-unprivileged` (раздаёт публичные страницы `public` и проксирует `/api/*` к демону).
2. **`wiki-daemon`** — Python-демон авторизации, приватных групп и коммитов правок (SQLite + Git-репозитории, без внешних зависимостей).

```bash
# Сборка и запуск полного стека (по умолчанию 127.0.0.1:8080, порт можно задать через WIKI_PORT)
WIKI_PORT=8085 docker compose up -d --build

# Локальный dev-сервер с live-reload (подключает ../scbc-wiki-content)
docker compose --profile dev up --build
```

### Аккаунты, группы и роли

- **Базовая группа (`public`)**: все статьи без явной групповой метки. Любой посетитель (включая неавторизованных) автоматически является `viewer` этой группы.
- **Приватные группы** (например, предсозданная `staff` — «Команда SCBC»): хранятся и отдаются только демоном `wiki-daemon`.
- **Роли в контексте группы**: `viewer` (чтение), `editor` (чтение + редактирование/создание статей в веб-редакторе), `admin` (редактор + назначение ролей и добавление участников в группе; админ `public` также может создавать новые группы).
- **Экономия трафика и токены**: JWT Access-токен (~15 мин) + Refresh-токен в `HttpOnly`-куке с ротацией. Демон вызывается только при логине/обновлении сессии (фоновая дельта-синхронизация через `ETag`/`304 Not Modified`) и при сохранении правок / открытии админки.
- **Стартовый аккаунт администратора** (сидируется при первом запуске):
  - Логин: `technocat`
  - Пароль: `scbc-admin-2026` (можно переопределить через переменную окружения `WIKI_ADMIN_PASSWORD`)
  - Роли: `admin` в `public` и `admin` в `staff`.

## Кастомизация (upgrade-safe для `npx quartz update`)

Все изменения вынесены так, чтобы не конфликтовать с ядром Quartz:
- `quartz.config.ts` / `quartz.layout.ts` — палитры, шрифты (`Unbounded`, `Onest`, `Golos Text`, `JetBrains Mono`), макет, локализация.
- `quartz/styles/scbc/_minecraft.scss` — токены, микро-фаски Ore UI, рамки-слоты инвентаря и пиксельные SVG-иконки callout-блоков.
- `quartz/components/scbc/BrandTitle.tsx` и `ScbcGraph.tsx` — фирменный воксельный логотип и интерактивный Canvas 2D граф связей (работает без WebGPU/WebGL).
- `quartz/components/scbc/ScbcAuth.tsx` — вход, сессии, фоновая синхронизация приватных групп, инъекция закрытых разделов в Проводник и панель управления группами.
- `quartz/components/scbc/ScbcEditor.tsx` — встроенный веб-редактор Markdown (структурированный frontmatter, split live-превью, тулбар, пикер `[[вики-ссылок]]`, callout-блоки Quartz, коммит в Git).
- `quartz/plugins/scbc/ScbcHead.tsx` — `color-scheme` и `theme-color`.
- `quartz/static/icon.png` — пиксельная эмблема SCBC (favicon + OG-карточки).
- `ops/wiki-daemon/` — бэкенд-демон авторизации, RBAC, хранения приватных групп и Git-коммитов.

## Деплой (`wiki.technocat.cc`)

1. **GitHub Pages**: в настройках репозитория `techno-c-a-t/scbc-wiki` выбрать `Settings -> Pages -> Source: GitHub Actions` и указать Custom domain `wiki.technocat.cc`.
2. **Cloudflare DNS**: добавить запись `CNAME` для `wiki` -> `techno-c-a-t.github.io`.
3. **VPS `wiki-hub`**: см. [`ops/wiki-hub/README.md`](ops/wiki-hub/README.md).
4. **SSH-ключи**: можно настроить через `setup_git_ssh.sh` в корне `Projects/`.
