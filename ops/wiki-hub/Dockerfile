FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /usr/sbin/nologin wikihub

WORKDIR /app
COPY hub.py /app/hub.py

RUN mkdir -p /backups /tmp/wikihub \
    && chown -R wikihub:wikihub /app /backups /tmp/wikihub

USER wikihub
EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8090/health', timeout=3)"

CMD ["python3", "-u", "/app/hub.py"]
