# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# Stage 1: Base Node dependencies (shared by dev & prod builder)
# ---------------------------------------------------------------------------
FROM node:22-alpine AS deps

WORKDIR /app
COPY scbc-wiki/package.json scbc-wiki/package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---------------------------------------------------------------------------
# Stage 2: Dev server target (`docker compose --profile dev up`)
# ---------------------------------------------------------------------------
FROM deps AS dev

COPY scbc-wiki/ ./
EXPOSE 8080 3001
CMD ["node", "--no-deprecation", "./quartz/bootstrap-cli.mjs", "build", "-d", "/content", "--serve", "--port", "8080", "--wsPort", "3001"]

# ---------------------------------------------------------------------------
# Stage 3: Production static builder
# ---------------------------------------------------------------------------
FROM deps AS builder

ARG CONTENT_DIR=scbc-wiki-content
COPY scbc-wiki/ ./
COPY ${CONTENT_DIR}/ ./content/

RUN node --no-deprecation ./quartz/bootstrap-cli.mjs build && cp CNAME public/CNAME

# ---------------------------------------------------------------------------
# Stage 4: Unprivileged Nginx runtime serving static Quartz output on :8080
# ---------------------------------------------------------------------------
FROM nginxinc/nginx-unprivileged:1.27-alpine AS prod

COPY --from=builder /app/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/public /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null 2>&1 || exit 1
