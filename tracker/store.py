import datetime as dt
import json
import re
import secrets
import sqlite3
import threading
import time
from collections import defaultdict

DEFAULT_GROUPS = {
    "Видео": ["youtube.com", "youtube-nocookie.com", "youtu.be", "vkvideo.ru", "tiktok.com"],
    "Соцсети": ["vk.com", "vkontakte.ru", "instagram.com", "facebook.com", "ok.ru", "reddit.com", "twitch.tv", "x.com", "twitter.com"],
}
HOST = re.compile(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?")


def clean_host(value):
    if not isinstance(value, str):
        return None
    try:
        value = value.strip().rstrip(".").encode("idna").decode("ascii").lower()
    except UnicodeError:
        return None
    return value if HOST.fullmatch(value) else None


def valid_groups(value):
    if not isinstance(value, dict) or len(value) > 20:
        raise ValueError("Нужно до 20 именованных групп.")
    groups = {}
    for name, domains in value.items():
        if not isinstance(name, str) or not (1 <= len(name.strip()) <= 60):
            raise ValueError("Название группы: от 1 до 60 символов.")
        if not isinstance(domains, list) or not (1 <= len(domains) <= 30):
            raise ValueError("У каждой группы должно быть 1–30 доменов.")
        normalized = [clean_host(host) for host in domains]
        if None in normalized:
            raise ValueError("Укажите домены без URL, пробелов и путей.")
        if name.strip() in groups:
            raise ValueError("Названия групп не должны повторяться.")
        groups[name.strip()] = sorted(set(normalized))
    return groups


class Store:
    def __init__(self, path):
        self.lock = threading.RLock()
        self.sync_lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS stats (
                day TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, ms INTEGER NOT NULL,
                PRIMARY KEY (day, kind, name)
            );
            CREATE TABLE IF NOT EXISTS options (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        """)
        self.previous = {}
        self.desktop_status = "Выключен"
        self.sync_status = "Не настроена"
        self.get("extension_token", lambda: secrets.token_urlsafe(32))

    def get(self, key, default=None):
        with self.lock:
            row = self.db.execute("SELECT value FROM options WHERE key=?", (key,)).fetchone()
            if row:
                return json.loads(row[0])
            if callable(default):
                default = default()
                self.set(key, default)
            return default

    def set(self, key, value):
        with self.lock, self.db:
            self.db.execute("INSERT OR REPLACE INTO options VALUES (?,?)", (key, json.dumps(value)))

    def _write_interval(self, kind, name, end, seconds):
        start = end - seconds
        while start < end:
            local = dt.datetime.fromtimestamp(start)
            next_day = dt.datetime.combine(local.date() + dt.timedelta(days=1), dt.time()).timestamp()
            cutoff = min(end, next_day)
            amount = round((cutoff - start) * 1000)
            if amount > 0:
                self.db.execute("""INSERT INTO stats VALUES (?,?,?,?)
                    ON CONFLICT(day,kind,name) DO UPDATE SET ms=ms+excluded.ms""",
                                (local.date().isoformat(), kind, name, amount))
            start = cutoff

    def pulse(self, kind, observed, *, now=None, monotonic=None):
        """Count only consecutive observations, not browser/PC shutdown or unobserved gaps."""
        assert kind in ("app", "site")
        now = time.time() if now is None else now
        monotonic = time.monotonic() if monotonic is None else monotonic
        with self.lock, self.db:
            previous = self.previous.get(kind)
            self.previous[kind] = (observed, now, monotonic)
            if previous:
                name, wall, tick = previous
                elapsed = monotonic - tick
                if name and 0 < elapsed <= 18 and abs(now - wall - elapsed) <= 2 and not self.get("paused", False):
                    self._write_interval(kind, name, now, elapsed)

    def pause(self, paused):
        with self.lock:
            self.previous.clear()
            self.set("paused", paused)

    def snapshot(self, days=7):
        first = (dt.date.today() - dt.timedelta(days=days - 1)).isoformat()
        rows = self.recent(first)
        totals = defaultdict(int)
        by_day = defaultdict(lambda: {"app": 0, "site": 0})
        for row in rows:
            totals[(row["kind"], row["name"])] += row["seconds"]
            by_day[row["day"]][row["kind"]] += row["seconds"]
        return {
            "rows": rows,
            "apps": [{"name": name, "seconds": sec} for (k, name), sec in sorted(totals.items(), key=lambda x: -x[1]) if k == "app"],
            "sites": [{"name": name, "seconds": sec} for (k, name), sec in sorted(totals.items(), key=lambda x: -x[1]) if k == "site"],
            "daily": [{"day": day, **values} for day, values in sorted(by_day.items())],
        }

    def recent(self, first):
        with self.lock:
            return [{"day": day, "kind": kind, "name": name, "seconds": ms // 1000}
                    for day, kind, name, ms in self.db.execute(
                        "SELECT day,kind,name,ms FROM stats WHERE day>=? AND ms>=1000 ORDER BY day DESC,ms DESC",
                        (first,)).fetchall()]

    def clear(self):
        with self.lock, self.db:
            self.previous.clear()
            self.db.execute("DELETE FROM stats")

    def close(self):
        with self.lock:
            self.db.close()
