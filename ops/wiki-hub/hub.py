#!/usr/bin/env python3
"""
SCBC Wiki Hub — Dockerized orchestrator, fail-closed PR verifier, backup runner, and watchdog.
Uses only Python stdlib + git CLI.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

PORT = int(os.environ.get("PORT", "8090"))
ENGINE_REPO = os.environ.get("ENGINE_REPO", "techno-c-a-t/scbc-wiki")
CONTENT_REPO = os.environ.get("CONTENT_REPO", "techno-c-a-t/scbc-wiki-content")
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")
WEBHOOK_SECRET = os.environ.get("GITHUB_WEBHOOK_SECRET", "")
WIKI_URL = os.environ.get("WIKI_URL", "https://wiki.technocat.cc")
BACKUP_DIR = Path(os.environ.get("BACKUP_DIR", "/backups"))
BACKUP_INTERVAL_SEC = int(os.environ.get("BACKUP_INTERVAL_SEC", "21600"))
HEALTHCHECK_INTERVAL_SEC = int(os.environ.get("HEALTHCHECK_INTERVAL_SEC", "300"))
BACKUP_RETENTION = int(os.environ.get("BACKUP_RETENTION", "14"))
MAX_FILE_SIZE_BYTES = int(os.environ.get("MAX_FILE_SIZE_MB", "5")) * 1024 * 1024
TELEGRAM_BOT_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_CHAT_ID = os.environ.get("TELEGRAM_CHAT_ID", "")

FORBIDDEN_PATHS = {"CNAME", ".github", ".gitmodules"}
UNSAFE_HTML_RE = re.compile(
    r"(<\s*script\b|<\s*iframe\b|<\s*object\b|<\s*embed\b|javascript\s*:|\bon(?:error|load|click|mouseover)\s*=)",
    re.IGNORECASE,
)

STATE: dict[str, Any] = {
    "ok": True,
    "last_backup": None,
    "last_webhook": None,
    "site_status": None,
    "site_checked_at": None,
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def verify_signature(secret: str, body: bytes, sig_header: str | None) -> bool:
    if not secret or not sig_header or not sig_header.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig_header)


def validate_pr_files(repo_dir: Path, changed_files: list[str]) -> tuple[bool, list[str]]:
    """Validate changed files in a content PR. Returns (passed, errors)."""
    errors: list[str] = []
    for rel in changed_files:
        rel_norm = rel.strip("/")
        if not rel_norm:
            continue
        if ".." in rel_norm.split("/"):
            errors.append(f"Path traversal not allowed: {rel}")
            continue
        if not rel_norm.isascii() or " " in rel_norm:
            errors.append(f"Use ASCII/Latin slug without spaces: {rel}")
        top = rel_norm.split("/", 1)[0]
        if top in FORBIDDEN_PATHS or rel_norm.startswith(".github/"):
            errors.append(f"Forbidden path in content repo: {rel}")
            continue

        full_path = repo_dir / rel_norm
        if not full_path.exists() or not full_path.is_file():
            continue

        size = full_path.stat().st_size
        if size > MAX_FILE_SIZE_BYTES:
            errors.append(f"File exceeds size limit ({size} bytes): {rel}")

        if full_path.suffix.lower() == ".md" and rel_norm not in {"README.md"}:
            try:
                text = full_path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                errors.append(f"Markdown must be UTF-8: {rel}")
                continue
            if not text.startswith("---\n"):
                errors.append(f"Missing YAML frontmatter: {rel}")
            else:
                end_idx = text.find("\n---", 4)
                if end_idx == -1:
                    errors.append(f"Unclosed YAML frontmatter: {rel}")
                else:
                    fm = text[4:end_idx]
                    if not re.search(r"^title\s*:", fm, re.MULTILINE):
                        errors.append(f"Frontmatter missing 'title': {rel}")
            if UNSAFE_HTML_RE.search(text):
                errors.append(f"Unsafe HTML/JS pattern detected: {rel}")

    return len(errors) == 0, errors


def github_api(method: str, path: str, payload: dict[str, Any] | None = None) -> tuple[int, Any]:
    url = f"https://api.github.com{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "scbc-wiki-hub/1.0",
    }
    if GITHUB_TOKEN:
        headers["Authorization"] = f"Bearer {GITHUB_TOKEN}"
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        return e.code, {"error": e.read().decode("utf-8", errors="replace")}


def post_commit_status(sha: str, state: str, description: str) -> None:
    if not GITHUB_TOKEN:
        return
    github_api(
        "POST",
        f"/repos/{CONTENT_REPO}/statuses/{sha}",
        {
            "state": state,
            "context": "wiki-hub/verify",
            "description": description[:140],
        },
    )


def trigger_engine_deploy() -> None:
    if not GITHUB_TOKEN:
        return
    code, resp = github_api(
        "POST",
        f"/repos/{ENGINE_REPO}/dispatches",
        {"event_type": "content-updated"},
    )
    print(f"[dispatch] {ENGINE_REPO} -> HTTP {code} {resp}")


def send_telegram(text: str) -> None:
    if not TELEGRAM_BOT_TOKEN or not TELEGRAM_CHAT_ID:
        return
    url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
    data = json.dumps({"chat_id": TELEGRAM_CHAT_ID, "text": text}).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"}, method="POST")
    try:
        urllib.request.urlopen(req, timeout=10).read()
    except Exception as exc:
        print(f"[telegram] failed: {exc}")


def run_backup() -> None:
    mirrors = BACKUP_DIR / "mirrors"
    snaps = BACKUP_DIR / "snapshots"
    mirrors.mkdir(parents=True, exist_ok=True)
    snaps.mkdir(parents=True, exist_ok=True)

    for repo in (ENGINE_REPO, CONTENT_REPO):
        name = repo.split("/")[-1]
        mirror_path = mirrors / f"{name}.git"
        url = f"https://github.com/{repo}.git"
        if mirror_path.exists():
            subprocess.run(["git", "-C", str(mirror_path), "remote", "update", "--prune"], check=False)
        else:
            subprocess.run(["git", "clone", "--mirror", url, str(mirror_path)], check=False)

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    archive = snaps / f"scbc-wiki-backup-{stamp}.tar.gz"
    with tarfile.open(archive, "w:gz") as tar:
        tar.add(mirrors, arcname="mirrors")

    archives = sorted(snaps.glob("scbc-wiki-backup-*.tar.gz"))
    for old in archives[:-BACKUP_RETENTION]:
        old.unlink(missing_ok=True)

    STATE["last_backup"] = now_iso()
    print(f"[backup] completed: {archive.name}")


def handle_pull_request(payload: dict[str, Any]) -> None:
    pr = payload.get("pull_request", {})
    sha = pr.get("head", {}).get("sha")
    number = payload.get("number")
    if not sha or not number:
        return

    post_commit_status(sha, "pending", "Running wiki-hub content verification...")
    code, files_data = github_api("GET", f"/repos/{CONTENT_REPO}/pulls/{number}/files?per_page=100")
    if code != 200 or not isinstance(files_data, list):
        post_commit_status(sha, "error", f"Failed to fetch PR files (HTTP {code})")
        return

    changed = [f["filename"] for f in files_data if f.get("status") != "removed"]
    with tempfile.TemporaryDirectory(prefix="wikihub-pr-") as tmp:
        tmp_path = Path(tmp)
        repo_url = f"https://github.com/{CONTENT_REPO}.git"
        subprocess.run(["git", "clone", "--depth", "1", repo_url, str(tmp_path)], check=False)
        subprocess.run(["git", "-C", str(tmp_path), "fetch", "--depth", "1", "origin", sha], check=False)
        subprocess.run(["git", "-C", str(tmp_path), "checkout", sha], check=False)
        ok, errs = validate_pr_files(tmp_path, changed)

    if ok:
        post_commit_status(sha, "success", f"Verified {len(changed)} file(s)")
    else:
        post_commit_status(sha, "failure", errs[0])
        print(f"[pr #{number}] failed: {errs}")


class HubHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path == "/health":
            body = json.dumps(STATE).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self) -> None:
        if self.path != "/webhook":
            self.send_response(404)
            self.end_headers()
            return
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        if not verify_signature(WEBHOOK_SECRET, body, self.headers.get("X-Hub-Signature-256")):
            self.send_response(401)
            self.end_headers()
            return

        event = self.headers.get("X-GitHub-Event", "")
        payload = json.loads(body.decode("utf-8"))
        STATE["last_webhook"] = now_iso()

        if event == "pull_request" and payload.get("action") in {"opened", "synchronize", "reopened"}:
            threading.Thread(target=handle_pull_request, args=(payload,), daemon=True).start()
        elif event == "push" and payload.get("ref") == "refs/heads/main":
            threading.Thread(target=lambda: (run_backup(), trigger_engine_deploy()), daemon=True).start()

        self.send_response(202)
        self.end_headers()

    def log_message(self, format: str, *args: Any) -> None:
        print(f"[http] {self.address_string()} - {format % args}")


def watchdog_loop() -> None:
    prev_ok = True
    while True:
        try:
            req = urllib.request.Request(WIKI_URL, method="HEAD", headers={"User-Agent": "scbc-wiki-watchdog/1.0"})
            with urllib.request.urlopen(req, timeout=10) as resp:
                STATE["site_status"] = resp.status
                is_ok = 200 <= resp.status < 400
        except Exception as exc:
            STATE["site_status"] = str(exc)
            is_ok = False
        STATE["site_checked_at"] = now_iso()
        if not is_ok and prev_ok:
            send_telegram(f"ALERT: {WIKI_URL} unreachable ({STATE['site_status']})")
        elif is_ok and not prev_ok:
            send_telegram(f"RECOVERED: {WIKI_URL} is back online (HTTP {STATE['site_status']})")
        prev_ok = is_ok
        time.sleep(HEALTHCHECK_INTERVAL_SEC)


def backup_loop() -> None:
    while True:
        try:
            run_backup()
        except Exception as exc:
            print(f"[backup] error: {exc}")
        time.sleep(BACKUP_INTERVAL_SEC)


if __name__ == "__main__":
    threading.Thread(target=backup_loop, daemon=True).start()
    threading.Thread(target=watchdog_loop, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), HubHandler)
    print(f"[wiki-hub] listening on :{PORT}")
    server.serve_forever()
