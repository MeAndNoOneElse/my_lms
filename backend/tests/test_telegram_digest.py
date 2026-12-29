"""Offline settings, privacy and delivery regressions for the QR bot digest."""
import asyncio
import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api import telegram_login as telegram
from app.api.itmo import ItmoImport
from app.config import settings
from app.core.security import create_access_token
from app.database import Base, get_db
from app.models import Group, Review, Submission, SubmissionStatus, Task, TaskVisibility, User


class TelegramDigestTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[2] / ".tmp"
        base.mkdir(exist_ok=True)
        directory = self.enterContext(tempfile.TemporaryDirectory(dir=base))
        engine = create_engine(f"sqlite:///{Path(directory) / 'digest.db'}")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.sessions = sessionmaker(engine, autoflush=False)
        self.config = SimpleNamespace(
            TELEGRAM_LOGIN_ENABLED=True,
            TELEGRAM_BOT_USERNAME="FixtureDigestBot",
            TELEGRAM_BOT_TOKEN="12345:offline_digest_fixture_token",
            SECRET_KEY="offline-digest-code-fixture-long-enough",
        )
        self.enterContext(patch.object(telegram, "settings", self.config))
        self.enterContext(patch.object(telegram, "SessionLocal", self.sessions))
        self.enterContext(patch.object(settings, "SECRET_KEY", self.config.SECRET_KEY))
        self.now = datetime(2026, 12, 29, 5, 0, tzinfo=UTC)
        self.enterContext(patch.object(telegram, "datetime", SimpleNamespace(now=lambda _: self.now)))
        with self.sessions.begin() as db:
            db.add_all([User(id=i, username=name, hashed_password="unused") for i, name in enumerate(
                ("owner", "other", "reviewer"), start=1,
            )])
            db.add(telegram.TelegramLink(user_id=1, telegram_id=101, binding_id="A" * 43))
            db.add(telegram.TelegramLink(user_id=2, telegram_id=102, binding_id="B" * 43))
        app = FastAPI()
        app.include_router(telegram.router)

        def offline_db():
            with self.sessions() as db:
                yield db

        app.dependency_overrides[get_db] = offline_db
        self.client = self.enterContext(TestClient(app))
        self.headers = {"Authorization": f"Bearer {create_access_token({'sub': 'owner'})}"}

    def settings(self, **values):
        return self.client.put("/auth/telegram/digest", headers=self.headers, json={"enabled": True, **values})

    def get(self, headers=None):
        return self.client.get("/auth/telegram/digest", headers=self.headers if headers is None else headers)

    def add_lesson(self):
        with self.sessions.begin() as db:
            db.add(ItmoImport(user_id=1, kind="schedule", imported_at=100, items=[
                {"subject": "Своя пара", "starts_at": "2026-12-29T10:30+03:00"},
                {"subject": "Пара завтра", "starts_at": "2026-12-30T10:30+03:00"},
            ]))

    def test_settings_require_auth_and_link_and_have_no_implicit_opt_in(self):
        self.assertEqual(self.get(headers={}).status_code, 401)
        initial = self.get()
        self.assertEqual(initial.headers["Cache-Control"], "no-store")
        self.assertEqual(initial.json(), {
            "enabled": False, "available": True, "linked": True, "timezone": "Europe/Moscow",
            "send_at": "08:00", "quiet_start": None, "quiet_end": None,
        })
        self.add_lesson()
        bot = AsyncMock()
        asyncio.run(telegram._send_due_digests(bot))
        bot.assert_not_awaited()
        for fields in (
            {"timezone": "Not/AZone"}, {"send_at": "25:00"}, {"quiet_start": "22:00"},
            {"quiet_start": "22:00", "quiet_end": "22:00"}, {"chat_id": 102},
        ):
            with self.subTest(fields=fields):
                self.assertEqual(self.settings(**fields).status_code, 422)
        self.assertEqual(self.settings().status_code, 200)
        self.assertEqual(self.client.delete("/auth/telegram/link", headers=self.headers).status_code, 204)
        self.assertEqual(self.settings().status_code, 409)
        with self.sessions.begin() as db:
            db.add(telegram.TelegramLink(user_id=1, telegram_id=103, binding_id="C" * 43))
        self.assertFalse(self.get().json()["enabled"])
        asyncio.run(telegram._send_due_digests(bot))
        bot.assert_not_awaited()

    def test_quiet_hours_are_local_and_daily_claim_survives_retry_and_relink(self):
        self.add_lesson()
        self.assertEqual(self.settings(send_at="23:00", quiet_start="22:00", quiet_end="07:00").status_code, 200)
        self.now = self.now.replace(hour=3, minute=59)  # 06:59 Moscow
        bot = AsyncMock(side_effect=TimeoutError)
        asyncio.run(telegram._send_due_digests(bot))
        bot.assert_not_awaited()
        self.now += timedelta(minutes=1)
        with self.assertLogs(telegram.logger, level="WARNING"):
            asyncio.run(telegram._send_due_digests(bot))
        self.assertEqual(bot.await_count, 1)
        self.assertEqual(self.client.delete("/auth/telegram/link", headers=self.headers).status_code, 204)
        with self.sessions.begin() as db:
            db.add(telegram.TelegramLink(user_id=1, telegram_id=103, binding_id="C" * 43))
        self.assertEqual(self.settings(send_at="06:00").status_code, 200)
        asyncio.run(telegram._send_due_digests(bot))
        self.assertEqual(bot.await_count, 1)
        self.now += timedelta(days=1)
        bot.reset_mock(side_effect=True)
        asyncio.run(telegram._send_due_digests(bot))
        self.assertEqual(bot.await_count, 1)
        self.assertEqual(bot.await_args.args[1]["chat_id"], 103)
        self.assertIn("Пара завтра", bot.await_args.args[1]["text"])

    def test_concurrent_scheduler_ticks_can_claim_only_once(self):
        self.add_lesson()
        self.assertEqual(self.settings().status_code, 200)
        candidate, = telegram._due_digests()
        with ThreadPoolExecutor(max_workers=2) as pool:
            claims = list(pool.map(lambda _: telegram._claim_digest(*candidate), range(2)))
        self.assertEqual(sum(claim is not None for claim in claims), 1)

    def test_verified_existing_poller_sends_only_personal_permitted_data(self):
        self.add_lesson()
        with self.sessions.begin() as db:
            db.add(ItmoImport(user_id=2, kind="schedule", imported_at=100, items=[
                {"subject": "Чужая пара", "starts_at": "2026-12-29T10:30+03:00"},
            ]))
            db.add(ItmoImport(user_id=1, kind="grades", imported_at=100, items=[{"subject": "Моя оценка"}]))
            db.add(Group(id=1, name="Закрытая группа", owner_id=2))
            for task_id, author, title, group, visibility in [
                (1, 1, "Своя задача", None, TaskVisibility.PERSONAL),
                (2, 2, "Видимая чужая", None, TaskVisibility.PUBLIC),
                (3, 2, "Недоступная задача", 1, TaskVisibility.PERSONAL),
                (4, 2, "Сданная задача", None, TaskVisibility.PUBLIC),
            ]:
                db.add(Task(
                    id=task_id, author_id=author, title=title, group_id=group, visibility=visibility,
                    task_type="live_check", description="Приватное описание", criteria="Приватные критерии",
                    deadline=datetime(2026, 12, 29, 15),
                ))
            db.add_all([
                Submission(id=1, task_id=3, user_id=1, report_text="Закрытый отчёт", status=SubmissionStatus.ERROR),
                Submission(id=2, task_id=4, user_id=1, report_text="Собственный отчёт", status=SubmissionStatus.DONE),
                Submission(id=3, task_id=2, user_id=2, report_text="Чужой отчёт", status=SubmissionStatus.DONE),
            ])
            review_date = self.now.replace(tzinfo=None) - timedelta(hours=1)
            db.add_all([
                Review(submission_id=sub_id, reviewer_id=reviewer, score=42, text="Секретный текст", created_at=review_date)
                for sub_id, reviewer in [(1, 3), (2, 3), (3, 3), (3, 1)]
            ])
        self.assertEqual(self.settings().status_code, 200)
        calls = []

        async def bot_api(request):
            method = request.url.path.rsplit("/", 1)[-1]
            calls.append((method, json.loads(request.content)))
            if method == "getMe":
                result = {"username": "FixtureDigestBot"}
            elif method == "sendMessage":
                result = {}
            elif len(calls) == 2:
                result = []
            else:
                raise asyncio.CancelledError()
            return httpx.Response(200, json={"ok": True, "result": result})

        with patch.object(telegram.httpx, "AsyncHTTPTransport", return_value=httpx.MockTransport(bot_api)):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(telegram.serve())
        self.assertEqual([method for method, _ in calls], ["getMe", "getUpdates", "sendMessage", "getUpdates"])
        delivery = calls[2][1]
        self.assertEqual(delivery["chat_id"], 101)
        self.assertTrue(delivery["protect_content"])
        self.assertTrue(delivery["link_preview_options"]["is_disabled"])
        for content in ("18:00 — Своя задача", "10:30 — Своя пара", "Отзывы на ваши сдачи: 1",
                        "Оставленные вами отзывы: 1"):
            self.assertIn(content, delivery["text"])
        for private in ("Чужая пара", "Пара завтра", "Моя оценка", "Видимая чужая", "Недоступная задача", "Сданная задача",
                        "Приватное", "отчёт", "Секретный текст", "42"):
            self.assertNotIn(private, delivery["text"])
        bot = AsyncMock()
        asyncio.run(telegram._send_due_digests(bot))
        bot.assert_not_awaited()
