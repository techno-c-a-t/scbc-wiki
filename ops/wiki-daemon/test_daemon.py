#!/usr/bin/env python3
"""
Unit + HTTP integration test suite for SCBC Wiki Daemon (md_render.py + daemon.py).
Uses Python 3.12 stdlib unittest + http.client only.
"""

from __future__ import annotations

import http.client
import json
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

import daemon  # noqa: E402
import md_render  # noqa: E402


class TestMarkdownRenderer(unittest.TestCase):
    def test_frontmatter_parse_and_serialize(self) -> None:
        raw = (
            '---\n'
            'title: "Mr4eboba \\"Pro\\""\n'
            'group: staff\n'
            'tags:\n'
            '  - member\n'
            '  - ability\n'
            '---\n\n'
            'Привет, **SCBC**!\n'
        )
        meta, body = md_render.parse_frontmatter(raw)
        self.assertEqual(meta["title"], 'Mr4eboba "Pro"')
        self.assertEqual(meta["group"], "staff")
        self.assertEqual(meta["tags"], ["member", "ability"])
        self.assertEqual(body, "Привет, **SCBC**!\n")

        # Inline tags syntax
        meta2, body2 = md_render.parse_frontmatter('---\ntitle: "Ops"\ntags: [staff, ops]\n---\nBody')
        self.assertEqual(meta2["title"], "Ops")
        self.assertEqual(meta2["tags"], ["staff", "ops"])
        self.assertEqual(body2, "Body")

        # Public serialization omits group
        pub_md = md_render.serialize_markdown("Public Title", "Hello", tags=["a", "b"], group="public")
        self.assertNotIn("group:", pub_md)
        self.assertIn('title: "Public Title"', pub_md)

        # Private serialization includes group
        priv_md = md_render.serialize_markdown("Private Title", "Secret", tags=["staff"], group="staff")
        self.assertIn("group: staff", priv_md)

    def test_quartz_callouts_exact_markup(self) -> None:
        for ctype in ("ability", "profile", "quote", "tip", "warning", "info"):
            md = f"> [!{ctype}] Заголовок {ctype}\n> - **Плюс:** работает отлично\n"
            html_out = md_render.render_markdown(md)
            expected_prefix = (
                f'<blockquote class="callout {ctype}" data-callout="{ctype}">'
                f'<div class="callout-title">'
                f'<div class="callout-icon"></div>'
                f'<div class="callout-title-inner"><p>Заголовок {ctype}</p></div>'
                f'</div>'
                f'<div class="callout-content">'
            )
            self.assertIn(expected_prefix, html_out)
            self.assertIn("<li><strong>Плюс:</strong> работает отлично</li>", html_out)
            self.assertTrue(html_out.endswith("</div></blockquote>"))

    def test_blocks_inline_tables_links_embeds(self) -> None:
        md = (
            "---\ntitle: Test\n---\n\n"
            "# Заголовок 1\n"
            "## Заголовок 2\n"
            "### Заголовок 3\n"
            "#### Заголовок 4\n\n"
            "![[assets/scbc-banner.jpg|Баннер SCBC]]\n\n"
            "Текст с **жирным**, *курсивом*, `inline_code`, "
            "[[members/mr4eboba|Mr4eboba]] и [Telegram](https://t.me/scbcminecraft).\n\n"
            "```python\n"
            "x = 1 < 2\n"
            "```\n\n"
            "- пункт 1\n"
            "  - подпункт\n"
            "- пункт 2\n\n"
            "1. первый\n"
            "2. второй\n\n"
            "| Имя | Роль |\n"
            "| :--- | ---: |\n"
            "| `technocat` | **Admin** |\n"
        )
        out = md_render.render_markdown(md)
        self.assertIn("<h1 ", out)
        self.assertIn("<h2 ", out)
        self.assertIn("<h3 ", out)
        self.assertIn("<h4 ", out)
        self.assertIn('<img src="/assets/scbc-banner.jpg" alt="Баннер SCBC" loading="lazy" />', out)
        self.assertIn("<strong>жирным</strong>", out)
        self.assertIn("<em>курсивом</em>", out)
        self.assertIn("<code>inline_code</code>", out)
        self.assertIn(
            '<a href="/members/mr4eboba" class="internal alias" data-slug="members/mr4eboba">Mr4eboba</a>',
            out,
        )
        self.assertIn('href="https://t.me/scbcminecraft"', out)
        self.assertIn('class="external"', out)
        self.assertIn('<pre><code class="language-python">x = 1 &lt; 2</code></pre>', out)
        self.assertIn("<ul><li>пункт 1<ul><li>подпункт</li></ul></li><li>пункт 2</li></ul>", out)
        self.assertIn("<ol><li>первый</li><li>второй</li></ol>", out)
        self.assertIn('<div class="table-container"><table><thead>', out)
        self.assertIn('<td style="text-align:left"><code>technocat</code></td>', out)
        self.assertIn('<td style="text-align:right"><strong>Admin</strong></td>', out)

    def test_xss_escaped_in_renderer(self) -> None:
        md = (
            '<script>alert("xss")</script>\n\n'
            '<img src=x onerror=alert(1)>\n\n'
            '[bad](javascript:alert(1))\n\n'
            '![[../../etc/passwd]]\n'
        )
        out = md_render.render_markdown(md)
        self.assertNotIn("<script>", out)
        self.assertNotIn("onerror=alert", out.replace("&lt;img src=x onerror=alert(1)&gt;", ""))
        self.assertIn("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;", out)
        self.assertNotIn("javascript:", out)
        self.assertNotIn("/etc/passwd", out)


class TestWikiDaemonHTTP(unittest.TestCase):
    def setUp(self) -> None:
        self._tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self._tmpdir.name)
        self.data_dir = self.root / "data"
        self.public_repo = self.root / "public-repo"
        self.public_repo.mkdir(parents=True, exist_ok=True)

        # Initialize a real git repo for public content
        self._git(self.public_repo, ["init", "-b", "main"])
        self._git(self.public_repo, ["config", "user.name", "Test Seed"])
        self._git(self.public_repo, ["config", "user.email", "seed@scbc.local"])
        (self.public_repo / "index.md").write_text(
            '---\ntitle: "SCBC Wiki"\n---\n\nДобро пожаловать!\n',
            encoding="utf-8",
        )
        (self.public_repo / "members").mkdir()
        (self.public_repo / "members" / "index.md").write_text(
            '---\ntitle: "Участники"\ntags:\n  - members\n---\n\nСписок участников.\n',
            encoding="utf-8",
        )
        (self.public_repo / "members" / "mr4eboba.md").write_text(
            '---\ntitle: "Mr4eboba"\ntags:\n  - member\n---\n\nИгрок SCBC.\n',
            encoding="utf-8",
        )
        self._git(self.public_repo, ["add", "-A"])
        self._git(self.public_repo, ["commit", "-m", "Initial public seed"])

        self.app = daemon.WikiDaemonApp(
            data_dir=self.data_dir,
            public_repo_dir=self.public_repo,
            admin_password="test-admin-password",
            jwt_secret="",  # exercise auto-persisted .jwt_secret
            allowed_origin="https://wiki.technocat.cc",
        )
        self.server = daemon.create_server("127.0.0.1", 0, self.app)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self._tmpdir.cleanup()

    def _git(self, repo: Path, args: list[str]) -> str:
        res = subprocess.run(
            ["git", *args],
            cwd=str(repo),
            capture_output=True,
            text=True,
            check=True,
        )
        return res.stdout.strip()

    def _req(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        token: str | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], Any]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        req_headers: dict[str, str] = {}
        if token:
            req_headers["Authorization"] = f"Bearer {token}"
        payload_bytes: bytes | None = None
        if body is not None:
            payload_bytes = json.dumps(body).encode("utf-8")
            req_headers["Content-Type"] = "application/json"
            req_headers["Content-Length"] = str(len(payload_bytes))
        if headers:
            req_headers.update(headers)
        conn.request(method, path, body=payload_bytes, headers=req_headers)
        resp = conn.getresponse()
        raw = resp.read()
        resp_headers = {k.lower(): v for k, v in resp.getheaders()}
        conn.close()
        if not raw:
            return resp.status, resp_headers, None
        try:
            return resp.status, resp_headers, json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError:
            return resp.status, resp_headers, raw.decode("utf-8", errors="replace")

    def _login(self, username: str, password: str) -> tuple[int, dict[str, str], Any]:
        return self._req("POST", "/api/auth/login", {"username": username, "password": password})

    def test_health_and_idempotent_seeding(self) -> None:
        status, _, data = self._req("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(data, {"ok": True, "groups_count": 2, "users_count": 1})
        self.assertTrue((self.data_dir / ".jwt_secret").exists())

        # Check seeded staff private git repo
        staff_repo = self.data_dir / "private-repos" / "staff"
        self.assertTrue((staff_repo / ".git").exists())
        for name in ("index.md", "server-ops.md", "moderation-rules.md"):
            p = staff_repo / "staff" / name
            self.assertTrue(p.exists(), f"Missing seeded file: {p}")
            self.assertIn("group: staff", p.read_text(encoding="utf-8"))
        log_out = self._git(staff_repo, ["log", "--oneline"])
        self.assertTrue(len(log_out.splitlines()) >= 1)

        # Re-initializing app on same data_dir is idempotent
        app2 = daemon.WikiDaemonApp(
            data_dir=self.data_dir,
            public_repo_dir=self.public_repo,
            admin_password="different-password-ignored-for-existing",
        )
        self.assertEqual(app2.get_health(), {"ok": True, "groups_count": 2, "users_count": 1})

    def test_auth_login_refresh_rotation_and_logout(self) -> None:
        # Wrong password rejected
        status, _, _ = self._login("technocat", "wrong")
        self.assertEqual(status, 401)

        # Valid login
        status, headers, data = self._login("technocat", "test-admin-password")
        self.assertEqual(status, 200)
        self.assertEqual(data["expires_in"], 900)
        self.assertEqual(data["user"]["username"], "technocat")
        self.assertEqual(data["user"]["groups"], {"public": "admin", "staff": "admin"})
        self.assertIn("public", data["group_meta"])
        self.assertIn("staff", data["group_meta"])
        cookie_hdr = headers.get("set-cookie", "")
        self.assertIn("scbc_refresh=", cookie_hdr)
        self.assertIn("HttpOnly", cookie_hdr)
        self.assertIn("SameSite=Lax", cookie_hdr)
        self.assertIn("Path=/api", cookie_hdr)
        self.assertIn("Max-Age=1209600", cookie_hdr)

        old_refresh = data["refresh_token"]

        # Refresh via Cookie rotates token
        status, headers2, data2 = self._req(
            "POST",
            "/api/auth/refresh",
            headers={"Cookie": f"scbc_refresh={old_refresh}"},
        )
        self.assertEqual(status, 200)
        new_refresh = data2["refresh_token"]
        self.assertNotEqual(new_refresh, old_refresh)
        self.assertIn("scbc_refresh=", headers2.get("set-cookie", ""))

        # Reusing old rotated refresh token MUST fail
        status, _, _ = self._req("POST", "/api/auth/refresh", {"refresh_token": old_refresh})
        self.assertEqual(status, 401)

        # Refresh via JSON body also works
        status, _, data3 = self._req("POST", "/api/auth/refresh", {"refresh_token": new_refresh})
        self.assertEqual(status, 200)
        latest_refresh = data3["refresh_token"]

        # Logout revokes refresh token and clears cookie
        status, logout_hdrs, logout_data = self._req(
            "POST", "/api/auth/logout", {"refresh_token": latest_refresh}
        )
        self.assertEqual(status, 200)
        self.assertEqual(logout_data, {"ok": True})
        self.assertIn("Max-Age=0", logout_hdrs.get("set-cookie", ""))

        # Revoked refresh token cannot refresh
        status, _, _ = self._req("POST", "/api/auth/refresh", {"refresh_token": latest_refresh})
        self.assertEqual(status, 401)

    def test_rbac_viewer_editor_admin_and_groups(self) -> None:
        _, _, admin_login = self._login("technocat", "test-admin-password")
        admin_tok = admin_login["access_token"]

        # Create viewer in staff, editor in staff, editor in public
        st, _, u1 = self._req(
            "POST",
            "/api/groups/staff/users",
            {"username": "alice", "password": "pw1234", "display_name": "Alice", "role": "viewer"},
            token=admin_tok,
        )
        self.assertEqual(st, 201)
        self.assertEqual(u1["user"]["groups"], {"public": "viewer", "staff": "viewer"})

        st, _, _ = self._req(
            "POST",
            "/api/groups/staff/users",
            {"username": "bob", "password": "pw1234", "role": "editor"},
            token=admin_tok,
        )
        self.assertEqual(st, 201)

        st, _, _ = self._req(
            "POST",
            "/api/groups/public/users",
            {"username": "carol", "password": "pw1234", "role": "editor"},
            token=admin_tok,
        )
        self.assertEqual(st, 201)

        # Duplicate username rejected with 409 when creating with a password
        st, _, _ = self._req(
            "POST",
            "/api/groups/staff/users",
            {"username": "alice", "password": "pw1234", "role": "viewer"},
            token=admin_tok,
        )
        self.assertEqual(st, 409)

        # Adding existing user to another group via /users with empty password succeeds
        st, _, add_ex = self._req(
            "POST",
            "/api/groups/public/users",
            {"username": "alice", "password": "", "role": "editor"},
            token=admin_tok,
        )
        self.assertEqual(st, 201, add_ex)
        self.assertTrue(add_ex.get("added_existing"))
        # Restore alice to viewer in public via /members so subsequent assertions remain unchanged
        st, _, _ = self._req(
            "POST",
            "/api/groups/public/members",
            {"username": "alice", "role": "remove"},
            token=admin_tok,
        )
        self.assertEqual(st, 200)

        _, _, alice_login = self._login("alice", "pw1234")
        alice_tok = alice_login["access_token"]
        _, _, bob_login = self._login("bob", "pw1234")
        bob_tok = bob_login["access_token"]
        _, _, carol_login = self._login("carol", "pw1234")
        carol_tok = carol_login["access_token"]

        # Alice (staff viewer): can sync staff, cannot fetch source or save or manage
        st, _, sync_alice = self._req("GET", "/api/sync", token=alice_tok)
        self.assertEqual(st, 200)
        self.assertEqual(len(sync_alice["private_articles"]), 3)

        st, _, _ = self._req("GET", "/api/articles/source?slug=staff/index&group=staff", token=alice_tok)
        self.assertEqual(st, 403)

        st, _, _ = self._req(
            "POST",
            "/api/articles/save",
            {"slug": "staff/index", "group": "staff", "title": "Hack", "tags": [], "body": "no"},
            token=alice_tok,
        )
        self.assertEqual(st, 403)

        st, _, _ = self._req("GET", "/api/groups/staff/members", token=alice_tok)
        self.assertEqual(st, 403)

        # Bob (staff editor): can edit staff, CANNOT edit public, CANNOT manage members or create groups
        st, _, src = self._req("GET", "/api/articles/source?slug=staff/index&group=staff", token=bob_tok)
        self.assertEqual(st, 200)
        self.assertEqual(src["title"], "Раздел команды SCBC")

        st, _, _ = self._req(
            "POST",
            "/api/articles/save",
            {"slug": "index", "group": "public", "title": "No", "tags": [], "body": "denied"},
            token=bob_tok,
        )
        self.assertEqual(st, 403)

        st, _, _ = self._req(
            "POST",
            "/api/groups",
            {"id": "builders", "name": "Строители"},
            token=bob_tok,
        )
        self.assertEqual(st, 403)

        # Carol (public editor): does NOT see staff articles in sync, CANNOT edit staff
        st, _, sync_carol = self._req("GET", "/api/sync", token=carol_tok)
        self.assertEqual(st, 200)
        self.assertEqual(sync_carol["private_articles"], [])
        self.assertEqual(carol_login["user"]["groups"], {"public": "editor"})
        self.assertNotIn("staff", carol_login["group_meta"])

        st, _, _ = self._req(
            "POST",
            "/api/articles/save",
            {"slug": "staff/index", "group": "staff", "title": "Nope", "tags": [], "body": "no"},
            token=carol_tok,
        )
        self.assertEqual(st, 403)

        # Admin manages roles & cannot remove own last admin seat
        st, _, members_resp = self._req("GET", "/api/groups/staff/members", token=admin_tok)
        self.assertEqual(st, 200)
        self.assertEqual(len(members_resp["members"]), 3)
        self.assertEqual(len(members_resp["all_users"]), 4)

        st, _, _ = self._req(
            "POST",
            "/api/groups/staff/members",
            {"username": "technocat", "role": "editor"},
            token=admin_tok,
        )
        self.assertEqual(st, 400)

        st, _, _ = self._req(
            "POST",
            "/api/groups/staff/members",
            {"username": "technocat", "role": "remove"},
            token=admin_tok,
        )
        self.assertEqual(st, 400)

        # Admin promotes alice to editor, then removes alice from staff
        st, _, upd = self._req(
            "POST",
            "/api/groups/staff/members",
            {"username": "alice", "role": "editor"},
            token=admin_tok,
        )
        self.assertEqual(st, 200)
        roles_by_user = {m["username"]: m["role"] for m in upd["members"]}
        self.assertEqual(roles_by_user["alice"], "editor")

        st, _, upd2 = self._req(
            "POST",
            "/api/groups/staff/members",
            {"username": "alice", "role": "remove"},
            token=admin_tok,
        )
        self.assertEqual(st, 200)
        self.assertNotIn("alice", {m["username"] for m in upd2["members"]})

        # Admin creates a new private group
        st, _, new_grp = self._req(
            "POST",
            "/api/groups",
            {"id": "builders", "name": "Команда строителей", "description": "Планы и схемы"},
            token=admin_tok,
        )
        self.assertEqual(st, 201)
        self.assertEqual(new_grp["group"]["id"], "builders")
        builders_idx = self.data_dir / "private-repos" / "builders" / "builders" / "index.md"
        self.assertTrue(builders_idx.exists())
        self.assertIn("group: builders", builders_idx.read_text(encoding="utf-8"))

    def test_sync_etag_304_and_git_commits_public_and_staff(self) -> None:
        _, _, login_data = self._login("technocat", "test-admin-password")
        tok = login_data["access_token"]

        # Unauthenticated sync fails
        st, _, _ = self._req("GET", "/api/sync")
        self.assertEqual(st, 401)

        # Initial sync
        st, hdrs, sync1 = self._req("GET", "/api/sync", token=tok)
        self.assertEqual(st, 200)
        etag1 = sync1["etag"]
        self.assertEqual(hdrs.get("etag"), f'"{etag1}"')
        self.assertEqual(len(sync1["private_articles"]), 3)
        self.assertEqual(sync1["public_overrides"], [])

        # Verify Quartz callout HTML rendered in seeded staff articles
        ops_art = next(a for a in sync1["private_articles"] if a["slug"] == "staff/server-ops")
        self.assertIn('class="callout warning" data-callout="warning"', ops_art["html"])
        self.assertIn('<div class="table-container">', ops_art["html"])

        # Delta sync 304 via If-None-Match header
        st, hdrs_304, body_304 = self._req(
            "GET", "/api/sync", token=tok, headers={"If-None-Match": f'"{etag1}"'}
        )
        self.assertEqual(st, 304)
        self.assertEqual(hdrs_304.get("etag"), f'"{etag1}"')
        self.assertIsNone(body_304)

        # Delta sync 304 via ?etag= query parameter
        st, _, _ = self._req("GET", f"/api/sync?{urlencode({'etag': etag1})}", token=tok)
        self.assertEqual(st, 304)

        # Read source for public articles (direct slug and directory index slug)
        st, _, idx_src = self._req("GET", "/api/articles/source?slug=index&group=public", token=tok)
        self.assertEqual(st, 200)
        self.assertEqual(idx_src["slug"], "index")

        st, _, dir_src = self._req("GET", "/api/articles/source?slug=members&group=public", token=tok)
        self.assertEqual(st, 200)
        self.assertEqual(dir_src["slug"], "members/index")

        # Save a PUBLIC article and verify real git commit + public_overrides.json + new ETag
        st, _, pub_save = self._req(
            "POST",
            "/api/articles/save",
            {
                "slug": "members/mr4eboba",
                "group": "public",
                "title": "Mr4eboba",
                "tags": ["member", "ability"],
                "body": "> [!ability] Баланс\n> - **Плюс:** `/fin4eb`\n",
                "commit_message": "Update Mr4eboba ability",
            },
            token=tok,
        )
        self.assertEqual(st, 200)
        self.assertTrue(pub_save["ok"])
        self.assertTrue(pub_save["commit_sha"])
        self.assertNotEqual(pub_save["etag"], etag1)
        self.assertNotIn("group:", pub_save["markdown"])
        self.assertIn('class="callout ability" data-callout="ability"', pub_save["html"])

        pub_log = self._git(self.public_repo, ["log", "-1", "--format=%an <%ae> | %s"])
        self.assertEqual(pub_log, "technocat <technocat@scbc.local> | Update Mr4eboba ability")

        # Saving identical content again does not fail on empty git diff
        st, _, pub_save_noop = self._req(
            "POST",
            "/api/articles/save",
            {
                "slug": "members/mr4eboba",
                "group": "public",
                "title": "Mr4eboba",
                "tags": ["member", "ability"],
                "body": "> [!ability] Баланс\n> - **Плюс:** `/fin4eb`\n",
            },
            token=tok,
        )
        self.assertEqual(st, 200)
        self.assertEqual(pub_save_noop["commit_sha"], pub_save["commit_sha"])

        # Save a STAFF article without `staff/` prefix -> auto-prefixed + real git commit
        st, _, staff_save = self._req(
            "POST",
            "/api/articles/save",
            {
                "slug": "incident-log",
                "group": "staff",
                "title": "Журнал инцидентов",
                "tags": ["staff", "ops"],
                "body": "Инцидент #1 успешно решён.",
                "commit_message": "Add incident log",
            },
            token=tok,
        )
        self.assertEqual(st, 200)
        self.assertEqual(staff_save["slug"], "staff/incident-log")
        self.assertIn("group: staff", staff_save["markdown"])
        self.assertTrue(staff_save["commit_sha"])

        staff_repo = self.data_dir / "private-repos" / "staff"
        staff_log = self._git(staff_repo, ["log", "-1", "--format=%an <%ae> | %s"])
        self.assertEqual(staff_log, "technocat <technocat@scbc.local> | Add incident log")

        # Sync with old ETag now returns 200 with both public override and 4 staff articles
        st, _, sync2 = self._req(
            "GET", "/api/sync", token=tok, headers={"If-None-Match": f'"{etag1}"'}
        )
        self.assertEqual(st, 200)
        self.assertNotEqual(sync2["etag"], etag1)
        self.assertEqual(len(sync2["private_articles"]), 4)
        self.assertEqual(len(sync2["public_overrides"]), 1)
        self.assertEqual(sync2["public_overrides"][0]["slug"], "members/mr4eboba")

    def test_security_xss_path_traversal_forbidden_and_cors(self) -> None:
        _, _, login_data = self._login("technocat", "test-admin-password")
        tok = login_data["access_token"]

        # Bad slugs: path traversal, spaces, non-ASCII, forbidden paths
        bad_slugs = [
            "../etc/passwd",
            "members/../../escape",
            "members/bad slug",
            "members/кириллица",
            "CNAME",
            ".github/workflows/deploy",
            "LICENSE",
            ".git/config",
        ]
        for bad in bad_slugs:
            st, _, _ = self._req(
                "POST",
                "/api/articles/save",
                {"slug": bad, "group": "public", "title": "Bad", "tags": [], "body": "text"},
                token=tok,
            )
            self.assertEqual(st, 400, f"Expected 400 for slug={bad!r}, got {st}")

        # Unsafe HTML/JS payloads
        unsafe_bodies = [
            "<script>alert(1)</script>",
            '<iframe src="https://evil.test"></iframe>',
            "<object data='x'></object>",
            "<embed src='x'>",
            "[click](javascript:alert(1))",
            '<img src="x" onerror=alert(1)>',
            '<svg onload="alert(1)">',
        ]
        for payload in unsafe_bodies:
            st, _, _ = self._req(
                "POST",
                "/api/articles/save",
                {"slug": "members/safe-slug", "group": "public", "title": "Test", "tags": [], "body": payload},
                token=tok,
            )
            self.assertEqual(st, 400, f"Expected 400 for unsafe payload={payload!r}, got {st}")

        # Oversized article (> 2 MB) rejected
        huge_body = "a" * (2 * 1024 * 1024 + 100)
        st, _, _ = self._req(
            "POST",
            "/api/articles/save",
            {"slug": "members/huge", "group": "public", "title": "Huge", "tags": [], "body": huge_body},
            token=tok,
        )
        self.assertEqual(st, 400)

        # CORS preflight
        st, hdrs, _ = self._req(
            "OPTIONS",
            "/api/sync",
            headers={"Origin": "https://wiki.technocat.cc"},
        )
        self.assertEqual(st, 204)
        self.assertEqual(hdrs.get("access-control-allow-origin"), "https://wiki.technocat.cc")
        self.assertEqual(hdrs.get("access-control-allow-credentials"), "true")

    def _multipart_upload(
        self,
        fields: dict[str, str],
        filename: str,
        file_bytes: bytes,
        content_type: str = "image/png",
        token: str | None = None,
    ) -> tuple[int, dict[str, str], dict]:
        import urllib.request
        import urllib.error

        boundary = "----SCBCTestBoundary7f9a2b"
        chunks: list[bytes] = []
        for k, v in fields.items():
            chunks.append(
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{k}"\r\n\r\n'
                f"{v}\r\n".encode("utf-8")
            )
        chunks.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f"Content-Type: {content_type}\r\n\r\n".encode("utf-8")
        )
        chunks.append(file_bytes)
        chunks.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
        body = b"".join(chunks)

        hdrs = {
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Content-Length": str(len(body)),
        }
        if token:
            hdrs["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/assets/upload",
            data=body,
            headers=hdrs,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw = resp.read()
                return resp.status, {k.lower(): v for k, v in resp.headers.items()}, json.loads(raw)
        except urllib.error.HTTPError as e:
            raw = e.read()
            return e.code, {k.lower(): v for k, v in e.headers.items()}, json.loads(raw) if raw else {}

    def test_delete_articles_and_sections_with_protections(self) -> None:
        st, _, login = self._req("POST", "/api/auth/login", {"username": "technocat", "password": "test-admin-password"})
        self.assertEqual(st, 200)
        tok = login["access_token"]

        # Cannot delete public root index or staff root index
        st, _, _ = self._req("POST", "/api/articles/delete", {"slug": "index", "group": "public"}, token=tok)
        self.assertEqual(st, 400)
        st, _, _ = self._req("POST", "/api/articles/delete", {"slug": "staff/index", "group": "staff"}, token=tok)
        self.assertEqual(st, 400)

        # Create new section guides/index and child guides/getting-started
        st, _, _ = self._req(
            "POST",
            "/api/articles/save",
            {"slug": "guides/index", "group": "public", "title": "Гайды", "tags": ["guides"], "body": "Раздел гайдов."},
            token=tok,
        )
        self.assertEqual(st, 200)
        st, _, _ = self._req(
            "POST",
            "/api/articles/save",
            {"slug": "guides/getting-started", "group": "public", "title": "Старт", "tags": [], "body": "Текст."},
            token=tok,
        )
        self.assertEqual(st, 200)

        # Deleting non-empty section guides/index must fail with 409
        st, _, err = self._req("POST", "/api/articles/delete", {"slug": "guides/index", "group": "public"}, token=tok)
        self.assertEqual(st, 409)
        self.assertIn("не пуст", err.get("error", ""))

        # Delete child first -> 200 + marked in deleted_public_slugs
        st, _, res = self._req(
            "POST",
            "/api/articles/delete",
            {"slug": "guides/getting-started", "group": "public"},
            token=tok,
        )
        self.assertEqual(st, 200)
        self.assertTrue(res["ok"])
        self.assertTrue(res["commit_sha"])
        self.assertFalse((self.public_repo / "guides" / "getting-started.md").exists())

        # Now empty section guides/index can be deleted and empty directory pruned
        st, _, res2 = self._req("POST", "/api/articles/delete", {"slug": "guides/index", "group": "public"}, token=tok)
        self.assertEqual(st, 200)
        self.assertFalse((self.public_repo / "guides").exists())

        # Sync lists deleted_public_slugs
        st, _, sync = self._req("GET", "/api/sync", token=tok)
        self.assertEqual(st, 200)
        self.assertIn("guides/getting-started", sync["deleted_public_slugs"])
        self.assertIn("guides/index", sync["deleted_public_slugs"])

        # Re-creating clears deleted mark
        st, _, _ = self._req(
            "POST",
            "/api/articles/save",
            {"slug": "guides/index", "group": "public", "title": "Гайды 2", "tags": [], "body": "Новый."},
            token=tok,
        )
        self.assertEqual(st, 200)
        st, _, sync2 = self._req("GET", "/api/sync", token=tok)
        self.assertNotIn("guides/index", sync2["deleted_public_slugs"])

        # Delete private staff article
        st, _, _ = self._req(
            "POST",
            "/api/articles/save",
            {"slug": "staff/temp-note", "group": "staff", "title": "Временная", "tags": [], "body": "Удалить."},
            token=tok,
        )
        self.assertEqual(st, 200)
        st, _, del_priv = self._req("POST", "/api/articles/delete", {"slug": "staff/temp-note", "group": "staff"}, token=tok)
        self.assertEqual(st, 200)
        self.assertTrue(del_priv["ok"])

    def test_image_upload_resize_limits_dedup_and_private_serving(self) -> None:
        import io as _io
        import urllib.request
        import urllib.error
        from PIL import Image

        st, login_hdrs, login = self._req("POST", "/api/auth/login", {"username": "technocat", "password": "test-admin-password"})
        self.assertEqual(st, 200)
        tok = login["access_token"]
        cookie_hdr = login_hdrs.get("set-cookie", "").split(";", 1)[0]

        # Build an oversized 2800x1600 RGBA PNG to verify Lanczos resize -> <=1920x1080 JPG
        img = Image.new("RGBA", (2800, 1600), (45, 180, 120, 200))
        buf = _io.BytesIO()
        img.save(buf, format="PNG")
        png_bytes = buf.getvalue()

        # Upload to public
        st, _, up = self._multipart_upload(
            {"group": "public", "slug": "events/winter-cup"},
            "screenshot.png",
            png_bytes,
            token=tok,
        )
        self.assertEqual(st, 201, up)
        self.assertTrue(up["ok"])
        self.assertLessEqual(up["width"], 1920)
        self.assertLessEqual(up["height"], 1080)
        self.assertTrue(up["path"].startswith("assets/uploads/events/winter-cup/"))
        self.assertTrue(up["path"].endswith(".jpg"))
        self.assertTrue(up["markdown"].startswith("![[assets/uploads/events/winter-cup/"))
        self.assertFalse(up["deduplicated"])

        # Deduplication on identical re-upload
        st, _, up2 = self._multipart_upload(
            {"group": "public", "slug": "events/winter-cup"},
            "copy.png",
            png_bytes,
            token=tok,
        )
        self.assertEqual(st, 201)
        self.assertTrue(up2["deduplicated"])
        self.assertEqual(up2["path"], up["path"])

        # Public asset is fetchable without auth via /api/assets/public/...
        rel_after_assets = up["path"][len("assets/") :]
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/api/assets/public/{rel_after_assets}", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            self.assertTrue(resp.read()[:3] == b"\xff\xd8\xff")

        # Reject SVG / script masquerading as PNG
        st, _, _ = self._multipart_upload(
            {"group": "public", "slug": "events/winter-cup"},
            "evil.png",
            b"<svg onload=alert(1)></svg>",
            token=tok,
        )
        self.assertEqual(st, 400)

        # Reject post-compression > limit (simulate strict 4MB check via monkeypatching MAX_IMAGE_COMPRESSED_BYTES)
        orig_limit = daemon.MAX_IMAGE_COMPRESSED_BYTES
        try:
            daemon.MAX_IMAGE_COMPRESSED_BYTES = 100
            st, _, err = self._multipart_upload(
                {"group": "public", "slug": "events/winter-cup"},
                "still-big.png",
                png_bytes,
                token=tok,
            )
            self.assertEqual(st, 413)
            self.assertIn("4 МБ", err.get("error", ""))
        finally:
            daemon.MAX_IMAGE_COMPRESSED_BYTES = orig_limit

        # Upload to private staff group
        st, _, priv_up = self._multipart_upload(
            {"group": "staff", "slug": "staff/index"},
            "secret.png",
            png_bytes,
            token=tok,
        )
        self.assertEqual(st, 201, priv_up)
        self.assertTrue(priv_up["url"].startswith("/api/assets/staff/"))

        # Unauthenticated fetch to private asset -> 401
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(f"http://127.0.0.1:{self.port}{priv_up['url']}", timeout=5)
        self.assertEqual(ctx.exception.code, 401)

        # Fetch private asset via scbc_refresh cookie (how native <img> works!) -> 200
        req_cookie = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{priv_up['url']}",
            headers={"Cookie": cookie_hdr},
        )
        with urllib.request.urlopen(req_cookie, timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.read()[:3], b"\xff\xd8\xff")

    def test_article_move_same_and_cross_group(self) -> None:
        _, _, login = self._login("technocat", "test-admin-password")
        tok = login["access_token"]

        # Create a test article in public root
        st, _, _ = self._req(
            "POST",
            "/api/articles/save",
            {"slug": "draft-note", "group": "public", "title": "Черновик", "tags": ["note"], "body": "Текст черновика."},
            token=tok,
        )
        self.assertEqual(st, 200)
        self.assertTrue((self.public_repo / "draft-note.md").exists())

        # Protected root pages cannot be moved
        st, _, _ = self._req(
            "POST",
            "/api/articles/move",
            {"from_group": "public", "from_slug": "index", "to_group": "public", "to_slug": "about/index"},
            token=tok,
        )
        self.assertEqual(st, 400)

        st, _, _ = self._req(
            "POST",
            "/api/articles/move",
            {"from_group": "staff", "from_slug": "staff/index", "to_group": "staff", "to_slug": "staff/other"},
            token=tok,
        )
        self.assertEqual(st, 400)

        # Non-empty section index cannot be moved -> 409
        st, _, _ = self._req(
            "POST",
            "/api/articles/move",
            {"from_group": "public", "from_slug": "members/index", "to_group": "public", "to_slug": "people/index"},
            token=tok,
        )
        self.assertEqual(st, 409)

        # Moving onto existing article -> 409
        st, _, _ = self._req(
            "POST",
            "/api/articles/move",
            {"from_group": "public", "from_slug": "draft-note", "to_group": "public", "to_slug": "members/mr4eboba"},
            token=tok,
        )
        self.assertEqual(st, 409)

        # Same-group move: public root -> members/draft-note
        st, _, mv = self._req(
            "POST",
            "/api/articles/move",
            {
                "from_group": "public",
                "from_slug": "draft-note",
                "to_group": "public",
                "to_slug": "members/draft-note",
                "commit_message": "Move draft into members",
            },
            token=tok,
        )
        self.assertEqual(st, 200, mv)
        self.assertTrue(mv["ok"])
        self.assertEqual(mv["from_slug"], "draft-note")
        self.assertEqual(mv["to_slug"], "members/draft-note")
        self.assertEqual(mv["article"]["title"], "Черновик")
        self.assertFalse((self.public_repo / "draft-note.md").exists())
        self.assertTrue((self.public_repo / "members" / "draft-note.md").exists())

        # Sync reflects old slug deleted and new slug in public_overrides
        st, _, sync = self._req("GET", "/api/sync", token=tok)
        self.assertEqual(st, 200)
        self.assertIn("draft-note", sync["deleted_public_slugs"])
        ov_slugs = {o["slug"] for o in sync["public_overrides"]}
        self.assertIn("members/draft-note", ov_slugs)
        self.assertNotIn("draft-note", ov_slugs)

        # Cross-group move: public -> staff
        st, _, mv2 = self._req(
            "POST",
            "/api/articles/move",
            {
                "from_group": "public",
                "from_slug": "members/draft-note",
                "to_group": "staff",
                "to_slug": "internal-draft",
            },
            token=tok,
        )
        self.assertEqual(st, 200, mv2)
        self.assertEqual(mv2["to_group"], "staff")
        self.assertEqual(mv2["to_slug"], "staff/internal-draft")
        self.assertFalse((self.public_repo / "members" / "draft-note.md").exists())
        staff_file = self.data_dir / "private-repos" / "staff" / "staff" / "internal-draft.md"
        self.assertTrue(staff_file.exists())
        self.assertIn("group: staff", staff_file.read_text(encoding="utf-8"))

        # Cross-group move back: staff -> public
        st, _, mv3 = self._req(
            "POST",
            "/api/articles/move",
            {
                "from_group": "staff",
                "from_slug": "staff/internal-draft",
                "to_group": "public",
                "to_slug": "members/published-draft",
            },
            token=tok,
        )
        self.assertEqual(st, 200, mv3)
        self.assertFalse(staff_file.exists())
        pub_file = self.public_repo / "members" / "published-draft.md"
        self.assertTrue(pub_file.exists())
        self.assertNotIn("group: staff", pub_file.read_text(encoding="utf-8"))

        # RBAC check: public-only editor cannot move to staff
        self._req(
            "POST",
            "/api/groups/public/users",
            {"username": "pubed", "password": "pw1234", "role": "editor"},
            token=tok,
        )
        _, _, pubed_login = self._login("pubed", "pw1234")
        st, _, _ = self._req(
            "POST",
            "/api/articles/move",
            {
                "from_group": "public",
                "from_slug": "members/published-draft",
                "to_group": "staff",
                "to_slug": "staff/stolen",
            },
            token=pubed_login["access_token"],
        )
        self.assertEqual(st, 403)


if __name__ == "__main__":
    unittest.main(verbosity=2)
