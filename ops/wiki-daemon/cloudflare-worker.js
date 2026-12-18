/**
 * Cloudflare Worker для SCBC Wiki (same-origin прокси /api/* и фолбек /assets/uploads/*).
 *
 * Маршруты (Workers Routes в Cloudflare):
 *   1) wiki.technocat.cc/api/*
 *   2) wiki.technocat.cc/assets/uploads/*
 *
 * Обычные страницы вики не попадают в Worker — их отдаёт GitHub Pages напрямую.
 */

const VPS_API_ORIGIN = "https://api.wiki.technocat.cc";

export default {
  async fetch(request) {
    const url = new URL(request.url);

    // 1. Все запросы к API (/api/*) отправляем напрямую в wiki-daemon на VPS
    if (url.pathname.startsWith("/api/")) {
      const target = new URL(url.pathname + url.search, VPS_API_ORIGIN);
      return fetch(new Request(target, request));
    }

    // 2. Свежезагруженные картинки (/assets/uploads/*):
    // сначала пробуем статику с GitHub Pages, при 404 берём с VPS до завершения пересборки
    if (url.pathname.startsWith("/assets/uploads/")) {
      const staticRes = await fetch(request);
      if (staticRes.ok) {
        return staticRes;
      }
      const rel = url.pathname.slice("/assets/".length);
      const fallbackUrl = new URL(`/api/assets/public/${rel}`, VPS_API_ORIGIN);
      return fetch(fallbackUrl, { method: request.method });
    }

    return fetch(request);
  },
};
