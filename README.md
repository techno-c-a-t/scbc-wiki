# SCBC Wiki (Engine)

Движок **SCBC Wiki** на базе [Quartz v4](https://quartz.jzhao.xyz/) с редакционно-майнкрафтовой темой **«Полированный сланец и пергамент картографа»**. Контент вынесен в отдельный публичный репозиторий [`techno-c-a-t/scbc-wiki-content`](https://github.com/techno-c-a-t/scbc-wiki-content).

## Локальный запуск (Node.js)

```bash
npm install
npm run dev          # локальный сервер с контентом из ../scbc-wiki-content
npm run build:local  # сборка в public/ + копирование CNAME
```

## Запуск в Docker

```bash
# Сборка и запуск готового статического сайта (Nginx unprivileged на :8080)
docker compose up -d --build

# Локальный dev-сервер с live-reload (подключает ../scbc-wiki-content)
docker compose --profile dev up --build
```

## Кастомизация (upgrade-safe для `npx quartz update`)

Все изменения вынесены так, чтобы не конфликтовать с ядром Quartz:
- `quartz.config.ts` / `quartz.layout.ts` — палитры, шрифты (`Unbounded`, `Onest`, `Golos Text`, `JetBrains Mono`), макет, локализация.
- `quartz/styles/scbc/_minecraft.scss` — токены, микро-фаски Ore UI, рамки-слоты инвентаря и пиксельные SVG-иконки callout-блоков.
- `quartz/components/scbc/BrandTitle.tsx` и `ScbcGraph.tsx` — фирменный воксельный логотип и интерактивный Canvas 2D граф связей (работает без WebGPU/WebGL).
- `quartz/plugins/scbc/ScbcHead.tsx` — `color-scheme` и `theme-color`.
- `quartz/static/icon.png` — пиксельная эмблема SCBC (favicon + OG-карточки).

## Деплой (`wiki.technocat.cc`)

1. **GitHub Pages**: в настройках репозитория `techno-c-a-t/scbc-wiki` выбрать `Settings -> Pages -> Source: GitHub Actions` и указать Custom domain `wiki.technocat.cc`.
2. **Cloudflare DNS**: добавить запись `CNAME` для `wiki` -> `techno-c-a-t.github.io`.
3. **VPS `wiki-hub`**: см. [`ops/wiki-hub/README.md`](ops/wiki-hub/README.md).
4. **SSH-ключи**: можно настроить через `setup_git_ssh.sh` в корне `Projects/`.
