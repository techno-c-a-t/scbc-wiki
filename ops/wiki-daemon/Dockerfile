FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir pillow \
    && useradd --uid 1000 --create-home --shell /usr/sbin/nologin wikidaemon \
    && git config --system --add safe.directory '*' \
    && git config --system user.name "SCBC Wiki Daemon" \
    && git config --system user.email "daemon@scbc.local"

WORKDIR /app
COPY daemon.py md_render.py /app/

RUN mkdir -p /data /repo/public \
    && chown -R wikidaemon:wikidaemon /app /data /repo

USER wikidaemon

RUN git config --global --add safe.directory '*' \
    && git config --global user.name "SCBC Wiki Daemon" \
    && git config --global user.email "daemon@scbc.local"

EXPOSE 8091

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8091/api/health', timeout=3)"

CMD ["python3", "-u", "/app/daemon.py"]
