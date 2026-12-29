"""Telegram QR auth tests with an isolated database and a mocked Bot API."""
import asyncio
import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api import telegram_login as telegram
from app.config import settings
from app.core.security import create_access_token, decode_token
from app.database import Base, get_db
from app.models import User


class TelegramLoginTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[2] / ".tmp"
        base.mkdir(exist_ok=True)
        directory = self.enterContext(tempfile.TemporaryDirectory(dir=base))
        engine = create_engine(f"sqlite:///{Path(directory) / 'telegram-test.db'}")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.sessions = sessionmaker(engine, autoflush=False)
        self.clock = 1000
        self.config = SimpleNamespace(
            TELEGRAM_LOGIN_ENABLED=True,
            TELEGRAM_BOT_USERNAME="FixtureLoginBot",
            TELEGRAM_BOT_TOKEN="12345:offline_fixture_only_token",
            SECRET_KEY="offline-telegram-code-fixture-long-enough",
        )
        self.enterContext(patch.object(telegram, "settings", self.config))
        self.enterContext(patch.object(settings, "SECRET_KEY", "offline-telegram-jwt-fixture-long-enough"))
        self.enterContext(patch.object(telegram, "SessionLocal", self.sessions))
        self.enterContext(patch.object(telegram, "_now", lambda: self.clock))
        self.update_id = 900
        with self.sessions() as db:
            db.add_all([User(username=name, hashed_password="unused") for name in ("owner", "other")])
            db.commit()

        app = FastAPI()
        app.include_router(telegram.router)

        def offline_db():
            with self.sessions() as db:
                yield db

        app.dependency_overrides[get_db] = offline_db
        self.client = self.enterContext(TestClient(app, base_url="http://testserver/auth/telegram/"))
        self.owner = self.headers("owner")
        self.other = self.headers("other")

    @staticmethod
    def headers(username):
        return {"Authorization": f"Bearer {create_access_token({'sub': username})}"}

    @staticmethod
    def proof(challenge):
        return {key: challenge[key] for key in ("challenge", "browser_secret")}

    def start(self, purpose, headers=None):
        response = self.client.post(f"{purpose}/start", headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        return response.json()

    def poll(self, purpose, challenge, headers=None):
        response = self.client.post(f"{purpose}/poll", json=self.proof(challenge), headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def update(self, text, telegram_id=2**40, chat_type="private"):
        self.update_id += 1
        return {
            "update_id": self.update_id,
            "message": {
                "chat": {"id": telegram_id, "type": chat_type},
                "from": {"id": telegram_id, "is_bot": False, "username": "an-untrusted-name"},
                "text": text,
            },
        }

    def confirm(self, challenge, telegram_id=2**40):
        telegram.handle_update(self.update(f"/start {challenge['challenge']}", telegram_id))
        telegram.handle_update(self.update(f"/confirm {challenge['code']}", telegram_id))

    def bind(self, telegram_id=2**40):
        challenge = self.start("link", self.owner)
        self.confirm(challenge, telegram_id)
        self.assertEqual(self.poll("link", challenge, self.owner), {"state": "linked"})

    def test_disabled_configuration_never_polls_and_leaves_password_auth_independent(self):
        self.config.TELEGRAM_LOGIN_ENABLED = False
        self.assertEqual(self.client.get("config").json(), {"enabled": False})
        self.assertEqual(self.client.post("login/start").status_code, 503)
        self.assertEqual(self.client.get("link", headers=self.owner).json(), {"linked": False, "enabled": False})
        with patch.object(telegram.httpx, "AsyncHTTPTransport", side_effect=AssertionError("network forbidden")):
            asyncio.run(telegram.serve())

    def test_browser_link_requires_same_authenticated_user_and_independent_secret(self):
        self.assertEqual(self.client.post("link/start").status_code, 401)
        self.assertEqual(self.client.delete("link").status_code, 401)
        challenge = self.start("link", self.owner)
        self.assertRegex(challenge["challenge"], r"^[a-zA-Z0-9_-]{43}$")
        self.assertEqual(challenge["deep_link"], f"https://t.me/FixtureLoginBot?start={challenge['challenge']}")
        self.assertNotIn(challenge["browser_secret"], challenge["deep_link"])
        self.assertEqual(self.poll("link", challenge, self.owner), {"state": "pending"})
        self.confirm(challenge)
        self.assertEqual(self.client.post("link/poll", json=self.proof(challenge)).status_code, 401)
        self.assertEqual(self.poll("link", challenge, self.other), {"state": "unavailable"})
        self.assertEqual(self.poll("login", challenge), {"state": "unavailable"})
        wrong = {**challenge, "browser_secret": "A" * 43}
        self.assertEqual(self.poll("link", wrong, self.owner), {"state": "unavailable"})
        self.assertEqual(self.client.get("link", headers=self.owner).json()["linked"], False)
        self.assertEqual(self.poll("link", challenge, self.owner), {"state": "linked"})
        self.assertEqual(self.poll("link", challenge, self.owner), {"state": "used"})
        self.assertEqual(self.client.get("link", headers=self.owner).json()["linked"], True)
        self.assertEqual(self.client.post("link/start", headers=self.owner).status_code, 409)

    def test_only_linked_sender_id_can_authenticate_with_private_chat_confirmation(self):
        self.bind()
        challenge = self.start("login")
        start = f"/start {challenge['challenge']}"
        code = f"/confirm {challenge['code']}"
        update = self.update(start, telegram_id=17)
        update["message"]["from"]["username"] = "owner"
        self.assertIn("не привязан", telegram.handle_update(update)[1])
        self.assertIsNone(telegram.handle_update(self.update(start, chat_type="group")))
        self.assertIsNone(telegram.handle_update(self.update(code)))
        self.assertEqual(self.poll("login", challenge), {"state": "pending"})
        telegram.handle_update(self.update(start))
        self.assertEqual(self.poll("login", challenge), {"state": "started"})
        self.assertIsNone(telegram.handle_update(self.update(code, telegram_id=17)))
        self.assertEqual(self.poll("login", challenge), {"state": "started"})
        telegram.handle_update(self.update(code))
        result = self.poll("login", challenge)
        self.assertEqual(result["state"], "authenticated")
        self.assertEqual(decode_token(result["access_token"])["sub"], "owner")
        self.assertEqual(self.poll("login", challenge), {"state": "used"})

    def test_concurrent_poll_exchanges_a_confirmation_only_once(self):
        self.bind()
        challenge = self.start("login")
        self.confirm(challenge)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.poll("login", challenge), range(2)))
        self.assertCountEqual([result["state"] for result in results], ["authenticated", "used"])

    def test_expiry_and_wrong_codes_are_terminal_and_update_replay_is_ignored(self):
        self.bind()
        challenge = self.start("login")
        telegram.handle_update(self.update(f"/start {challenge['challenge']}"))
        wrong_code = "000000" if challenge["code"] != "000000" else "000001"
        update = self.update(f"/confirm {wrong_code}")
        telegram.handle_update(update)
        for _ in range(8):
            self.assertIsNone(telegram.handle_update(update))
        self.assertEqual(self.poll("login", challenge), {"state": "started"})
        for _ in range(telegram.CONFIRM_ATTEMPTS - 1):
            telegram.handle_update(self.update(f"/confirm {wrong_code}"))
        telegram.handle_update(self.update(f"/confirm {challenge['code']}"))
        self.assertEqual(self.poll("login", challenge), {"state": "rejected"})

        confirmed = self.start("login")
        pending = self.start("login")
        self.confirm(confirmed)
        self.clock += telegram.TTL_SECONDS
        self.confirm(pending)
        self.assertEqual(self.poll("login", pending), {"state": "expired"})
        self.assertEqual(self.poll("login", confirmed), {"state": "expired"})

    def test_revocation_rejects_pending_link_and_invalidates_old_login_after_relink(self):
        pending = self.start("link", self.owner)
        self.confirm(pending)
        self.assertEqual(self.client.delete("link", headers=self.owner).status_code, 204)
        self.assertEqual(self.poll("link", pending, self.owner), {"state": "rejected"})
        self.bind()

        login = self.start("login")
        self.confirm(login)
        self.client.delete("link", headers=self.other)
        self.assertEqual(self.client.get("link", headers=self.owner).json()["linked"], True)
        self.config.TELEGRAM_LOGIN_ENABLED = False
        self.assertEqual(self.client.delete("link", headers=self.owner).status_code, 204)
        self.config.TELEGRAM_LOGIN_ENABLED = True
        self.bind()
        self.assertEqual(self.poll("login", login), {"state": "rejected"})

    def test_competing_link_cannot_move_an_existing_binding(self):
        other = self.start("link", self.other)
        self.confirm(other)
        self.bind()
        self.assertEqual(self.poll("link", other, self.other), {"state": "rejected"})
        self.assertEqual(self.client.get("link", headers=self.other).json()["linked"], False)
        self.assertEqual(self.client.get("link", headers=self.owner).json()["linked"], True)

    def test_start_limits_and_cleanup_are_persistent(self):
        with patch.object(telegram, "STARTS_PER_USER", 1):
            challenge = self.start("link", self.owner)
            self.assertEqual(self.client.post("link/start", headers=self.owner).status_code, 429)
        with patch.object(telegram, "STARTS_PER_IP", 1):
            self.assertEqual(self.client.post("login/start", headers={"X-Forwarded-For": "192.0.2.11"}).status_code, 429)
        with patch.object(telegram, "STARTS_TOTAL", 1):
            self.assertEqual(self.client.post("login/start").status_code, 429)
        self.clock += telegram.TTL_SECONDS + telegram.RETAIN_SECONDS
        self.start("login")
        self.assertEqual(self.poll("link", challenge, self.owner), {"state": "unavailable"})

    def test_worker_polls_and_sends_confirmation_through_mock_transport(self):
        challenge = self.start("link", self.owner)
        start = self.update(f"/start {challenge['challenge']}")
        confirm = self.update(f"/confirm {challenge['code']}")
        calls = []

        async def bot_api(request):
            method = request.url.path.rsplit("/", 1)[-1]
            body = json.loads(request.content)
            calls.append((method, body))
            if method == "getMe":
                result = {"username": "fixtureloginbot"}
            elif method == "sendMessage":
                result = {}
            elif "offset" not in body:
                result = [start, confirm]
            else:
                raise asyncio.CancelledError()
            return httpx.Response(200, json={"ok": True, "result": result})

        with patch.object(telegram.httpx, "AsyncHTTPTransport", return_value=httpx.MockTransport(bot_api)):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(telegram.serve())
        self.assertEqual([method for method, _ in calls], ["getMe", "getUpdates", "sendMessage", "sendMessage", "getUpdates"])
        self.assertEqual(calls[1][1]["allowed_updates"], ["message"])
        self.assertGreater(calls[1][1]["timeout"], 0)
        self.assertEqual(calls[-1][1]["offset"], confirm["update_id"] + 1)
        self.assertEqual(self.poll("link", challenge, self.owner), {"state": "linked"})
