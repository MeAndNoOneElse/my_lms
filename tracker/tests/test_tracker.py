import datetime as dt
import json
from pathlib import Path
from subprocess import CompletedProcess
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from tracker.__main__ import sync_target
from tracker.store import Store, valid_groups
from tracker.videos import canonical_video, resolve_duration


class TrackerTests(TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[2] / ".tmp"
        root.mkdir(exist_ok=True)
        self.path = Path(self.enterContext(TemporaryDirectory(dir=root)))
        self.store = Store(self.path / "data.db")
        self.addCleanup(self.store.close)

    def test_foreground_switch_pause_and_gap(self):
        t = dt.datetime.now().replace(hour=12, minute=5).timestamp()
        for name, delta in [("editor", 0), ("firefox", 5), ("firefox", 10), ("firefox", 80), (None, 85), (None, 90)]:
            self.store.pulse("app", name, now=t + delta, monotonic=delta)
        self.store.pause(True)
        self.store.pulse("app", "editor", now=t + 95, monotonic=95)
        self.store.pulse("app", "editor", now=t + 100, monotonic=100)
        data = {item["name"]: item["seconds"] for item in self.store.recent("0001-01-01")}
        self.assertEqual(data, {"editor": 5, "firefox": 10})

    def test_midnight_and_separate_browser_time(self):
        midnight = dt.datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
        for kind, key in [("site", "example.org"), ("app", "firefox")]:
            self.store.pulse(kind, key, now=midnight.timestamp() - 4, monotonic=1)
            self.store.pulse(kind, None, now=midnight.timestamp() + 6, monotonic=11)
        rows = self.store.recent("0001-01-01")
        self.assertEqual(len(rows), 4)
        for kind in ("site", "app"):
            self.assertEqual(sorted(r["seconds"] for r in rows if r["kind"] == kind), [4, 6])

    def test_only_domains_and_local_sync(self):
        self.assertEqual(valid_groups({" Сайт ": ["EXAMPLE.org", "example.org."]}), {"Сайт": ["example.org"]})
        for host in ("https://example.org", "example.org/page", "example.org@localhost", "127.0.0.1", "*"):
            with self.assertRaises(ValueError):
                valid_groups({"Сайт": [host]})
        self.assertEqual(sync_target("http://127.0.0.1:13000"), "http://127.0.0.1:13000/api/activity/ingest")
        for origin in ("https://example.org", "http://127.0.0.1:13000@external.test", "http://localhost:13000", "http://127.0.0.1:0"):
            with self.assertRaises(ValueError):
                sync_target(origin)

    def test_canonical_video_drops_tracking_and_does_not_use_shell(self):
        fake_id = "AbcdefGH123"
        url = "https://youtu.be/" + fake_id + "?utm_source=test"
        expected = "https://www.youtube.com/watch?v=" + fake_id
        self.assertEqual(canonical_video(url), (expected, "youtube"))
        self.assertEqual(canonical_video("https://vk.com/video-24_15"), ("https://vkvideo.ru/video-24_15", "vk"))
        self.assertEqual(canonical_video("https://www.tiktok.com/@synthetic/video/1234567890")[1], "TikTok")
        for invalid in ("https://youtube.com.evil.test/watch?v=" + fake_id, "https://www.youtube.com/playlist?list=x",
                        "https://not-a-user@youtube.com/watch?v=" + fake_id, "https://127.0.0.1/private"):
            with self.assertRaises(ValueError):
                canonical_video(invalid)
        with patch("tracker.videos.subprocess.run", return_value=CompletedProcess([], 0, json.dumps(41.1).encode())) as run:
            self.assertEqual(resolve_duration(url, self.path, extractor="/usr/bin/true"), (expected, 42))
            args, kwargs = run.call_args
            self.assertEqual(args[0][-2:], ["--", expected])
            self.assertIn("--no-cookies", args[0])
            self.assertFalse(kwargs.get("shell", False))
            self.assertEqual(kwargs["env"]["HOME"], str(self.path))
