"""Offline Telegram study chat tests with isolated storage and mocked services."""

import asyncio
import json
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api import study_chat as study
from app.api.telegram_login import TelegramLink
from app.config import settings
from app.core.security import create_access_token
from app.database import Base, get_db
from app.models import User


class StudyChatTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[2] / ".tmp"
        base.mkdir(exist_ok=True)
        directory = self.enterContext(tempfile.TemporaryDirectory(dir=base))
        engine = create_engine(f"sqlite:///{Path(directory) / 'study.db'}")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.sessions = sessionmaker(engine, autoflush=False)

        self.config = SimpleNamespace(STUDY_CHAT_BOT_ENABLED=False, STUDY_CHAT_OLLAMA_ENABLED=False)
        self.enterContext(patch.object(study, "settings", self.config))
        self.enterContext(patch.object(study, "SessionLocal", self.sessions))
        self.enterContext(patch.object(settings, "SECRET_KEY", "study-chat-offline-test-fixture-long-enough"))
        self.enterContext(patch.object(study.telegram_login, "_bot_config", return_value=("12345:fixture", "FixtureBot")))
        with self.sessions() as db:
            owner = User(username="owner", hashed_password="unused")
            other = User(username="other", hashed_password="unused")
            db.add_all([owner, other])
            db.flush()
            self.owner_id = owner.id
            db.add(TelegramLink(user_id=self.owner_id, telegram_id=777, binding_id="offline-fixture-a"))
            db.commit()

        app = FastAPI()
        app.include_router(study.router)

        def offline_db():
            with self.sessions() as db:
                yield db

        app.dependency_overrides[get_db] = offline_db
        self.client = self.enterContext(TestClient(app))
        self.owner = self.headers("owner")
        self.other = self.headers("other")

    @staticmethod
    def headers(username):
        return {"Authorization": f"Bearer {create_access_token({'sub': username})}"}

    @staticmethod
    def export():
        return {
            "name": "Группа <учебная>",
            "type": "private_supergroup",
            "id": 123,
            "messages": [
                {"type": "service", "id": 1, "text": "private service record"},
                {"type": "message", "id": 2, "date_unixtime": "1700000000", "from": "Аня",
                 "text": ["Сдать до ", {"type": "bold", "text": "пятницы"}, ".", {"type": "link", "href": "ignored"}]},
                {"type": "message", "id": 3, "text": "", "photo": "photos/unsafe-path.png"},
                {"type": "message", "id": 4, "text_entities": [{"type": "plain", "text": "<img onerror=foo>"}]},
            ],
        }

    def upload(self, headers, export=None, confirm=True):
        export = self.export() if export is None else export
        headers = dict(headers)
        if confirm:
            headers["X-Study-Chat-Consent"] = "yes"
        return self.client.post("/study-chat/import", headers=headers, json=export)

    def chats(self, headers):
        return self.client.get("/study-chat/", headers=headers).json()["chats"]

    def messages(self, chat, headers, source="import"):
        return self.client.get(f"/study-chat/{chat}/messages", params={"source": source}, headers=headers)

    def test_import_with_explicit_consent_is_bounded_private_and_idempotent(self):
        self.assertEqual(self.upload({}).status_code, 401)
        self.assertEqual(self.upload(self.owner, confirm=False).status_code, 400)
        response = self.upload(self.owner)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        identity = response.json()["id"]
        self.assertEqual(response.json()["added"], 2)
        self.assertEqual(self.chats(self.owner)[0]["chat_id"], "-1000000000123")
        self.assertEqual(self.chats(self.other), [])
        self.assertEqual(self.messages(identity, self.other).status_code, 404)
        self.assertEqual(self.client.post(f"/study-chat/{identity}/summary", headers=self.other).status_code, 404)
        self.assertEqual(self.client.delete(f"/study-chat/{identity}", headers=self.other).status_code, 404)
        repeated = self.upload(self.owner).json()
        self.assertEqual(repeated, {"id": identity, "added": 0, "retained": 2})
        rows = self.messages(identity, self.owner).json()["messages"]
        self.assertEqual([row["text"] for row in rows], ["<img onerror=foo>", "Сдать до пятницы."])
        self.assertEqual(rows[1]["sent_at"], "2023-11-14T22:13:20+00:00")
        other_chat = self.upload(self.other).json()["id"]
        self.assertNotEqual(identity, other_chat)
        self.assertEqual(self.client.delete(f"/study-chat/{identity}", headers=self.owner).status_code, 200)
        self.assertEqual(self.messages(identity, self.owner).status_code, 404)
        self.assertEqual(len(self.messages(other_chat, self.other).json()["messages"]), 2)

    def test_invalid_inputs_are_not_saved(self):
        for export in (
            {"chats": {"list": [self.export()]}},
            {**self.export(), "type": "personal_chat"},
            {**self.export(), "id": "https://example.test/"},
            {**self.export(), "id": True},
            {**self.export(), "messages": [{"type": "message", "id": True, "text": "bad"}]},
        ):
            with self.subTest(export=export):
                self.assertEqual(self.upload(self.owner, export).status_code, 400)

        with patch.object(study, "MAX_EXPORT_BYTES", 16):
            self.assertEqual(self.upload(self.owner).status_code, 413)
        with patch.object(study, "MAX_EXPORT_MESSAGES", 1):
            self.assertEqual(self.upload(self.owner).status_code, 413)
        headers = {**self.owner, "X-Study-Chat-Consent": "yes", "Content-Type": "application/json"}
        for raw in (b"\xff", b"{", b"[" * 2000):
            self.assertEqual(self.client.post("/study-chat/import", headers=headers, content=raw).status_code, 400)
        self.assertEqual(self.chats(self.owner), [])

    def test_retention_uses_numeric_message_order_and_skips_older_imports(self):
        export = self.export()
        export["messages"] = [{"type": "message", "id": n, "text": f"message {n}"} for n in (19, 100, 9)]
        with patch.object(study, "MAX_STORED", 2):
            identity = self.upload(self.owner, export).json()["id"]
            export["messages"] = [{"type": "message", "id": 21, "text": "new"}]
            self.assertEqual(self.upload(self.owner, export).json(), {"id": identity, "added": 1, "retained": 2})
        rows = self.messages(identity, self.owner).json()["messages"]
        self.assertEqual([row["id"] for row in rows], ["100", "21"])

    def test_manual_local_summary_uses_fixed_model_loopback_and_plain_text(self):
        identity = self.upload(self.owner).json()["id"]
        url = f"/study-chat/{identity}/summary"
        seen = []

        def ollama(request):
            seen.append(request)
            return httpx.Response(200, content=b'{"message":{"content":"<b>Summary</b>"}}')

        real_client = httpx.Client
        client_options = []

        def offline_client(**kwargs):
            client_options.append(kwargs)
            return real_client(transport=httpx.MockTransport(ollama), **kwargs)

        with patch.object(study.httpx, "Client", side_effect=offline_client):
            self.assertEqual(self.client.post(url, headers=self.owner).status_code, 503)
            self.config.STUDY_CHAT_OLLAMA_ENABLED = True
            self.assertEqual(self.client.post(url, headers=self.other).status_code, 404)
            self.assertEqual(self.client.post(url + "?source=bot", headers=self.owner).status_code, 400)
            self.messages(identity, self.owner)
            self.assertEqual(seen, [])
            response = self.client.post(url, headers=self.owner, json={"model": "cloud", "url": "https://example.test"})
        self.assertEqual(response.json(), {"summary": "<b>Summary</b>", "message_count": 2})
        self.assertEqual(len(seen), 1)
        self.assertEqual(str(seen[0].url), "http://127.0.0.1:11434/api/chat")
        self.assertNotIn("authorization", seen[0].headers)
        self.assertFalse(client_options[0]["trust_env"])
        self.assertFalse(client_options[0]["follow_redirects"])
        payload = json.loads(seen[0].content)
        self.assertEqual(payload["model"], "qwen2.5:3b")
        self.assertNotIn("tools", payload)
        self.assertEqual([row["id"] for row in json.loads(payload["messages"][1]["content"])], [2, 4])

    def open_stream(self, headers, **fields):
        return self.client.post("/study-chat/stream", headers=headers,
                                json={"chat_id": "-1000000000123", "consent": True, **fields})

    async def bot_member(self, method, payload):
        self.assertEqual(method, "getChatMember")
        self.assertEqual(payload["chat_id"], -1000000000123)
        return {"status": "administrator", "user": {"id": payload["user_id"]}}

    def feed(self, text, bot_call, *, sender=777, chat_id=-1000000000123, message_id=10, **fields):
        update = {"message": {
            "chat": {"id": chat_id, "type": "supergroup", "title": "Offline Group"},
            "date": int(time.time()), "message_id": message_id, "text": text,
            "from": {"id": sender, "is_bot": False, "first_name": "Member"},
            **fields,
        }}
        asyncio.run(study.ingest_bot_update(update, bot_call))

    def test_stream_requires_linked_admin_matching_group_and_consent(self):
        self.assertEqual(self.open_stream(self.owner).status_code, 503)
        self.config.STUDY_CHAT_BOT_ENABLED = True
        self.assertEqual(self.open_stream(self.other).status_code, 409)
        self.assertEqual(self.open_stream(self.owner, consent=False).status_code, 422)
        self.assertEqual(self.open_stream(self.owner, chat_id="https://example.test").status_code, 422)
        response = self.open_stream(self.owner)
        self.assertEqual(response.status_code, 200, response.text)
        identity, proof = response.json()["id"], response.json()["command"]
        verified = AsyncMock(side_effect=self.bot_member)
        self.feed("before proof", verified)
        self.feed(proof, verified, sender=888)
        self.feed(proof, verified, chat_id=-555)
        self.feed(proof, verified, sender_chat={"id": -1000000000123})
        verified.assert_not_called()
        non_admin = AsyncMock(return_value={"status": "member", "user": {"id": 777}})
        self.feed(proof, non_admin)
        self.assertEqual(self.chats(self.owner)[0]["stream_state"], "pending")
        self.feed(proof, verified)
        self.assertEqual(verified.await_count, 2)
        self.assertEqual(self.chats(self.owner)[0]["stream_state"], "active")
        self.feed("older", verified, message_id=9)
        self.feed("first message", verified, sender=888, message_id=11)
        self.feed(proof, verified, message_id=12)
        self.assertEqual([row["text"] for row in self.messages(identity, self.owner, "bot").json()["messages"]],
                         ["first message"])
        self.assertEqual(self.messages(identity, self.owner).json(), {"messages": []})
        self.assertEqual(self.messages(identity, self.other, "bot").status_code, 404)
        self.assertEqual(self.client.delete(f"/study-chat/{identity}/stream", headers=self.other).status_code, 404)
        self.feed("after removal", non_admin, message_id=13)
        self.assertEqual(self.chats(self.owner)[0]["stream_state"], "off")
        self.feed("still off", verified, message_id=14)
        self.assertEqual(len(self.messages(identity, self.owner, "bot").json()["messages"]), 1)

    def test_stream_rechecks_bot_rights_and_does_not_disconnect_on_5xx(self):
        self.config.STUDY_CHAT_BOT_ENABLED = True
        opened = self.open_stream(self.owner).json()
        identity = opened["id"]
        self.feed(opened["command"], self.bot_member)
        transient = AsyncMock(side_effect=study.telegram_login.BotAPIError(status=502))
        with self.assertRaises(study.telegram_login.BotAPIError):
            self.feed("retry later", transient, message_id=11)
        self.assertEqual(self.chats(self.owner)[0]["stream_state"], "active")
        self.assertEqual(self.messages(identity, self.owner, "bot").json()["messages"], [])

        async def demoted(method, payload):
            user_id = payload["user_id"]
            return {"status": "member" if user_id == 12345 else "administrator", "user": {"id": user_id}}

        self.feed("must not be stored", demoted, message_id=12)
        self.assertEqual(self.chats(self.owner)[0]["stream_state"], "off")
        self.assertEqual(self.messages(identity, self.owner, "bot").json()["messages"], [])

    def test_expired_replaced_and_unlinked_proofs_cannot_authorize_ingestion(self):
        self.config.STUDY_CHAT_BOT_ENABLED = True
        first = self.open_stream(self.owner).json()
        replacement = self.open_stream(self.owner).json()
        verified = AsyncMock(side_effect=self.bot_member)
        self.feed(first["command"], verified)
        with patch.object(study, "STREAM_TTL", -1):
            expired = self.open_stream(self.owner).json()
        self.feed(expired["command"], verified)
        self.feed(replacement["command"], verified)
        verified.assert_not_called()

        live = self.open_stream(self.owner).json()
        self.feed(live["command"], verified)
        with self.sessions() as db:
            db.get(TelegramLink, self.owner_id).binding_id = "offline-fixture-rebound"
            db.commit()
        self.feed("ignored after relink", verified, message_id=13)
        self.assertEqual(verified.await_count, 2)
        self.assertEqual(self.chats(self.owner)[0]["stream_state"], "off")
        self.assertEqual(self.messages(live["id"], self.owner, "bot").json(), {"messages": []})


if __name__ == "__main__":
    unittest.main()
