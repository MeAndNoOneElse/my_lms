import argparse
import datetime as dt
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from hmac import compare_digest
import json
import os
from pathlib import Path
import re
import secrets
import signal
import threading
import time
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from . import desktop
from .store import DEFAULT_GROUPS, Store, clean_host, valid_groups
from .videos import MAX_SECONDS, canonical_video, resolve_duration

ROOT = Path(__file__).resolve().parent
STATIC = {"/": ("dashboard.html", "text/html; charset=utf-8"), "/app.js": ("dashboard.js", "text/javascript; charset=utf-8"),
          "/style.css": ("dashboard.css", "text/css; charset=utf-8")}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def sync_target(value):
    if not isinstance(value, str) or not re.fullmatch(r"http://127\.0\.0\.1:\d{1,5}", value):
        raise ValueError("Адрес LMS: http://127.0.0.1:<порт>.")
    try:
        port = urlsplit(value).port
        if not port:
            raise ValueError()
    except ValueError:
        raise ValueError("Некорректный порт LMS.") from None
    return f"http://127.0.0.1:{port}/api/activity/ingest"


def sync_once(store):
    with store.sync_lock:
        return _sync_locked(store)


def _sync_locked(store):
    sync = store.get("sync")
    if not sync:
        store.sync_status = "Не настроена"
        return
    first = (dt.date.today() - dt.timedelta(days=29)).isoformat()
    rows = store.recent(first)[:4000]
    request = Request(sync_target(sync["origin"]), data=json.dumps({"rows": rows}).encode(),
                      headers={"Content-Type": "application/json", "Authorization": "Bearer " + sync["key"]})
    try:
        with build_opener(ProxyHandler({}), NoRedirect).open(request, timeout=4) as response:
            if response.status != 200:
                raise ValueError()
        store.sync_status = "Отправлено: " + dt.datetime.now().strftime("%H:%M:%S")
    except (OSError, ValueError):
        store.sync_status = "Не отправлено: проверьте адрес и актуальность ключа"


def handler_for(store, port, storage, panel_key):
    origins = (f"http://127.0.0.1:{port}", f"http://localhost:{port}")
    hosts = {o.split("://")[1] for o in origins}
    resolve_lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            self.request.settimeout(5)
            super().setup()

        def log_message(self, *_):
            pass

        def reply(self, status, data=None, content_type="application/json; charset=utf-8"):
            body = (data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()) if data is not None else b""
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
            origin = self.headers.get("Origin", "")
            if self.path.startswith("/api/firefox/") and re.fullmatch(r"moz-extension://[0-9a-fA-F-]{36}", origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "authorization, content-type")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.end_headers()
            if body:
                try:
                    self.wfile.write(body)
                except OSError:
                    pass

        def safe_host(self):
            if self.headers.get("Host") not in hosts:
                self.reply(403, {"error": "Только локальный адрес"})
                return False
            return True

        def extension(self):
            auth = self.headers.get("Authorization", "")
            required = "Bearer " + store.get("extension_token")
            if not compare_digest(auth.encode(), required.encode()):
                self.reply(401, {"error": "Сначала подключите расширение в настройках Firefox"})
                return False
            return True

        def panel_auth(self):
            auth = self.headers.get("Authorization", "")
            if not compare_digest(auth.encode(), ("Bearer " + panel_key).encode()):
                self.reply(401, {"error": "Панель закрыта. Введите локальный ключ владельца."})
                return False
            return True

        def read_json(self):
            if self.headers.get_content_type() != "application/json":
                raise ValueError("Ожидается JSON.")
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 16384:
                raise ValueError("Слишком большой или пустой запрос.")
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError("Ожидается JSON-объект.")
            return data

        def do_OPTIONS(self):
            if self.safe_host():
                self.reply(204 if self.path.startswith("/api/firefox/") else 405)

        def do_GET(self):
            if not self.safe_host():
                return
            path = urlsplit(self.path).path
            if path in STATIC:
                name, media = STATIC[path]
                self.reply(200, (ROOT / name).read_bytes(), media)
            elif path == "/health":
                self.reply(200, {"status": "ok", "service": "local-activity"})
            elif path == "/api/dashboard":
                if self.headers.get("Sec-Fetch-Site") == "cross-site":
                    self.reply(403, {"error": "Откройте локальный трекер"})
                    return
                if not self.panel_auth():
                    return
                days = parse_qs(urlsplit(self.path).query).get("days", ["7"])[0]
                days = int(days) if days in ("1", "7", "30") else 7
                last = getattr(store, "last_firefox", 0)
                self.reply(200, {**store.snapshot(days), "groups": store.get("groups", DEFAULT_GROUPS),
                                 "paused": store.get("paused", False), "key": store.get("extension_token"),
                                 "desktop": store.desktop_status, "firefox": time.monotonic() - last < 20,
                                 "sync": store.sync_status, "sync_origin": (store.get("sync") or {}).get("origin", "")})
            elif path == "/api/firefox/policy":
                if self.extension():
                    self.reply(200, {"groups": store.get("groups", DEFAULT_GROUPS)})
            else:
                self.reply(404, {"error": "Не найдено"})

        def do_POST(self):
            if not self.safe_host():
                return
            path = urlsplit(self.path).path
            if path.startswith("/api/firefox/"):
                if not self.extension():
                    return
            elif self.headers.get("Origin") not in origins:
                self.reply(403, {"error": "Откройте локальную панель трекера"})
                return
            elif not self.panel_auth():
                return
            try:
                data = self.read_json()
                if path == "/api/firefox/pulse":
                    host = data.get("host")
                    if host is not None and not clean_host(host):
                        raise ValueError("Некорректный домен.")
                    store.last_firefox = time.monotonic()
                    store.pulse("site", None if getattr(store, "desktop_idle", False) else clean_host(host))
                    self.reply(200, {"groups": store.get("groups", DEFAULT_GROUPS)})
                elif path == "/api/firefox/resolve":
                    manual = data.get("minutes")
                    if manual is not None:
                        if type(manual) is not int or not 1 <= manual <= MAX_SECONDS // 60:
                            raise ValueError("Допустимо от 1 до 240 минут.")
                        url, _ = canonical_video(data.get("url"))
                        duration = 60 * manual
                    else:
                        if not resolve_lock.acquire(blocking=False):
                            self.reply(409, {"error": "Уже определяем длительность, повторите через несколько секунд."})
                            return
                        try:
                            url, duration = resolve_duration(data.get("url"), storage)
                        finally:
                            resolve_lock.release()
                    self.reply(200, {"url": url, "seconds": duration})
                elif path == "/api/groups":
                    store.set("groups", valid_groups(data.get("groups")))
                    self.reply(200, {"ok": True})
                elif path == "/api/pause":
                    if type(data.get("paused")) is not bool:
                        raise ValueError("Некорректное значение паузы.")
                    store.pause(data["paused"])
                    self.reply(200, {"ok": True})
                elif path == "/api/sync":
                    origin, key = data.get("origin"), data.get("key")
                    with store.sync_lock:
                        if origin == "" and key == "":
                            store.set("sync", None)
                            store.sync_status = "Не настроена"
                        else:
                            sync_target(origin)
                            if not isinstance(key, str) or not re.fullmatch(r"act_[A-Za-z0-9_-]{43}", key):
                                raise ValueError("Нужен ключ из раздела «Активность ПК» в LMS.")
                            store.set("sync", {"origin": origin, "key": key})
                            store.sync_status = "Сохранено. Ожидается отправка"
                    self.reply(200, {"ok": True})
                elif path == "/api/sync-now":
                    sync_once(store)
                    self.reply(200, {"ok": True, "status": store.sync_status})
                else:
                    self.reply(404, {"error": "Не найдено"})
            except (ValueError, TypeError, UnicodeError, TimeoutError) as exc:
                self.reply(400, {"error": str(exc) if type(exc) is ValueError else "Некорректный запрос."})

    return Handler


def sync_loop(store, stop):
    while not stop.wait(30):
        sync_once(store)


def main():
    parser = argparse.ArgumentParser(description="Локальный трекер активности")
    parser.add_argument("--port", type=int, default=18085)
    parser.add_argument("--data", default="tracker-local")
    parser.add_argument("--desktop", action="store_true", help="Явно подключить сборщик KDE/Wayland")
    parser.add_argument("--fixture", action="store_true", help="Только для отдельной тестовой базы; синтетические данные")
    parser.add_argument("--print-panel-key", action="store_true", help="Показать ключ владельцу в локальном терминале")
    args = parser.parse_args()
    if not re.fullmatch(r"tracker-[a-zA-Z0-9_-]+", args.data):
        parser.error("--data должно иметь вид tracker-имя")
    if args.fixture and (args.data == "tracker-local" or args.desktop):
        parser.error("Для фикстуры нужен отдельный --data и выключенный --desktop")
    os.umask(0o077)
    directory = ROOT.parent / ".tmp" / args.data
    if directory.resolve() != directory:
        parser.error("Допустим только отдельный каталог внутри .tmp")
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    if directory.stat().st_uid != os.getuid() or directory.stat().st_mode & 0o077:
        parser.error("Каталог трекера должен принадлежать вам и иметь права 0700")
    key_file = directory / "panel-key"
    try:
        with key_file.open("x") as file:
            file.write(secrets.token_urlsafe(32) + "\n")
    except FileExistsError:
        pass
    if (key_file.is_symlink() or not key_file.is_file() or key_file.stat().st_nlink != 1
            or key_file.stat().st_uid != os.getuid() or key_file.stat().st_mode & 0o077):
        parser.error("Недопустимые права или ссылка для ключа панели")
    panel_key = key_file.read_text().strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", panel_key):
        parser.error("Некорректный ключ панели")
    if args.print_panel_key:
        print(panel_key)
        return
    database = directory / "tracker.sqlite3"
    for suffix in ("", "-wal", "-shm", "-journal"):
        db_file = Path(str(database) + suffix)
        if db_file.is_symlink() or (db_file.exists() and (not db_file.is_file() or db_file.stat().st_nlink != 1)):
            parser.error("Недопустимая ссылка в хранилище")
    store = Store(database)
    if args.fixture and not store.recent("0001-01-01"):
        with store.db:
            store.db.executemany("INSERT INTO stats VALUES (?,?,?,?)",
                                 [(dt.date.today().isoformat(), "app", "org.example.Editor", 3700000),
                                  (dt.date.today().isoformat(), "app", "firefox", 2150000),
                                  (dt.date.today().isoformat(), "site", "example.org", 1050000)])
    stop = threading.Event()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler_for(store, args.port, directory, panel_key))
    server.timeout = 0.4
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *unused: stop.set())
    workers = [threading.Thread(target=sync_loop, args=(store, stop), daemon=True)]
    if args.desktop:
        workers.append(threading.Thread(target=desktop.run, args=(store, stop), daemon=True))
    for thread in workers:
        thread.start()
    print(f"Трекер: http://127.0.0.1:{args.port}", flush=True)
    try:
        while not stop.is_set():
            server.handle_request()
    finally:
        server.server_close()
        for thread in workers:
            thread.join(timeout=8)


if __name__ == "__main__":
    main()
