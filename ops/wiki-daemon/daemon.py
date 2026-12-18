#!/usr/bin/env python3
"""
SCBC Wiki Daemon — Auth, RBAC, Private Git Repos, Delta Sync & Article Editor API.
Uses Python 3.12 stdlib + git CLI only (zero pip dependencies).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import secrets
import shlex
import sqlite3
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from email.parser import BytesParser
from email.policy import default as email_default_policy
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

try:
    from PIL import Image, ImageOps, UnidentifiedImageError

    Image.MAX_IMAGE_PIXELS = 40_000_000
    HAS_PILLOW = True
except ImportError:  # pragma: no cover
    Image = None  # type: ignore[assignment]
    ImageOps = None  # type: ignore[assignment]
    UnidentifiedImageError = Exception  # type: ignore[assignment,misc]
    HAS_PILLOW = False

# Ensure sibling md_render module is importable regardless of cwd
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

import md_render  # noqa: E402

ACCESS_TOKEN_TTL = 900  # 15 minutes
REFRESH_TOKEN_TTL = 14 * 24 * 3600  # 14 days (1209600s)
MAX_ARTICLE_BYTES = 2 * 1024 * 1024  # 2 MB
MAX_REQUEST_BYTES = 4 * 1024 * 1024  # 4 MB JSON body limit
MAX_IMAGE_RAW_BYTES = 16 * 1024 * 1024  # 16 MB max input image before compression
MAX_IMAGE_COMPRESSED_BYTES = 4 * 1024 * 1024  # 4 MB strict limit after JPG 1920x1080 compression
MAX_UPLOAD_REQUEST_BYTES = 18 * 1024 * 1024  # 18 MB multipart envelope ceiling
MAX_IMAGE_DIMENSIONS = (1920, 1080)
ALLOWED_ASSET_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}

VALID_ROLES = {"viewer", "editor", "admin"}
MEMBER_ACTIONS = {"viewer", "editor", "admin", "remove"}
FORBIDDEN_PATH_NAMES = {"cname", ".github", ".git", ".gitmodules", "license", "license.txt"}

SLUG_SAFE_RE = re.compile(r"^[A-Za-z0-9/_-]+$")
USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{2,48}$")
GROUP_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,31}$")

UNSAFE_CONTENT_RE = re.compile(
    r"(<\s*script\b|<\s*iframe\b|<\s*object\b|<\s*embed\b|javascript\s*:|\bon(?:error|load|click|mouseover|focus|input|submit|toggle|animationstart)\s*=)",
    re.IGNORECASE,
)

# Seeded Russian Markdown articles for the private `staff` group
STAFF_SEED_ARTICLES: dict[str, dict[str, Any]] = {
    "staff/index": {
        "title": "Раздел команды SCBC",
        "tags": ["staff"],
        "body": (
            "Закрытый рабочий раздел для участников команды и администрации **SCBC**.\n\n"
            "> [!info] О доступе\n"
            "> Документы в этом разделе хранятся в приватном Git-репозитории и доступны только "
            "авторизованным участникам группы `staff`.\n\n"
            "## Внутренние документы\n\n"
            "- [[staff/server-ops|Регламент сервера и техподдержки]] — порядок обслуживания сервера, "
            "бэкапов и действий при инцидентах.\n"
            "- [[staff/moderation-rules|Правила модерации и заявок]] — критерии приёма заявок и "
            "разбор спорных ситуаций.\n"
        ),
    },
    "staff/server-ops": {
        "title": "Регламент сервера и техподдержки",
        "tags": ["staff", "ops"],
        "body": (
            "Базовый регламент эксплуатации игрового сервера и веб-инфраструктуры **SCBC**.\n\n"
            "> [!warning] Перед техническими работами\n"
            "> Всегда предупреждайте игроков в Discord минимум за 15 минут до перезагрузки и "
            "убедитесь, что свежая резервная копия мира успешно создана.\n\n"
            "## Дежурный чек-лист\n\n"
            "1. Проверить статус контейнеров, доступность `wiki` и свободное место на диске.\n"
            "2. Сверить время последнего бэкапа мира и базы данных.\n"
            "3. Зафиксировать внесённые изменения в журнале техподдержки.\n\n"
            "| Компонент | Ответственный | Резервное копирование |\n"
            "| --- | --- | --- |\n"
            "| Игровой сервер | Техадмин | Ежедневно |\n"
            "| SCBC Wiki | Техадмин | Git + снапшоты каждые 6 часов |\n"
        ),
    },
    "staff/moderation-rules": {
        "title": "Правила модерации и заявок",
        "tags": ["staff", "moderation"],
        "body": (
            "Единые принципы рассмотрения заявок на вступление и модерации площадок **SCBC**.\n\n"
            "> [!tip] Принцип прозрачности\n"
            "> Любое спорное решение фиксируется в закрытом канале команды с указанием причины и "
            "ссылкой на контекст.\n\n"
            "## Проверка заявок\n\n"
            "- Проверить активность канала или портфолио заявителя (YouTube, Twitch, арты, скины, рендеры).\n"
            "- Убедиться в отсутствии нарушений правил сообщества и конфликтов с участниками.\n"
            "- Дать обратную связь кандидату в течение 48 часов.\n\n"
            "## Эскалация инцидентов\n\n"
            "1. Предупреждение в личных сообщениях или профильном канале.\n"
            "2. Временное ограничение доступа при повторном нарушении.\n"
            "3. Исключение по согласованию с руководством сообщества.\n"
        ),
    },
}


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def now_iso() -> str:
    return now_utc().replace(microsecond=0).isoformat()


def mtime_iso(path: Path) -> str:
    ts = path.stat().st_mtime
    return datetime.fromtimestamp(ts, tz=timezone.utc).replace(microsecond=0).isoformat()


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"{salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        salt_hex, hash_hex = stored_hash.split("$", 1)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
    except (ValueError, TypeError):
        return False
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return hmac.compare_digest(dk, expected)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    pad = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + pad)


def jwt_encode(payload: dict[str, Any], secret: bytes) -> str:
    header = {"alg": "HS256", "typ": "JWT"}
    h_b64 = _b64url_encode(json.dumps(header, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    p_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    signing_input = f"{h_b64}.{p_b64}".encode("ascii")
    sig = hmac.new(secret, signing_input, hashlib.sha256).digest()
    return f"{h_b64}.{p_b64}.{_b64url_encode(sig)}"


def jwt_decode(token: str, secret: bytes, expected_type: str | None = None) -> dict[str, Any] | None:
    try:
        parts = token.split(".")
        if len(parts) != 3:
            return None
        h_b64, p_b64, s_b64 = parts
        header = json.loads(_b64url_decode(h_b64).decode("utf-8"))
        if header.get("alg") != "HS256":
            return None
        signing_input = f"{h_b64}.{p_b64}".encode("ascii")
        expected_sig = hmac.new(secret, signing_input, hashlib.sha256).digest()
        actual_sig = _b64url_decode(s_b64)
        if not hmac.compare_digest(expected_sig, actual_sig):
            return None
        payload = json.loads(_b64url_decode(p_b64).decode("utf-8"))
        if not isinstance(payload, dict):
            return None
        exp = payload.get("exp")
        if not isinstance(exp, (int, float)) or time.time() >= exp:
            return None
        if expected_type is not None and payload.get("type") != expected_type:
            return None
        return payload
    except Exception:
        return None


def validate_slug(raw_slug: str) -> tuple[bool, str]:
    """Validate and normalize an article slug. Returns (ok, normalized_slug_or_error)."""
    if not isinstance(raw_slug, str):
        return False, "Slug must be a string"
    slug = raw_slug.strip().strip("/")
    if slug.endswith(".md"):
        slug = slug[:-3]
    if not slug:
        return False, "Slug cannot be empty"
    if not slug.isascii():
        return False, "Slug must use ASCII characters only"
    if any(ch.isspace() for ch in slug):
        return False, "Slug cannot contain spaces"
    if ".." in slug or "\\" in slug:
        return False, "Path traversal is not allowed"
    if not SLUG_SAFE_RE.fullmatch(slug):
        return False, "Slug may contain only letters, digits, '/', '-', and '_'"

    segments = slug.split("/")
    for seg in segments:
        if not seg or seg in {".", ".."} or seg.startswith("."):
            return False, f"Invalid path segment in slug: {seg!r}"
        if seg.lower() in FORBIDDEN_PATH_NAMES:
            return False, f"Forbidden path: {seg}"
    return True, slug


def has_unsafe_content(*texts: str) -> bool:
    for text in texts:
        if text and UNSAFE_CONTENT_RE.search(text):
            return True
    return False


def has_valid_image_magic(data: bytes) -> bool:
    if len(data) < 12:
        return False
    if data[:3] == b"\xff\xd8\xff":  # JPEG
        return True
    if data[:8] == b"\x89PNG\r\n\x1a\n":  # PNG
        return True
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":  # WebP
        return True
    if data[:6] in (b"GIF87a", b"GIF89a"):  # GIF
        return True
    return False


class APIError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


class WikiDaemonApp:
    """Core state, SQLite storage, Git repo management, and business logic."""

    def __init__(
        self,
        data_dir: Path,
        public_repo_dir: Path,
        admin_password: str = "scbc-admin-2026",
        jwt_secret: str = "",
        allowed_origin: str = "",
        cookie_secure: bool = False,
        public_auto_push: bool = False,
        public_git_remote: str = "origin",
        public_git_branch: str = "main",
        public_ssh_key_path: str = "",
    ) -> None:
        self.data_dir = Path(data_dir)
        self.public_repo_dir = Path(public_repo_dir)
        self.private_repos_dir = self.data_dir / "private-repos"
        self.db_path = self.data_dir / "wiki.db"
        self.overrides_path = self.data_dir / "public_overrides.json"
        self.deleted_public_path = self.data_dir / "public_deleted.json"
        self.admin_password = admin_password or "scbc-admin-2026"
        self.allowed_origins = [o.strip() for o in allowed_origin.split(",") if o.strip()]
        self.cookie_secure = cookie_secure
        self.public_auto_push = public_auto_push
        self.public_git_remote = (public_git_remote or "origin").strip()
        self.public_git_branch = (public_git_branch or "main").strip()
        self.public_ssh_key_path = (public_ssh_key_path or "").strip()

        self._db_lock = threading.RLock()
        self._git_lock = threading.RLock()

        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.private_repos_dir.mkdir(parents=True, exist_ok=True)

        self.jwt_secret = self._load_or_create_jwt_secret(jwt_secret)
        self._init_db()
        self._seed_defaults()

    def _load_or_create_jwt_secret(self, configured: str) -> bytes:
        if configured:
            return configured.encode("utf-8")
        secret_file = self.data_dir / ".jwt_secret"
        if secret_file.exists():
            raw = secret_file.read_text(encoding="utf-8").strip()
            if raw:
                return raw.encode("utf-8")
        generated = secrets.token_hex(32)
        secret_file.write_text(generated + "\n", encoding="utf-8")
        try:
            os.chmod(secret_file, 0o600)
        except OSError:
            pass
        return generated.encode("utf-8")

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _init_db(self) -> None:
        with self._db_lock, self._connect() as conn:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT UNIQUE NOT NULL,
                    password_hash TEXT NOT NULL,
                    display_name TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS groups (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    is_public INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS group_members (
                    user_id INTEGER NOT NULL,
                    group_id TEXT NOT NULL,
                    role TEXT NOT NULL CHECK(role IN ('viewer', 'editor', 'admin')),
                    PRIMARY KEY (user_id, group_id),
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS refresh_tokens (
                    jti TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    expires_at TEXT NOT NULL,
                    revoked INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                """
            )
            conn.commit()

    def _git_env(self) -> dict[str, str]:
        env = dict(os.environ)
        if self.public_ssh_key_path:
            key_path = Path(self.public_ssh_key_path)
            if key_path.exists():
                known_hosts = self.data_dir / "known_hosts"
                env["GIT_SSH_COMMAND"] = (
                    f"ssh -i {shlex.quote(str(key_path))} "
                    "-o IdentitiesOnly=yes "
                    "-o StrictHostKeyChecking=accept-new "
                    f"-o UserKnownHostsFile={shlex.quote(str(known_hosts))}"
                )
        return env

    def _run_git(self, repo_dir: Path, args: list[str], check: bool = True) -> subprocess.CompletedProcess[str]:
        cmd = [
            "git",
            "-c",
            "safe.directory=*",
            "-c",
            "user.name=SCBC Wiki Daemon",
            "-c",
            "user.email=daemon@scbc.local",
            *args,
        ]
        return subprocess.run(
            cmd,
            cwd=str(repo_dir),
            env=self._git_env(),
            capture_output=True,
            text=True,
            check=check,
        )

    def _git_pull_public_if_enabled(self, repo_root: Path) -> None:
        if not self.public_auto_push or not (repo_root / ".git").exists():
            return
        res = self._run_git(
            repo_root,
            ["pull", "--rebase", "--autostash", self.public_git_remote, self.public_git_branch],
            check=False,
        )
        if res.returncode != 0:
            sys.stderr.write(
                f"[{now_iso()}] WARN public git pull failed: {res.stderr.strip() or res.stdout.strip()}\n"
            )

    def _git_push_public_if_enabled(self, repo_root: Path) -> tuple[bool, str | None]:
        if not self.public_auto_push or not (repo_root / ".git").exists():
            return False, None
        res = self._run_git(
            repo_root,
            ["push", self.public_git_remote, self.public_git_branch],
            check=False,
        )
        if res.returncode == 0:
            return True, None
        err_msg = (res.stderr or res.stdout or "git push failed").strip()
        sys.stderr.write(f"[{now_iso()}] WARN public git push failed: {err_msg}\n")
        return False, err_msg

    def _init_private_repo(self, group_id: str) -> Path:
        repo_dir = self.private_repos_dir / group_id
        repo_dir.mkdir(parents=True, exist_ok=True)
        with self._git_lock:
            if not (repo_dir / ".git").exists():
                res = self._run_git(repo_dir, ["init", "-b", "main"], check=False)
                if res.returncode != 0:
                    self._run_git(repo_dir, ["init"])
                    self._run_git(repo_dir, ["checkout", "-B", "main"])
                self._run_git(repo_dir, ["config", "user.name", "SCBC Wiki Daemon"])
                self._run_git(repo_dir, ["config", "user.email", "daemon@scbc.local"])
        return repo_dir

    def _seed_defaults(self) -> None:
        with self._db_lock, self._connect() as conn:
            conn.execute(
                """
                INSERT OR IGNORE INTO groups (id, name, description, is_public)
                VALUES (?, ?, ?, ?)
                """,
                ("public", "Общая вики", "Публичные статьи, доступные всем посетителям", 1),
            )
            conn.execute(
                """
                INSERT OR IGNORE INTO groups (id, name, description, is_public)
                VALUES (?, ?, ?, ?)
                """,
                (
                    "staff",
                    "Команда SCBC",
                    "Закрытый раздел для участников команды и администрации",
                    0,
                ),
            )

            row = conn.execute("SELECT id FROM users WHERE username = ?", ("technocat",)).fetchone()
            if row is None:
                cur = conn.execute(
                    """
                    INSERT INTO users (username, password_hash, display_name, created_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    ("technocat", hash_password(self.admin_password), "technocat", now_iso()),
                )
                admin_id = int(cur.lastrowid)
            else:
                admin_id = int(row["id"])

            conn.execute(
                """
                INSERT OR IGNORE INTO group_members (user_id, group_id, role)
                VALUES (?, 'public', 'admin')
                """,
                (admin_id,),
            )
            conn.execute(
                """
                INSERT OR IGNORE INTO group_members (user_id, group_id, role)
                VALUES (?, 'staff', 'admin')
                """,
                (admin_id,),
            )
            conn.commit()

        # Seed staff private git repo idempotently
        staff_repo = self._init_private_repo("staff")
        staff_subdir = staff_repo / "staff"
        existing_md = list(staff_subdir.glob("*.md")) if staff_subdir.exists() else []
        if not existing_md:
            with self._git_lock:
                staff_subdir.mkdir(parents=True, exist_ok=True)
                for slug, spec in STAFF_SEED_ARTICLES.items():
                    md_text = md_render.serialize_markdown(
                        title=spec["title"],
                        body=spec["body"],
                        tags=spec["tags"],
                        group="staff",
                    )
                    target = staff_repo / f"{slug}.md"
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(md_text, encoding="utf-8")
                self._run_git(staff_repo, ["add", "-A"])
                status = self._run_git(staff_repo, ["status", "--porcelain"]).stdout.strip()
                if status:
                    self._run_git(
                        staff_repo,
                        [
                            "commit",
                            "--author=technocat <technocat@scbc.local>",
                            "-m",
                            "Initial seed: staff wiki articles",
                        ],
                    )

    # ------------------------------------------------------------------
    # Data & Auth Helpers
    # ------------------------------------------------------------------

    def get_health(self) -> dict[str, Any]:
        with self._db_lock, self._connect() as conn:
            groups_count = int(conn.execute("SELECT COUNT(*) FROM groups").fetchone()[0])
            users_count = int(conn.execute("SELECT COUNT(*) FROM users").fetchone()[0])
        return {"ok": True, "groups_count": groups_count, "users_count": users_count}

    def _get_user_groups(self, conn: sqlite3.Connection, user_id: int) -> dict[str, str]:
        rows = conn.execute(
            "SELECT group_id, role FROM group_members WHERE user_id = ? ORDER BY group_id",
            (user_id,),
        ).fetchall()
        groups = {str(r["group_id"]): str(r["role"]) for r in rows}
        # Every logged-in user automatically has at least public: "viewer"
        groups.setdefault("public", "viewer")
        return groups

    def _get_group_meta_map(
        self, conn: sqlite3.Connection, group_ids: list[str]
    ) -> dict[str, dict[str, Any]]:
        if not group_ids:
            return {}
        placeholders = ",".join("?" for _ in group_ids)
        rows = conn.execute(
            f"SELECT id, name, description, is_public FROM groups WHERE id IN ({placeholders}) ORDER BY id",
            group_ids,
        ).fetchall()
        return {
            str(r["id"]): {
                "id": str(r["id"]),
                "name": str(r["name"]),
                "description": str(r["description"]),
                "is_public": bool(r["is_public"]),
            }
            for r in rows
        }

    def _issue_tokens(
        self, conn: sqlite3.Connection, user_row: sqlite3.Row
    ) -> tuple[dict[str, Any], str]:
        user_id = int(user_row["id"])
        username = str(user_row["username"])
        display_name = str(user_row["display_name"])
        groups = self._get_user_groups(conn, user_id)
        group_meta = self._get_group_meta_map(conn, list(groups.keys()))

        now_ts = int(time.time())
        access_payload = {
            "sub": str(user_id),
            "username": username,
            "groups": groups,
            "type": "access",
            "iat": now_ts,
            "exp": now_ts + ACCESS_TOKEN_TTL,
        }
        access_token = jwt_encode(access_payload, self.jwt_secret)

        jti = secrets.token_hex(16)
        refresh_exp_ts = now_ts + REFRESH_TOKEN_TTL
        refresh_exp_iso = (now_utc() + timedelta(seconds=REFRESH_TOKEN_TTL)).replace(microsecond=0).isoformat()
        refresh_payload = {
            "sub": str(user_id),
            "jti": jti,
            "type": "refresh",
            "iat": now_ts,
            "exp": refresh_exp_ts,
        }
        refresh_token = jwt_encode(refresh_payload, self.jwt_secret)

        conn.execute(
            """
            INSERT INTO refresh_tokens (jti, user_id, expires_at, revoked)
            VALUES (?, ?, ?, 0)
            """,
            (jti, user_id, refresh_exp_iso),
        )

        body = {
            "access_token": access_token,
            "refresh_token": refresh_token,
            "expires_in": ACCESS_TOKEN_TTL,
            "user": {
                "id": user_id,
                "username": username,
                "display_name": display_name,
                "groups": groups,
            },
            "group_meta": group_meta,
        }
        return body, refresh_token

    def login(self, username: str, password: str) -> tuple[dict[str, Any], str]:
        username = (username or "").strip()
        if not username or not isinstance(password, str) or not password:
            raise APIError(400, "Username and password are required")

        with self._db_lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id, username, password_hash, display_name FROM users WHERE username = ?",
                (username,),
            ).fetchone()
            if row is None or not verify_password(password, str(row["password_hash"])):
                raise APIError(401, "Invalid username or password")
            result, refresh_token = self._issue_tokens(conn, row)
            conn.commit()
            return result, refresh_token

    def refresh(self, refresh_token: str) -> tuple[dict[str, Any], str]:
        if not refresh_token:
            raise APIError(401, "Refresh token is missing")
        payload = jwt_decode(refresh_token, self.jwt_secret, expected_type="refresh")
        if payload is None:
            raise APIError(401, "Invalid or expired refresh token")

        jti = str(payload.get("jti") or "")
        user_id_raw = payload.get("sub")
        if not jti or user_id_raw is None:
            raise APIError(401, "Malformed refresh token")

        with self._db_lock, self._connect() as conn:
            tok_row = conn.execute(
                "SELECT jti, user_id, expires_at, revoked FROM refresh_tokens WHERE jti = ?",
                (jti,),
            ).fetchone()
            if tok_row is None or int(tok_row["revoked"]) != 0:
                raise APIError(401, "Refresh token has been revoked")
            try:
                exp_dt = datetime.fromisoformat(str(tok_row["expires_at"]))
                if exp_dt.tzinfo is None:
                    exp_dt = exp_dt.replace(tzinfo=timezone.utc)
                if now_utc() >= exp_dt:
                    raise APIError(401, "Refresh token expired")
            except ValueError:
                raise APIError(401, "Invalid refresh token expiry")

            user_row = conn.execute(
                "SELECT id, username, display_name FROM users WHERE id = ?",
                (int(tok_row["user_id"]),),
            ).fetchone()
            if user_row is None:
                raise APIError(401, "User no longer exists")

            # Rotate: revoke old refresh token and issue a fresh pair
            conn.execute("UPDATE refresh_tokens SET revoked = 1 WHERE jti = ?", (jti,))
            result, new_refresh = self._issue_tokens(conn, user_row)
            conn.commit()
            return result, new_refresh

    def logout(self, refresh_token: str | None) -> dict[str, Any]:
        if refresh_token:
            payload = jwt_decode(refresh_token, self.jwt_secret, expected_type="refresh")
            if payload and payload.get("jti"):
                with self._db_lock, self._connect() as conn:
                    conn.execute(
                        "UPDATE refresh_tokens SET revoked = 1 WHERE jti = ?",
                        (str(payload["jti"]),),
                    )
                    conn.commit()
        return {"ok": True}

    def authenticate_access_token(self, auth_header: str | None) -> dict[str, Any]:
        if not auth_header or not auth_header.startswith("Bearer "):
            raise APIError(401, "Missing Bearer access token")
        token = auth_header[7:].strip()
        payload = jwt_decode(token, self.jwt_secret, expected_type="access")
        if payload is None:
            raise APIError(401, "Invalid or expired access token")
        try:
            user_id = int(payload["sub"])
        except (KeyError, ValueError, TypeError):
            raise APIError(401, "Malformed access token")

        with self._db_lock, self._connect() as conn:
            user_row = conn.execute(
                "SELECT id, username, display_name FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if user_row is None:
                raise APIError(401, "User no longer exists")
            groups = self._get_user_groups(conn, user_id)
            return {
                "id": int(user_row["id"]),
                "username": str(user_row["username"]),
                "display_name": str(user_row["display_name"]),
                "groups": groups,
            }

    def authenticate_refresh_cookie_readonly(self, refresh_token: str | None) -> dict[str, Any]:
        """Read-only auth check using active scbc_refresh cookie (no rotation) for private <img> assets."""
        if not refresh_token:
            raise APIError(401, "Authentication required")
        payload = jwt_decode(refresh_token, self.jwt_secret, expected_type="refresh")
        if payload is None or not payload.get("jti"):
            raise APIError(401, "Invalid or expired session")
        jti = str(payload["jti"])
        with self._db_lock, self._connect() as conn:
            tok_row = conn.execute(
                "SELECT jti, user_id, expires_at, revoked FROM refresh_tokens WHERE jti = ?",
                (jti,),
            ).fetchone()
            if tok_row is None or int(tok_row["revoked"]) != 0:
                raise APIError(401, "Session revoked or unknown")
            try:
                exp_dt = datetime.fromisoformat(str(tok_row["expires_at"]))
                if exp_dt.tzinfo is None:
                    exp_dt = exp_dt.replace(tzinfo=timezone.utc)
                if now_utc() >= exp_dt:
                    raise APIError(401, "Session expired")
            except ValueError:
                raise APIError(401, "Invalid session expiry")
            user_id = int(tok_row["user_id"])
            user_row = conn.execute(
                "SELECT id, username, display_name FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if user_row is None:
                raise APIError(401, "User no longer exists")
            groups = self._get_user_groups(conn, user_id)
            return {
                "id": int(user_row["id"]),
                "username": str(user_row["username"]),
                "display_name": str(user_row["display_name"]),
                "groups": groups,
            }

    def _require_group_exists(self, conn: sqlite3.Connection, group_id: str) -> sqlite3.Row:
        row = conn.execute(
            "SELECT id, name, description, is_public FROM groups WHERE id = ?",
            (group_id,),
        ).fetchone()
        if row is None:
            raise APIError(404, f"Unknown group: {group_id}")
        return row

    def _require_role(self, user: dict[str, Any], group_id: str, allowed_roles: set[str]) -> None:
        role = user["groups"].get(group_id)
        if role not in allowed_roles:
            raise APIError(403, f"Insufficient permissions for group '{group_id}'")

    # ------------------------------------------------------------------
    # Public Overrides & Sync
    # ------------------------------------------------------------------

    def _load_public_overrides(self) -> dict[str, dict[str, Any]]:
        if not self.overrides_path.exists():
            return {}
        try:
            data = json.loads(self.overrides_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except (OSError, json.JSONDecodeError):
            pass
        return {}

    def _save_public_override(self, slug: str, entry: dict[str, Any]) -> None:
        with self._db_lock:
            overrides = self._load_public_overrides()
            overrides[slug] = entry
            tmp_path = self.overrides_path.with_suffix(".json.tmp")
            tmp_path.write_text(
                json.dumps(overrides, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
                encoding="utf-8",
            )
            os.replace(tmp_path, self.overrides_path)

    def _remove_public_override(self, slug: str) -> None:
        with self._db_lock:
            overrides = self._load_public_overrides()
            changed = False
            for key in (slug, f"{slug}/index", slug[:-6] if slug.endswith("/index") else slug):
                if key in overrides:
                    overrides.pop(key, None)
                    changed = True
            if changed:
                tmp_path = self.overrides_path.with_suffix(".json.tmp")
                tmp_path.write_text(
                    json.dumps(overrides, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
                    encoding="utf-8",
                )
                os.replace(tmp_path, self.overrides_path)

    def _load_deleted_public_slugs(self) -> list[str]:
        if not self.deleted_public_path.exists():
            return []
        try:
            data = json.loads(self.deleted_public_path.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return sorted({str(s) for s in data if isinstance(s, str) and s.strip()})
        except (OSError, json.JSONDecodeError):
            pass
        return []

    def _write_deleted_public_slugs(self, slugs: list[str]) -> None:
        tmp_path = self.deleted_public_path.with_suffix(".json.tmp")
        tmp_path.write_text(
            json.dumps(sorted(set(slugs)), ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        os.replace(tmp_path, self.deleted_public_path)

    def _mark_public_deleted(self, slug: str) -> None:
        with self._db_lock:
            cur = set(self._load_deleted_public_slugs())
            cur.add(slug)
            self._write_deleted_public_slugs(list(cur))

    def _unmark_public_deleted(self, slug: str) -> None:
        with self._db_lock:
            cur = set(self._load_deleted_public_slugs())
            removed = False
            for key in (slug, f"{slug}/index", slug[:-6] if slug.endswith("/index") else slug):
                if key in cur:
                    cur.discard(key)
                    removed = True
            if removed:
                self._write_deleted_public_slugs(list(cur))

    def _collect_private_articles(self, private_group_ids: list[str]) -> list[dict[str, Any]]:
        articles: list[dict[str, Any]] = []
        for gid in sorted(private_group_ids):
            repo_dir = self.private_repos_dir / gid
            if not repo_dir.exists():
                continue
            md_files: list[Path] = []
            for p in repo_dir.rglob("*.md"):
                if ".git" in p.parts:
                    continue
                if p.is_file():
                    md_files.append(p)
            md_files.sort(key=lambda x: x.relative_to(repo_dir).as_posix())
            for p in md_files:
                rel = p.relative_to(repo_dir).as_posix()
                slug = rel[:-3] if rel.endswith(".md") else rel
                try:
                    raw = p.read_text(encoding="utf-8")
                except OSError:
                    continue
                meta, _ = md_render.parse_frontmatter(raw)
                title = meta.get("title") or slug.rsplit("/", 1)[-1]
                tags = meta.get("tags") or []
                articles.append(
                    {
                        "slug": slug,
                        "group": gid,
                        "title": title,
                        "tags": tags,
                        "markdown": raw,
                        "html": md_render.render_markdown(raw),
                        "updated_at": mtime_iso(p),
                    }
                )
        return articles

    def _compute_sync_payload(self, user: dict[str, Any]) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]]]:
        with self._db_lock, self._connect() as conn:
            group_ids = list(user["groups"].keys())
            meta_map = self._get_group_meta_map(conn, group_ids)

        private_gids = sorted(gid for gid, meta in meta_map.items() if not meta["is_public"])
        private_articles = self._collect_private_articles(private_gids)

        overrides_dict = self._load_public_overrides()
        public_overrides = [
            overrides_dict[k] for k in sorted(overrides_dict.keys()) if isinstance(overrides_dict[k], dict)
        ]
        deleted_public_slugs = self._load_deleted_public_slugs()

        # Deterministic SHA-256 ETag over accessible private articles + public overrides + deletions
        hash_material = {
            "private_groups": private_gids,
            "private_articles": [
                (a["group"], a["slug"], a["markdown"]) for a in private_articles
            ],
            "public_overrides": [
                (o.get("slug", ""), o.get("markdown", ""), o.get("updated_at", ""))
                for o in public_overrides
            ],
            "deleted_public_slugs": deleted_public_slugs,
        }
        canonical = json.dumps(hash_material, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        etag = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
        return etag, private_articles, public_overrides

    def get_sync(self, user: dict[str, Any], client_etag: str | None) -> tuple[bool, str, dict[str, Any] | None]:
        etag, private_articles, public_overrides = self._compute_sync_payload(user)
        if client_etag:
            cleaned = client_etag.strip()
            if cleaned.startswith("W/"):
                cleaned = cleaned[2:].strip()
            cleaned = cleaned.strip('"')
            if hmac.compare_digest(cleaned, etag):
                return True, etag, None

        payload = {
            "etag": etag,
            "synced_at": now_iso(),
            "private_articles": private_articles,
            "public_overrides": public_overrides,
            "deleted_public_slugs": self._load_deleted_public_slugs(),
        }
        return False, etag, payload

    # ------------------------------------------------------------------
    # Article Read & Save
    # ------------------------------------------------------------------

    def _repo_dir_for_group(self, group_id: str) -> Path:
        if group_id == "public":
            return self.public_repo_dir
        return self.private_repos_dir / group_id

    def _resolve_article_file(self, repo_dir: Path, slug: str, group_id: str) -> tuple[Path, str]:
        """Resolve an existing .md file safely within repo_dir."""
        repo_root = repo_dir.resolve()
        candidates: list[str] = [slug]
        if group_id != "public" and not slug.startswith(f"{group_id}/"):
            candidates.append(f"{group_id}/{slug}")

        for cand in candidates:
            for rel_str, resolved_slug in (
                (f"{cand}.md", cand),
                (f"{cand}/index.md", f"{cand}/index"),
            ):
                p = (repo_root / rel_str).resolve()
                if not p.is_relative_to(repo_root):
                    raise APIError(400, "Path traversal is not allowed")
                if p.is_file():
                    return p, resolved_slug

        raise APIError(404, f"Article not found: {slug}")

    def get_article_source(self, user: dict[str, Any], slug: str, group_id: str) -> dict[str, Any]:
        group_id = (group_id or "").strip()
        if not group_id:
            raise APIError(400, "Missing 'group' query parameter")
        with self._db_lock, self._connect() as conn:
            self._require_group_exists(conn, group_id)
        self._require_role(user, group_id, {"editor", "admin"})

        ok, norm_slug = validate_slug(slug)
        if not ok:
            raise APIError(400, norm_slug)

        repo_dir = self._repo_dir_for_group(group_id)
        if not repo_dir.exists():
            raise APIError(404, f"Repository for group '{group_id}' does not exist")

        file_path, resolved_slug = self._resolve_article_file(repo_dir, norm_slug, group_id)
        raw_markdown = file_path.read_text(encoding="utf-8")
        meta, body = md_render.parse_frontmatter(raw_markdown)
        return {
            "slug": resolved_slug,
            "group": group_id,
            "title": meta.get("title") or resolved_slug.rsplit("/", 1)[-1],
            "tags": meta.get("tags") or [],
            "body": body,
            "raw_markdown": raw_markdown,
            "updated_at": mtime_iso(file_path),
        }

    def save_article(self, user: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
        group_id = str(data.get("group") or "").strip()
        if not group_id:
            raise APIError(400, "Field 'group' is required")

        with self._db_lock, self._connect() as conn:
            self._require_group_exists(conn, group_id)
        self._require_role(user, group_id, {"editor", "admin"})

        ok, norm_slug = validate_slug(str(data.get("slug") or ""))
        if not ok:
            raise APIError(400, norm_slug)

        title = str(data.get("title") or "").strip()
        if not title:
            raise APIError(400, "Field 'title' is required")

        tags_raw = data.get("tags", [])
        if not isinstance(tags_raw, list) or not all(isinstance(t, str) for t in tags_raw):
            raise APIError(400, "Field 'tags' must be a list of strings")
        tags = [t.strip() for t in tags_raw if t.strip()]

        body = data.get("body", "")
        if not isinstance(body, str):
            raise APIError(400, "Field 'body' must be a string")

        commit_message = str(data.get("commit_message") or "").strip()

        # Prefix private slugs with `<group>/` if missing
        if group_id != "public" and not norm_slug.startswith(f"{group_id}/"):
            norm_slug = f"{group_id}/{norm_slug}"

        # Reject unsafe HTML/JS patterns
        if has_unsafe_content(title, body, *tags):
            raise APIError(400, "Unsafe HTML/JS pattern detected in article content")

        raw_markdown = md_render.serialize_markdown(
            title=title,
            body=body,
            tags=tags,
            group=group_id if group_id != "public" else None,
        )
        encoded_size = len(raw_markdown.encode("utf-8"))
        if encoded_size > MAX_ARTICLE_BYTES:
            raise APIError(400, f"Article exceeds maximum size of {MAX_ARTICLE_BYTES} bytes")

        repo_dir = self._repo_dir_for_group(group_id)
        if group_id != "public":
            self._init_private_repo(group_id)
        else:
            repo_dir.mkdir(parents=True, exist_ok=True)

        repo_root = repo_dir.resolve()
        # Handle directory-backed index pages gracefully
        maybe_dir = (repo_root / norm_slug).resolve()
        if maybe_dir.is_relative_to(repo_root) and maybe_dir.is_dir():
            norm_slug = f"{norm_slug}/index"

        target_path = (repo_root / f"{norm_slug}.md").resolve()
        if not target_path.is_relative_to(repo_root):
            raise APIError(400, "Path traversal is not allowed")

        rel_posix = target_path.relative_to(repo_root).as_posix()
        username = user["username"]
        author = f"{username} <{username}@scbc.local>"
        msg = commit_message or f"wiki({group_id}): update {norm_slug}"

        commit_sha: str | None = None
        pushed = False
        push_error: str | None = None
        with self._git_lock:
            if group_id == "public":
                self._git_pull_public_if_enabled(repo_root)
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_text(raw_markdown, encoding="utf-8")

            if (repo_root / ".git").exists():
                self._run_git(repo_root, ["add", "--", rel_posix])
                status = self._run_git(
                    repo_root, ["status", "--porcelain", "--", rel_posix]
                ).stdout.strip()
                if status:
                    self._run_git(
                        repo_root,
                        ["commit", f"--author={author}", "-m", msg, "--", rel_posix],
                    )
                rev = self._run_git(repo_root, ["rev-parse", "HEAD"], check=False)
                if rev.returncode == 0:
                    commit_sha = rev.stdout.strip()
                if group_id == "public":
                    pushed, push_error = self._git_push_public_if_enabled(repo_root)

        html_out = md_render.render_markdown(raw_markdown)
        updated_at = now_iso()

        if group_id == "public":
            self._unmark_public_deleted(norm_slug)
            self._save_public_override(
                norm_slug,
                {
                    "slug": norm_slug,
                    "group": "public",
                    "title": title,
                    "tags": tags,
                    "markdown": raw_markdown,
                    "html": html_out,
                    "updated_at": updated_at,
                    "commit_sha": commit_sha,
                },
            )

        etag, _, _ = self._compute_sync_payload(user)
        return {
            "ok": True,
            "slug": norm_slug,
            "group": group_id,
            "title": title,
            "tags": tags,
            "markdown": raw_markdown,
            "html": html_out,
            "commit_sha": commit_sha,
            "pushed": pushed,
            "push_error": push_error,
            "etag": etag,
            "updated_at": updated_at,
        }

    def delete_article(self, user: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
        group_id = str(data.get("group") or "").strip()
        if not group_id:
            raise APIError(400, "Field 'group' is required")

        with self._db_lock, self._connect() as conn:
            self._require_group_exists(conn, group_id)
        self._require_role(user, group_id, {"editor", "admin"})

        ok, norm_slug = validate_slug(str(data.get("slug") or ""))
        if not ok:
            raise APIError(400, norm_slug)

        if group_id == "public" and norm_slug == "index":
            raise APIError(400, "Главную страницу вики удалить нельзя")
        if group_id != "public" and norm_slug in {group_id, f"{group_id}/index", "index"}:
            raise APIError(400, "Корневую страницу приватной группы удалить нельзя")

        repo_dir = self._repo_dir_for_group(group_id)
        if not repo_dir.exists():
            raise APIError(404, f"Repository for group '{group_id}' does not exist")

        repo_root = repo_dir.resolve()
        file_path, resolved_slug = self._resolve_article_file(repo_root, norm_slug, group_id)

        # Re-check root protection after resolving folder/index.md
        if group_id == "public" and resolved_slug == "index":
            raise APIError(400, "Главную страницу вики удалить нельзя")
        if group_id != "public" and resolved_slug == f"{group_id}/index":
            raise APIError(400, "Корневую страницу приватной группы удалить нельзя")

        # Prevent accidental wipe of non-empty sections
        if file_path.name == "index.md" and file_path.parent != repo_root:
            other_md = [
                p
                for p in file_path.parent.rglob("*.md")
                if p.resolve() != file_path.resolve() and ".git" not in p.parts
            ]
            if other_md:
                raise APIError(
                    409,
                    f"Раздел не пуст (внутри ещё {len(other_md)} ст.) — сначала удалите вложенные статьи",
                )

        rel_posix = file_path.relative_to(repo_root).as_posix()
        commit_message = str(data.get("commit_message") or "").strip()
        username = user["username"]
        author = f"{username} <{username}@scbc.local>"
        msg = commit_message or f"wiki({group_id}): delete {resolved_slug}"

        commit_sha: str | None = None
        pushed = False
        push_error: str | None = None
        with self._git_lock:
            if group_id == "public":
                self._git_pull_public_if_enabled(repo_root)
            if file_path.exists():
                file_path.unlink()
            # Prune empty directories up to repo_root
            parent = file_path.parent
            while parent != repo_root and parent.is_relative_to(repo_root):
                try:
                    parent.rmdir()
                    parent = parent.parent
                except OSError:
                    break

            if (repo_root / ".git").exists():
                self._run_git(repo_root, ["add", "-A", "--", rel_posix])
                status = self._run_git(
                    repo_root, ["status", "--porcelain", "--", rel_posix]
                ).stdout.strip()
                if status:
                    self._run_git(
                        repo_root,
                        ["commit", f"--author={author}", "-m", msg, "--", rel_posix],
                    )
                rev = self._run_git(repo_root, ["rev-parse", "HEAD"], check=False)
                if rev.returncode == 0:
                    commit_sha = rev.stdout.strip()
                if group_id == "public":
                    pushed, push_error = self._git_push_public_if_enabled(repo_root)

        if group_id == "public":
            self._remove_public_override(resolved_slug)
            self._mark_public_deleted(resolved_slug)

        etag, _, _ = self._compute_sync_payload(user)
        return {
            "ok": True,
            "slug": resolved_slug,
            "group": group_id,
            "commit_sha": commit_sha,
            "pushed": pushed,
            "push_error": push_error,
            "etag": etag,
        }

    def move_article(self, user: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
        from_group = str(data.get("from_group") or data.get("group") or "").strip()
        to_group = str(data.get("to_group") or from_group).strip()
        if not from_group or not to_group:
            raise APIError(400, "Fields 'from_group' and 'to_group' are required")

        with self._db_lock, self._connect() as conn:
            self._require_group_exists(conn, from_group)
            if to_group != from_group:
                self._require_group_exists(conn, to_group)

        self._require_role(user, from_group, {"editor", "admin"})
        self._require_role(user, to_group, {"editor", "admin"})

        ok_from, norm_from = validate_slug(str(data.get("from_slug") or data.get("slug") or ""))
        if not ok_from:
            raise APIError(400, f"Invalid source slug: {norm_from}")

        ok_to, norm_to = validate_slug(str(data.get("to_slug") or ""))
        if not ok_to:
            raise APIError(400, f"Invalid target slug: {norm_to}")

        if to_group != "public" and not norm_to.startswith(f"{to_group}/"):
            norm_to = f"{to_group}/{norm_to}"

        # Protect root pages on source & target
        if from_group == "public" and norm_from == "index":
            raise APIError(400, "Главную страницу вики переместить нельзя")
        if from_group != "public" and norm_from in {from_group, f"{from_group}/index", "index"}:
            raise APIError(400, "Корневую страницу приватной группы переместить нельзя")
        if to_group == "public" and norm_to == "index":
            raise APIError(400, "Нельзя перезаписать главную страницу вики")
        if to_group != "public" and norm_to in {to_group, f"{to_group}/index", "index"}:
            raise APIError(400, "Нельзя перезаписать корневую страницу приватной группы")

        from_repo_dir = self._repo_dir_for_group(from_group)
        if not from_repo_dir.exists():
            raise APIError(404, f"Repository for group '{from_group}' does not exist")
        from_repo_root = from_repo_dir.resolve()

        to_repo_dir = self._repo_dir_for_group(to_group)
        if to_group != "public":
            self._init_private_repo(to_group)
        else:
            to_repo_dir.mkdir(parents=True, exist_ok=True)
        to_repo_root = to_repo_dir.resolve()

        commit_message = str(data.get("commit_message") or "").strip()
        username = user["username"]
        author = f"{username} <{username}@scbc.local>"

        commit_sha: str | None = None
        pushed = False
        push_error: str | None = None

        with self._git_lock:
            if from_group == "public":
                self._git_pull_public_if_enabled(from_repo_root)
            elif to_group == "public":
                self._git_pull_public_if_enabled(to_repo_root)

            src_path, resolved_from = self._resolve_article_file(from_repo_root, norm_from, from_group)

            # Re-check root protection after resolving folder/index.md
            if from_group == "public" and resolved_from == "index":
                raise APIError(400, "Главную страницу вики переместить нельзя")
            if from_group != "public" and resolved_from == f"{from_group}/index":
                raise APIError(400, "Корневую страницу приватной группы переместить нельзя")

            # Preserve section index.md suffix if moving an empty section index without explicit /index?
            # Reject non-empty sections cleanly
            if src_path.name == "index.md" and src_path.parent != from_repo_root:
                other_md = [
                    p
                    for p in src_path.parent.rglob("*.md")
                    if p.resolve() != src_path.resolve() and ".git" not in p.parts
                ]
                if other_md:
                    raise APIError(
                        409,
                        f"Раздел не пуст (внутри ещё {len(other_md)} ст.) — сначала переместите или удалите вложенные статьи",
                    )

            if from_group == to_group and resolved_from == norm_to:
                raise APIError(400, "Новый путь совпадает с текущим")

            maybe_target_dir = (to_repo_root / norm_to).resolve()
            if not maybe_target_dir.is_relative_to(to_repo_root):
                raise APIError(400, "Path traversal is not allowed")
            if maybe_target_dir.is_dir():
                raise APIError(409, f"Путь «{norm_to}» уже занят существующим разделом (папкой)")

            dst_path = (to_repo_root / f"{norm_to}.md").resolve()
            if not dst_path.is_relative_to(to_repo_root):
                raise APIError(400, "Path traversal is not allowed")
            if dst_path.exists():
                raise APIError(409, f"Статья «{norm_to}» уже существует в группе «{to_group}»")

            # Prevent creating a file inside a path where a parent segment is already a .md file
            dst_index_conflict = (to_repo_root / norm_to / "index.md").resolve()
            if dst_index_conflict.is_relative_to(to_repo_root) and dst_index_conflict.exists():
                raise APIError(409, f"Раздел «{norm_to}» уже существует")

            raw_source = src_path.read_text(encoding="utf-8")
            meta, body = md_render.parse_frontmatter(raw_source)
            title = meta.get("title") or norm_to.rsplit("/", 1)[-1]
            tags = meta.get("tags") or []

            if from_group != to_group:
                final_markdown = md_render.serialize_markdown(
                    title=title,
                    body=body,
                    tags=tags,
                    group=to_group if to_group != "public" else None,
                )
            else:
                final_markdown = raw_source

            old_rel = src_path.relative_to(from_repo_root).as_posix()
            new_rel = dst_path.relative_to(to_repo_root).as_posix()
            msg = commit_message or (
                f"wiki({to_group}): move {resolved_from} -> {norm_to}"
                if from_group == to_group
                else f"wiki({from_group}->{to_group}): move {resolved_from} -> {norm_to}"
            )

            if from_group == to_group:
                dst_path.parent.mkdir(parents=True, exist_ok=True)
                os.replace(src_path, dst_path)
                # Prune empty source parent dirs up to from_repo_root
                parent = src_path.parent
                while parent != from_repo_root and parent.is_relative_to(from_repo_root):
                    try:
                        parent.rmdir()
                        parent = parent.parent
                    except OSError:
                        break

                if (from_repo_root / ".git").exists():
                    self._run_git(from_repo_root, ["add", "-A", "--", old_rel, new_rel])
                    status = self._run_git(
                        from_repo_root, ["status", "--porcelain", "--", old_rel, new_rel]
                    ).stdout.strip()
                    if status:
                        self._run_git(
                            from_repo_root,
                            ["commit", f"--author={author}", "-m", msg, "--", old_rel, new_rel],
                        )
                    rev = self._run_git(from_repo_root, ["rev-parse", "HEAD"], check=False)
                    if rev.returncode == 0:
                        commit_sha = rev.stdout.strip()
                    if from_group == "public":
                        pushed, push_error = self._git_push_public_if_enabled(from_repo_root)
            else:
                # Cross-group move: write to destination repo first, then remove from source repo
                dst_path.parent.mkdir(parents=True, exist_ok=True)
                dst_path.write_text(final_markdown, encoding="utf-8")
                if (to_repo_root / ".git").exists():
                    self._run_git(to_repo_root, ["add", "--", new_rel])
                    st_to = self._run_git(
                        to_repo_root, ["status", "--porcelain", "--", new_rel]
                    ).stdout.strip()
                    if st_to:
                        self._run_git(
                            to_repo_root,
                            ["commit", f"--author={author}", "-m", msg, "--", new_rel],
                        )
                    rev = self._run_git(to_repo_root, ["rev-parse", "HEAD"], check=False)
                    if rev.returncode == 0:
                        commit_sha = rev.stdout.strip()
                    if to_group == "public":
                        pushed, push_error = self._git_push_public_if_enabled(to_repo_root)

                if src_path.exists():
                    src_path.unlink()
                parent = src_path.parent
                while parent != from_repo_root and parent.is_relative_to(from_repo_root):
                    try:
                        parent.rmdir()
                        parent = parent.parent
                    except OSError:
                        break
                if (from_repo_root / ".git").exists():
                    self._run_git(from_repo_root, ["add", "-A", "--", old_rel])
                    st_from = self._run_git(
                        from_repo_root, ["status", "--porcelain", "--", old_rel]
                    ).stdout.strip()
                    if st_from:
                        self._run_git(
                            from_repo_root,
                            ["commit", f"--author={author}", "-m", msg, "--", old_rel],
                        )
                    if from_group == "public":
                        p_ok, p_err = self._git_push_public_if_enabled(from_repo_root)
                        pushed = pushed or p_ok
                        push_error = push_error or p_err

        html_out = md_render.render_markdown(final_markdown)
        updated_at = now_iso()

        if from_group == "public":
            self._remove_public_override(resolved_from)
            self._mark_public_deleted(resolved_from)

        if to_group == "public":
            self._unmark_public_deleted(norm_to)
            self._save_public_override(
                norm_to,
                {
                    "slug": norm_to,
                    "group": "public",
                    "title": title,
                    "tags": tags,
                    "markdown": final_markdown,
                    "html": html_out,
                    "updated_at": updated_at,
                    "commit_sha": commit_sha,
                },
            )

        etag, _, _ = self._compute_sync_payload(user)
        return {
            "ok": True,
            "from_group": from_group,
            "from_slug": resolved_from,
            "to_group": to_group,
            "to_slug": norm_to,
            "article": {
                "slug": norm_to,
                "group": to_group,
                "title": title,
                "tags": tags,
                "markdown": final_markdown,
                "html": html_out,
                "updated_at": updated_at,
            },
            "commit_sha": commit_sha,
            "pushed": pushed,
            "push_error": push_error,
            "etag": etag,
        }

    # ------------------------------------------------------------------
    # Image Assets Upload & Serving
    # ------------------------------------------------------------------

    def _sanitize_asset_slug_dir(self, slug: str, group_id: str) -> str:
        raw = (slug or "").strip().strip("/")
        if raw.endswith(".md"):
            raw = raw[:-3]
        if raw.endswith("/index"):
            raw = raw[:-6].strip("/")
        if not raw or raw == "index":
            return "_home" if group_id == "public" else group_id
        ok, norm = validate_slug(raw)
        if not ok:
            return "_general"
        if group_id != "public" and norm.startswith(f"{group_id}/"):
            norm = norm[len(group_id) + 1 :] or "_root"
        return norm

    def upload_asset(
        self,
        user: dict[str, Any],
        group_id: str,
        slug: str,
        filename: str,
        raw_bytes: bytes,
    ) -> dict[str, Any]:
        if not HAS_PILLOW or Image is None or ImageOps is None:
            raise APIError(500, "Pillow image library is not available on server")

        group_id = (group_id or "").strip()
        if not group_id:
            raise APIError(400, "Field 'group' is required")
        with self._db_lock, self._connect() as conn:
            self._require_group_exists(conn, group_id)
        self._require_role(user, group_id, {"editor", "admin"})

        original_bytes = len(raw_bytes)
        if original_bytes == 0:
            raise APIError(400, "Пустой файл изображения")
        if original_bytes > MAX_IMAGE_RAW_BYTES:
            raise APIError(
                413,
                f"Файл слишком большой ({original_bytes / (1024 * 1024):.1f} МБ). Лимит до сжатия — 16 МБ",
            )
        if not has_valid_image_magic(raw_bytes):
            raise APIError(400, "Поддерживаются только изображения PNG, JPEG, WebP или GIF")

        try:
            with Image.open(io.BytesIO(raw_bytes)) as img_probe:
                img_probe.verify()
            with Image.open(io.BytesIO(raw_bytes)) as img:
                img = ImageOps.exif_transpose(img)
                # Flatten transparency onto clean neutral canvas before JPEG encoding
                if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                    rgba = img.convert("RGBA")
                    bg = Image.new("RGB", rgba.size, (255, 255, 255))
                    bg.paste(rgba, mask=rgba.split()[-1])
                    rgb = bg
                else:
                    rgb = img.convert("RGB")
                rgb.thumbnail(MAX_IMAGE_DIMENSIONS, Image.Resampling.LANCZOS)
                out_w, out_h = rgb.size
                buf = io.BytesIO()
                rgb.save(buf, format="JPEG", quality=85, optimize=True, progressive=True)
                out_bytes = buf.getvalue()
        except Image.DecompressionBombError:
            raise APIError(400, "Изображение имеет слишком высокое разрешение (лимит 40 Мп)")
        except (UnidentifiedImageError, OSError, ValueError, SyntaxError):
            raise APIError(400, "Повреждённый или неподдерживаемый файл изображения")

        if len(out_bytes) > MAX_IMAGE_COMPRESSED_BYTES:
            raise APIError(
                413,
                f"Даже после сжатия в JPG 1920×1080 файл весит {len(out_bytes) / (1024 * 1024):.2f} МБ (лимит 4 МБ) — загрузка отклонена",
            )

        slug_dir = self._sanitize_asset_slug_dir(slug, group_id)
        digest10 = hashlib.sha256(out_bytes).hexdigest()[:10]
        date_prefix = now_utc().strftime("%Y%m%d")

        repo_dir = self._repo_dir_for_group(group_id)
        if group_id != "public":
            self._init_private_repo(group_id)
        else:
            repo_dir.mkdir(parents=True, exist_ok=True)
        repo_root = repo_dir.resolve()

        if group_id == "public":
            target_dir = (repo_root / "assets" / "uploads" / slug_dir).resolve()
        else:
            target_dir = (repo_root / "assets" / slug_dir).resolve()

        if not target_dir.is_relative_to(repo_root):
            raise APIError(400, "Invalid asset directory")

        deduplicated = False
        existing_match: Path | None = None
        if target_dir.is_dir():
            for cand in target_dir.glob(f"*-{digest10}.jpg"):
                if cand.is_file():
                    existing_match = cand
                    break

        if existing_match is not None:
            target_file = existing_match
            deduplicated = True
        else:
            target_file = (target_dir / f"{date_prefix}-{digest10}.jpg").resolve()
            if not target_file.is_relative_to(repo_root):
                raise APIError(400, "Invalid asset path")

        rel_posix = target_file.relative_to(repo_root).as_posix()
        commit_sha: str | None = None
        pushed = False
        push_error: str | None = None

        username = user["username"]
        author = f"{username} <{username}@scbc.local>"
        msg = f"wiki({group_id}): upload asset {rel_posix}"

        with self._git_lock:
            if not deduplicated:
                if group_id == "public":
                    self._git_pull_public_if_enabled(repo_root)
                target_file.parent.mkdir(parents=True, exist_ok=True)
                target_file.write_bytes(out_bytes)
                if (repo_root / ".git").exists():
                    self._run_git(repo_root, ["add", "--", rel_posix])
                    status = self._run_git(
                        repo_root, ["status", "--porcelain", "--", rel_posix]
                    ).stdout.strip()
                    if status:
                        self._run_git(
                            repo_root,
                            ["commit", f"--author={author}", "-m", msg, "--", rel_posix],
                        )
                    rev = self._run_git(repo_root, ["rev-parse", "HEAD"], check=False)
                    if rev.returncode == 0:
                        commit_sha = rev.stdout.strip()
                    if group_id == "public":
                        pushed, push_error = self._git_push_public_if_enabled(repo_root)

        if group_id == "public":
            url_path = f"/{rel_posix}"
            md_snippet = f"![[{rel_posix}]]"
        else:
            sub_rel = target_file.relative_to(repo_root / "assets").as_posix()
            url_path = f"/api/assets/{group_id}/{sub_rel}"
            alt_text = Path(filename or "image").stem[:48] or "Изображение"
            md_snippet = f"![{alt_text}]({url_path})"

        return {
            "ok": True,
            "group": group_id,
            "slug": slug_dir,
            "path": rel_posix,
            "url": url_path,
            "markdown": md_snippet,
            "width": out_w,
            "height": out_h,
            "size_bytes": len(out_bytes),
            "original_bytes": original_bytes,
            "deduplicated": deduplicated,
            "commit_sha": commit_sha,
            "pushed": pushed,
            "push_error": push_error,
        }

    def get_asset(
        self,
        group_id: str,
        rel_path: str,
        auth_header: str | None,
        refresh_cookie: str | None,
    ) -> tuple[bytes, str, str]:
        group_id = (group_id or "").strip()
        rel_clean = (rel_path or "").strip().lstrip("/")
        if not group_id or not rel_clean or "\x00" in rel_clean:
            raise APIError(400, "Invalid asset path")

        parts = rel_clean.split("/")
        if any(p in ("", ".", "..") or p.startswith(".") for p in parts):
            raise APIError(400, "Invalid asset path")

        with self._db_lock, self._connect() as conn:
            self._require_group_exists(conn, group_id)

        if group_id != "public":
            user: dict[str, Any] | None = None
            if auth_header and auth_header.startswith("Bearer "):
                user = self.authenticate_access_token(auth_header)
            else:
                user = self.authenticate_refresh_cookie_readonly(refresh_cookie)
            self._require_role(user, group_id, VALID_ROLES)

        repo_dir = self._repo_dir_for_group(group_id)
        assets_root = (repo_dir / "assets").resolve()
        target = (assets_root / rel_clean).resolve()
        if not target.is_relative_to(assets_root) or not target.is_file():
            raise APIError(404, "Asset not found")
        if target.suffix.lower() not in ALLOWED_ASSET_EXTS:
            raise APIError(403, "Forbidden asset file type")

        content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        cache_control = "public, max-age=604800" if group_id == "public" else "private, max-age=3600"
        return target.read_bytes(), content_type, cache_control

    # ------------------------------------------------------------------
    # Group & Member Management
    # ------------------------------------------------------------------

    def _list_group_members(self, conn: sqlite3.Connection, group_id: str) -> list[dict[str, Any]]:
        rows = conn.execute(
            """
            SELECT u.username, u.display_name, gm.role
            FROM group_members gm
            JOIN users u ON u.id = gm.user_id
            WHERE gm.group_id = ?
            ORDER BY u.username
            """,
            (group_id,),
        ).fetchall()
        return [
            {
                "username": str(r["username"]),
                "display_name": str(r["display_name"]),
                "role": str(r["role"]),
            }
            for r in rows
        ]

    def get_group_members(self, user: dict[str, Any], group_id: str) -> dict[str, Any]:
        with self._db_lock, self._connect() as conn:
            g_row = self._require_group_exists(conn, group_id)
            self._require_role(user, group_id, {"admin"})
            members = self._list_group_members(conn, group_id)
            all_users_rows = conn.execute(
                "SELECT username, display_name FROM users ORDER BY username"
            ).fetchall()
            all_users = [
                {"username": str(r["username"]), "display_name": str(r["display_name"])}
                for r in all_users_rows
            ]
            return {
                "group": {
                    "id": str(g_row["id"]),
                    "name": str(g_row["name"]),
                    "description": str(g_row["description"]),
                    "is_public": bool(g_row["is_public"]),
                },
                "members": members,
                "all_users": all_users,
            }

    def update_group_member(
        self, user: dict[str, Any], group_id: str, username: str, role: str
    ) -> dict[str, Any]:
        username = (username or "").strip()
        role = (role or "").strip()
        if not username:
            raise APIError(400, "Field 'username' is required")
        if role not in MEMBER_ACTIONS:
            raise APIError(400, "Role must be one of: viewer, editor, admin, remove")

        with self._db_lock, self._connect() as conn:
            self._require_group_exists(conn, group_id)
            self._require_role(user, group_id, {"admin"})

            target = conn.execute(
                "SELECT id, username FROM users WHERE username = ?",
                (username,),
            ).fetchone()
            if target is None:
                raise APIError(404, f"User not found: {username}")
            target_id = int(target["id"])

            current_row = conn.execute(
                "SELECT role FROM group_members WHERE user_id = ? AND group_id = ?",
                (target_id, group_id),
            ).fetchone()
            current_role = str(current_row["role"]) if current_row else None

            if current_role == "admin" and role != "admin":
                admin_count = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM group_members WHERE group_id = ? AND role = 'admin'",
                        (group_id,),
                    ).fetchone()[0]
                )
                if admin_count <= 1:
                    raise APIError(400, "Cannot remove or demote the last admin of this group")

            if role == "remove":
                conn.execute(
                    "DELETE FROM group_members WHERE user_id = ? AND group_id = ?",
                    (target_id, group_id),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO group_members (user_id, group_id, role)
                    VALUES (?, ?, ?)
                    ON CONFLICT(user_id, group_id) DO UPDATE SET role = excluded.role
                    """,
                    (target_id, group_id, role),
                )
            conn.commit()
            members = self._list_group_members(conn, group_id)
            return {"ok": True, "members": members}

    def create_user_in_group(
        self,
        user: dict[str, Any],
        group_id: str,
        username: str,
        password: str,
        display_name: str | None,
        role: str,
    ) -> dict[str, Any]:
        username = (username or "").strip()
        role = (role or "").strip()
        disp = (display_name or "").strip() or username

        if not USERNAME_RE.fullmatch(username):
            raise APIError(400, "Invalid username (2-48 ASCII letters, digits, '_', '.', '-')")
        if role not in VALID_ROLES:
            raise APIError(400, "Role must be one of: viewer, editor, admin")

        # If password is omitted/empty, attach an existing user to this group instead of creating a new account
        if not isinstance(password, str) or not password.strip():
            with self._db_lock, self._connect() as conn:
                self._require_group_exists(conn, group_id)
                self._require_role(user, group_id, {"admin"})
                existing = conn.execute(
                    "SELECT id FROM users WHERE username = ?", (username,)
                ).fetchone()
            if existing is None:
                raise APIError(
                    400,
                    f"Аккаунт @{username} не найден. Укажите пароль (от 4 символов), чтобы создать нового пользователя",
                )
            res = self.update_group_member(user, group_id=group_id, username=username, role=role)
            res["added_existing"] = True
            return res

        if len(password) < 4:
            raise APIError(400, "Password must be at least 4 characters")

        with self._db_lock, self._connect() as conn:
            self._require_group_exists(conn, group_id)
            self._require_role(user, group_id, {"admin"})

            existing = conn.execute(
                "SELECT id FROM users WHERE username = ?", (username,)
            ).fetchone()
            if existing is not None:
                raise APIError(409, f"Username already exists: {username}")

            cur = conn.execute(
                """
                INSERT INTO users (username, password_hash, display_name, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (username, hash_password(password), disp, now_iso()),
            )
            new_uid = int(cur.lastrowid)
            conn.execute(
                "INSERT INTO group_members (user_id, group_id, role) VALUES (?, ?, ?)",
                (new_uid, group_id, role),
            )
            conn.commit()
            groups = self._get_user_groups(conn, new_uid)
            return {
                "ok": True,
                "user": {
                    "id": new_uid,
                    "username": username,
                    "display_name": disp,
                    "role": role,
                    "groups": groups,
                },
            }

    def create_group(
        self, user: dict[str, Any], group_id: str, name: str, description: str = ""
    ) -> dict[str, Any]:
        self._require_role(user, "public", {"admin"})

        gid = (group_id or "").strip().lower()
        name = (name or "").strip()
        desc = (description or "").strip()

        if not GROUP_ID_RE.fullmatch(gid) or gid == "public":
            raise APIError(400, "Invalid group id (2-32 lowercase ASCII letters, digits, '-', '_')")
        if not name:
            raise APIError(400, "Field 'name' is required")
        if has_unsafe_content(name, desc):
            raise APIError(400, "Unsafe HTML/JS pattern detected")

        with self._db_lock, self._connect() as conn:
            existing = conn.execute("SELECT id FROM groups WHERE id = ?", (gid,)).fetchone()
            if existing is not None:
                raise APIError(409, f"Group already exists: {gid}")

            conn.execute(
                "INSERT INTO groups (id, name, description, is_public) VALUES (?, ?, ?, 0)",
                (gid, name, desc),
            )
            conn.execute(
                "INSERT INTO group_members (user_id, group_id, role) VALUES (?, ?, 'admin')",
                (user["id"], gid),
            )
            conn.commit()

        repo_dir = self._init_private_repo(gid)
        with self._git_lock:
            index_path = repo_dir / gid / "index.md"
            index_path.parent.mkdir(parents=True, exist_ok=True)
            if not index_path.exists():
                intro_body = (
                    f"{desc}\n\nЗакрытый раздел группы **{name}**."
                    if desc
                    else f"Закрытый раздел группы **{name}**."
                )
                md_text = md_render.serialize_markdown(
                    title=name,
                    body=intro_body,
                    tags=[gid],
                    group=gid,
                )
                index_path.write_text(md_text, encoding="utf-8")
                self._run_git(repo_dir, ["add", "-A"])
                status = self._run_git(repo_dir, ["status", "--porcelain"]).stdout.strip()
                if status:
                    username = user["username"]
                    self._run_git(
                        repo_dir,
                        [
                            "commit",
                            f"--author={username} <{username}@scbc.local>",
                            "-m",
                            f"Initial seed: {gid} index",
                        ],
                    )

        return {
            "ok": True,
            "group": {
                "id": gid,
                "name": name,
                "description": desc,
                "is_public": False,
            },
        }


# ----------------------------------------------------------------------
# HTTP Request Handler
# ----------------------------------------------------------------------


def make_handler(app: WikiDaemonApp) -> type[BaseHTTPRequestHandler]:
    class WikiRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            sys.stderr.write(
                f"[{now_iso()}] {self.address_string()} - {format % args}\n"
            )

        def _cors_headers(self) -> dict[str, str]:
            headers: dict[str, str] = {}
            if not app.allowed_origins:
                return headers
            req_origin = self.headers.get("Origin", "").strip()
            chosen: str | None = None
            if "*" in app.allowed_origins:
                chosen = req_origin if req_origin else "*"
            elif req_origin and req_origin in app.allowed_origins:
                chosen = req_origin
            elif len(app.allowed_origins) == 1:
                chosen = app.allowed_origins[0]

            if chosen:
                headers["Access-Control-Allow-Origin"] = chosen
                if chosen != "*":
                    headers["Access-Control-Allow-Credentials"] = "true"
                headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, If-None-Match"
                headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
                headers["Access-Control-Expose-Headers"] = "ETag"
                headers["Vary"] = "Origin"
            return headers

        def _refresh_cookie_header(self, token: str, max_age: int) -> str:
            parts = [
                f"scbc_refresh={token}",
                "HttpOnly",
                "SameSite=Lax",
                "Path=/api",
                f"Max-Age={max_age}",
            ]
            if app.cookie_secure:
                parts.append("Secure")
            return "; ".join(parts)

        def _get_cookie(self, name: str) -> str | None:
            raw = self.headers.get("Cookie")
            if not raw:
                return None
            cookie = SimpleCookie()
            try:
                cookie.load(raw)
            except Exception:
                return None
            morsel = cookie.get(name)
            return morsel.value if morsel else None

        def _read_json_body(self, optional: bool = False) -> dict[str, Any]:
            cl_raw = self.headers.get("Content-Length")
            if not cl_raw:
                if optional:
                    return {}
                raise APIError(400, "Missing request body")
            try:
                length = int(cl_raw)
            except ValueError:
                raise APIError(400, "Invalid Content-Length")
            if length == 0:
                return {}
            if length < 0 or length > MAX_REQUEST_BYTES:
                raise APIError(413, "Request body too large")
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise APIError(400, "Invalid JSON body")
            if not isinstance(data, dict):
                raise APIError(400, "JSON body must be an object")
            return data

        def _send_json(
            self,
            status: int,
            payload: dict[str, Any],
            extra_headers: dict[str, str] | None = None,
        ) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            for k, v in self._cors_headers().items():
                self.send_header(k, v)
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _read_multipart_upload(self) -> tuple[dict[str, str], str, bytes]:
            ct = self.headers.get("Content-Type", "")
            if "multipart/form-data" not in ct.lower():
                raise APIError(400, "Expected multipart/form-data Content-Type")
            cl_raw = self.headers.get("Content-Length")
            if not cl_raw:
                raise APIError(400, "Missing Content-Length")
            try:
                length = int(cl_raw)
            except ValueError:
                raise APIError(400, "Invalid Content-Length")
            if length <= 0:
                raise APIError(400, "Empty upload body")
            if length > MAX_UPLOAD_REQUEST_BYTES:
                raise APIError(413, "Запрос превышает допустимый лимит загрузки (16 МБ)")
            raw = self.rfile.read(length)
            header_prefix = f"Content-Type: {ct}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1", "ignore")
            msg = BytesParser(policy=email_default_policy).parsebytes(header_prefix + raw)
            if not msg.is_multipart():
                raise APIError(400, "Malformed multipart form-data")
            fields: dict[str, str] = {}
            file_name = "image.jpg"
            file_bytes: bytes | None = None
            for part in msg.iter_parts():
                name = part.get_param("name", header="content-disposition")
                if not name:
                    continue
                fname = part.get_filename()
                payload = part.get_payload(decode=True) or b""
                if fname is not None or name == "file":
                    file_name = fname or "image.jpg"
                    file_bytes = payload
                else:
                    fields[str(name)] = payload.decode("utf-8", "replace").strip()
            if file_bytes is None:
                raise APIError(400, "Missing 'file' part in upload")
            return fields, file_name, file_bytes

        def _send_binary(
            self,
            status: int,
            data: bytes,
            content_type: str,
            cache_control: str = "no-store",
        ) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", cache_control)
            self.send_header("X-Content-Type-Options", "nosniff")
            for k, v in self._cors_headers().items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)

        def _send_empty(self, status: int, extra_headers: dict[str, str] | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Length", "0")
            for k, v in self._cors_headers().items():
                self.send_header(k, v)
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            self.end_headers()

        def do_OPTIONS(self) -> None:
            self._send_empty(204)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            query = parse_qs(parsed.query)

            try:
                if path == "/api/health":
                    self._send_json(200, app.get_health())
                    return

                if path == "/api/sync":
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    client_etag = self.headers.get("If-None-Match") or (
                        query.get("etag", [None])[0]
                    )
                    not_modified, etag, payload = app.get_sync(user, client_etag)
                    if not_modified:
                        self._send_empty(304, {"ETag": f'"{etag}"'})
                    else:
                        assert payload is not None
                        self._send_json(200, payload, {"ETag": f'"{etag}"'})
                    return

                if path == "/api/articles/source":
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    slug = query.get("slug", [""])[0]
                    group = query.get("group", [""])[0]
                    result = app.get_article_source(user, slug=slug, group_id=group)
                    self._send_json(200, result)
                    return

                m_members = re.fullmatch(r"/api/groups/([^/]+)/members", path)
                if m_members:
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    group_id = unquote(m_members.group(1))
                    result = app.get_group_members(user, group_id)
                    self._send_json(200, result)
                    return

                m_asset = re.fullmatch(r"/api/assets/([^/]+)/(.+)", path)
                if m_asset:
                    group_id = unquote(m_asset.group(1))
                    rel_path = unquote(m_asset.group(2))
                    data, ctype, cache_ctrl = app.get_asset(
                        group_id=group_id,
                        rel_path=rel_path,
                        auth_header=self.headers.get("Authorization"),
                        refresh_cookie=self._get_cookie("scbc_refresh"),
                    )
                    self._send_binary(200, data, ctype, cache_ctrl)
                    return

                self._send_json(404, {"error": "Not found"})
            except APIError as err:
                self._send_json(err.status, {"error": err.message})
            except Exception as exc:
                sys.stderr.write(f"[{now_iso()}] Unhandled GET error on {path}: {exc!r}\n")
                self._send_json(500, {"error": "Internal server error"})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"

            try:
                if path == "/api/auth/login":
                    body = self._read_json_body()
                    result, refresh_tok = app.login(
                        str(body.get("username") or ""),
                        str(body.get("password") or ""),
                    )
                    self._send_json(
                        200,
                        result,
                        {"Set-Cookie": self._refresh_cookie_header(refresh_tok, REFRESH_TOKEN_TTL)},
                    )
                    return

                if path == "/api/auth/refresh":
                    body = self._read_json_body(optional=True)
                    tok = str(body.get("refresh_token") or "").strip() or (
                        self._get_cookie("scbc_refresh") or ""
                    )
                    result, new_refresh = app.refresh(tok)
                    self._send_json(
                        200,
                        result,
                        {"Set-Cookie": self._refresh_cookie_header(new_refresh, REFRESH_TOKEN_TTL)},
                    )
                    return

                if path == "/api/auth/logout":
                    body = self._read_json_body(optional=True)
                    tok = str(body.get("refresh_token") or "").strip() or self._get_cookie(
                        "scbc_refresh"
                    )
                    result = app.logout(tok)
                    self._send_json(
                        200,
                        result,
                        {"Set-Cookie": self._refresh_cookie_header("", 0)},
                    )
                    return

                if path == "/api/articles/save":
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    body = self._read_json_body()
                    result = app.save_article(user, body)
                    self._send_json(200, result)
                    return

                if path == "/api/articles/delete":
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    body = self._read_json_body()
                    result = app.delete_article(user, body)
                    self._send_json(200, result)
                    return

                if path == "/api/articles/move":
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    body = self._read_json_body()
                    result = app.move_article(user, body)
                    self._send_json(200, result)
                    return

                if path == "/api/assets/upload":
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    fields, fname, raw_bytes = self._read_multipart_upload()
                    result = app.upload_asset(
                        user=user,
                        group_id=fields.get("group", ""),
                        slug=fields.get("slug", ""),
                        filename=fname,
                        raw_bytes=raw_bytes,
                    )
                    self._send_json(201, result)
                    return

                if path == "/api/groups":
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    body = self._read_json_body()
                    result = app.create_group(
                        user,
                        group_id=str(body.get("id") or ""),
                        name=str(body.get("name") or ""),
                        description=str(body.get("description") or ""),
                    )
                    self._send_json(201, result)
                    return

                m_members = re.fullmatch(r"/api/groups/([^/]+)/members", path)
                if m_members:
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    group_id = unquote(m_members.group(1))
                    body = self._read_json_body()
                    result = app.update_group_member(
                        user,
                        group_id=group_id,
                        username=str(body.get("username") or ""),
                        role=str(body.get("role") or ""),
                    )
                    self._send_json(200, result)
                    return

                m_users = re.fullmatch(r"/api/groups/([^/]+)/users", path)
                if m_users:
                    user = app.authenticate_access_token(self.headers.get("Authorization"))
                    group_id = unquote(m_users.group(1))
                    body = self._read_json_body()
                    result = app.create_user_in_group(
                        user,
                        group_id=group_id,
                        username=str(body.get("username") or ""),
                        password=str(body.get("password") or ""),
                        display_name=body.get("display_name"),
                        role=str(body.get("role") or ""),
                    )
                    self._send_json(201, result)
                    return

                self._send_json(404, {"error": "Not found"})
            except APIError as err:
                self._send_json(err.status, {"error": err.message})
            except Exception as exc:
                sys.stderr.write(f"[{now_iso()}] Unhandled POST error on {path}: {exc!r}\n")
                self._send_json(500, {"error": "Internal server error"})

    return WikiRequestHandler


def create_server(
    host: str,
    port: int,
    app: WikiDaemonApp,
) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer((host, port), make_handler(app))
    server.daemon_threads = True
    return server


def main() -> None:
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8091"))
    data_dir = Path(os.environ.get("DATA_DIR", "/data"))
    public_repo_dir = Path(os.environ.get("PUBLIC_REPO_DIR", "/repo/public"))
    admin_password = os.environ.get("ADMIN_PASSWORD", "scbc-admin-2026")
    jwt_secret = os.environ.get("JWT_SECRET", "")
    allowed_origin = os.environ.get("ALLOWED_ORIGIN", "")
    cookie_secure = os.environ.get("COOKIE_SECURE", "").lower() in {"1", "true", "yes"}
    public_auto_push = os.environ.get("PUBLIC_AUTO_PUSH", "").lower() in {"1", "true", "yes"}
    public_git_remote = os.environ.get("PUBLIC_GIT_REMOTE", "origin")
    public_git_branch = os.environ.get("PUBLIC_GIT_BRANCH", "main")
    public_ssh_key_path = os.environ.get("PUBLIC_SSH_KEY_PATH", "")

    app = WikiDaemonApp(
        data_dir=data_dir,
        public_repo_dir=public_repo_dir,
        admin_password=admin_password,
        jwt_secret=jwt_secret,
        allowed_origin=allowed_origin,
        cookie_secure=cookie_secure,
        public_auto_push=public_auto_push,
        public_git_remote=public_git_remote,
        public_git_branch=public_git_branch,
        public_ssh_key_path=public_ssh_key_path,
    )
    server = create_server(host, port, app)
    print(f"SCBC Wiki Daemon listening on http://{host}:{port} (data={data_dir}, public={public_repo_dir})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
