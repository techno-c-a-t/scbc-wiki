# SCBC Wiki Hub (VPS Docker Orchestrator)

Контейнеризированный хаб для `scbc-wiki-content` и `scbc-wiki`:
- **Fail-closed PR-проверка** (`wiki-hub/verify`): проверяет латинские пути, YAML frontmatter, запрещает `<script>`/`<iframe>`/`CNAME`/`.github/` и большие файлы. Если VPS недоступен, GitHub Ruleset блокирует мерж PR в `main`, при этом сайт на GitHub Pages остаётся онлайн 24/7.
- **Автодеплой**: на `push` в `main` контент-репо обновляет зеркальный бэкап и отправляет `repository_dispatch` в `scbc-wiki`.
- **Бэкапы и мониторинг**: регулярные `git mirror` + `.tar.gz` архивы в Docker volume `wiki_backups` и HTTP-проверка `https://wiki.technocat.cc` с опциональными алертами в Telegram.

## Запуск на VPS

```bash
cp .env.example .env
# Заполните GITHUB_TOKEN, GITHUB_WEBHOOK_SECRET (и при желании TELEGRAM_*)
docker compose up -d --build
curl http://127.0.0.1:8090/health
```

Пробросьте `127.0.0.1:8090` наружу через ваш reverse proxy (Caddy/Nginx) или Cloudflare Tunnel для URL вебхука `https://<your-hub-domain>/webhook`.

## Настройка GitHub

1. **Webhook в `scbc-wiki-content`**: Payload URL `https://<your-hub-domain>/webhook`, Content type `application/json`, Secret = `GITHUB_WEBHOOK_SECRET`, события: `Pull requests` и `Pushes`.
2. **Ruleset / Branch Protection для `main` в `scbc-wiki-content`**:
   - Require a pull request before merging
   - Require status checks to pass: `wiki-hub/verify`
