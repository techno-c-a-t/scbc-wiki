# SCBC Wiki (Engine)

Движок **SCBC Wiki** на базе [Quartz v4](https://quartz.jzhao.xyz/). Контент вынесен в отдельный публичный репозиторий [`techno-c-a-t/scbc-wiki-content`](https://github.com/techno-c-a-t/scbc-wiki-content).

## Локальный запуск

```bash
npm install
npm run dev          # локальный сервер с контентом из ../scbc-wiki-content
npm run build:local  # сборка в public/ + копирование CNAME
```

## Деплой (`wiki.technocat.cc`)

1. **GitHub Pages**: в настройках репозитория `techno-c-a-t/scbc-wiki` выбрать `Settings -> Pages -> Source: GitHub Actions` и указать Custom domain `wiki.technocat.cc`.
2. **Cloudflare DNS**: добавить запись `CNAME` для `wiki` -> `techno-c-a-t.github.io`.
3. **VPS `wiki-hub`**: см. [`ops/wiki-hub/README.md`](ops/wiki-hub/README.md).
4. **SSH-ключи**: можно настроить через `setup_git_ssh.sh` в корне `Projects/`.
