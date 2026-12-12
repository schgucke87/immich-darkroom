"""Password login with a signed session cookie.

Active only when APP_PASSWORD is set; APP_USERNAME additionally requires a
user name.  The cookie holds `<expiry>.<hmac>`; the HMAC key is derived from a
random secret stored in DATA_DIR/session.key *and* the credentials, so changing
APP_USERNAME or APP_PASSWORD logs out every session.  Failed logins are rate
limited per client and globally.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import html
import os
import secrets
import time
from collections import defaultdict, deque
from pathlib import Path
from urllib.parse import quote

from fastapi import Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

COOKIE = "darkroom_session"
PUBLIC_PATHS = {"/healthz", "/login", "/favicon.ico", "/api/logout", "/manifest.webmanifest", "/sw.js", "/version.json"}

# brute-force protection
PER_CLIENT_MAX = 5       # failures per client ...
GLOBAL_MAX = 30          # ... and overall ...
WINDOW = 15 * 60         # ... within this many seconds -> locked for WINDOW


class Auth:
    def __init__(self, password: str, data_dir: Path, days: float, username: str = ""):
        self.password = password
        self.username = username
        self.enabled = bool(password)
        # browsers keep cookies at most 400 days; below ~1 h "remember" is pointless
        days = min(400.0, max(1 / 24, days)) if days > 0 else 30.0
        self.max_age = int(days * 86400)
        self.short_age = 12 * 3600  # "don't remember": browser session, max 12 h
        self.key = b""
        if self.enabled:
            secret = self._secret(data_dir)
            cred = b"pw:" + password.encode()
            if username:
                cred = b"user:" + username.encode() + b"\0" + cred
            self.key = hmac.new(secret, cred, hashlib.sha256).digest()
        self.fails_client: dict[str, deque] = defaultdict(deque)
        self.fails_all: deque = deque()

    @staticmethod
    def _secret(data_dir: Path) -> bytes:
        env = os.environ.get("SESSION_SECRET")
        if env:
            return env.encode()
        p = data_dir / "session.key"
        if not p.exists():
            p.write_bytes(secrets.token_bytes(32))
            try:
                p.chmod(0o600)
            except OSError:
                pass
        return p.read_bytes()

    # ------------------------------------------------------------ tokens
    def _sign(self, exp: int) -> str:
        mac = hmac.new(self.key, str(exp).encode(), hashlib.sha256).hexdigest()
        return f"{exp}.{mac}"

    def valid(self, token: str | None) -> bool:
        if not token or "." not in token:
            return False
        exp_s, mac = token.split(".", 1)
        if not exp_s.isdigit() or int(exp_s) < time.time():
            return False
        good = hmac.new(self.key, exp_s.encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(mac, good)

    def check(self, user: str, pw: str) -> bool:
        """Constant-time check of user name (if configured) and password."""
        ok_pw = hmac.compare_digest(pw.encode(), self.password.encode())
        ok_user = hmac.compare_digest(user.strip().casefold().encode(), self.username.strip().casefold().encode()) if self.username else True
        return ok_pw and ok_user

    # ------------------------------------------------------------ rate limit
    @staticmethod
    def client_id(request: Request) -> str:
        # behind a reverse proxy the last X-Forwarded-For entry is the one the
        # proxy added; without a proxy fall back to the socket address
        xff = request.headers.get("x-forwarded-for")
        if xff:
            return xff.split(",")[-1].strip()
        return request.client.host if request.client else "?"

    def _prune(self, q: deque, now: float):
        while q and q[0] < now - WINDOW:
            q.popleft()

    def locked(self, cid: str) -> int:
        """Seconds until login is possible again (0 = not locked)."""
        now = time.time()
        qc = self.fails_client[cid]
        self._prune(qc, now)
        self._prune(self.fails_all, now)
        if len(qc) >= PER_CLIENT_MAX:
            return int(qc[0] + WINDOW - now) + 1
        if len(self.fails_all) >= GLOBAL_MAX:
            return int(self.fails_all[0] + WINDOW - now) + 1
        return 0

    def fail(self, cid: str):
        now = time.time()
        self.fails_client[cid].append(now)
        self.fails_all.append(now)

    def succeed(self, cid: str):
        self.fails_client.pop(cid, None)

    # ------------------------------------------------------------ cookie
    def set_cookie(self, resp: Response, request: Request, remember: bool):
        age = self.max_age if remember else self.short_age
        token = self._sign(int(time.time()) + age)
        secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto", "").lower() == "https"
        resp.set_cookie(
            COOKIE, token, max_age=age if remember else None, httponly=True, secure=secure,
            samesite="lax", path="/",
        )

    @staticmethod
    def clear_cookie(resp: Response):
        resp.delete_cookie(COOKIE, path="/")

    # ------------------------------------------------------------ middleware
    async def guard(self, request: Request) -> Response | None:
        """Return a response if the request must be stopped, else None."""
        if not self.enabled:
            return None
        path = request.url.path
        if path in PUBLIC_PATHS or path.startswith(("/static/css/", "/static/icons/")):
            return None
        if self.valid(request.cookies.get(COOKIE)):
            return None
        if path.startswith("/api/"):
            return JSONResponse({"error": "Nicht angemeldet", "login": True}, status_code=401)
        nxt = path + (f"?{request.url.query}" if request.url.query else "")
        return RedirectResponse(f"/login?next={quote(nxt)}", status_code=303)

    # ------------------------------------------------------------ pages
    def login_page(self, nxt: str = "/", error: str = "", status: int = 200) -> HTMLResponse:
        days = round(self.max_age / 86400)
        err = f'<p class="err">{html.escape(error)}</p>' if error else ""
        user_field = (
            '<label for="user">Benutzername</label>\n'
            '<input id="user" type="text" name="username" autocomplete="username" autocapitalize="none" '
            'autocorrect="off" spellcheck="false" autofocus required>\n'
        ) if self.username else ""
        body = f"""<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#090c12">
<link rel="icon" href="/static/icons/logo.svg?v=3" type="image/svg+xml">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<meta name="apple-mobile-web-app-title" content="Darkroom">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/static/icons/apple-touch-icon.png?v=3">
<title>Anmelden · Darkroom</title>
<link rel="stylesheet" href="/static/css/app.css">
<style>
body{{display:flex;align-items:center;justify-content:center;height:100vh;overflow:auto}}
form{{background:var(--bg2);border:1px solid var(--line);border-radius:8px;padding:24px 26px;width:320px;max-width:92vw}}
h1{{font-size:18px;margin:0 0 18px;display:flex;align-items:center;gap:8px}}
input[type=password],input[type=text]{{width:100%;margin:6px 0 12px;padding:8px;font-size:16px}}
label.r{{display:flex;gap:8px;align-items:center;color:var(--muted);margin-bottom:16px}}
button{{width:100%;padding:8px}} .err{{color:var(--danger);margin:0 0 12px}}
</style></head><body>
<form method="post" action="/login">
<h1><span class="logo"></span>Darkroom</h1>
{err}
{user_field}<label for="pw">Passwort</label>
<input id="pw" type="password" name="password" autocomplete="current-password" {"" if self.username else "autofocus "}required>
<input type="hidden" name="next" value="{html.escape(nxt)}">
<label class="r"><input type="checkbox" name="remember" value="1" checked> Angemeldet bleiben ({days} Tage)</label>
<button class="primary" type="submit">Anmelden</button>
</form></body></html>"""
        return HTMLResponse(body, status_code=status, headers={"Cache-Control": "no-store"})


def safe_next(nxt: str | None) -> str:
    if not nxt or not nxt.startswith("/") or nxt.startswith("//") or "\\" in nxt:
        return "/"
    return nxt


async def slow_fail():
    # make online guessing slower; does not block other requests
    await asyncio.sleep(1.0)
