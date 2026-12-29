import json
from datetime import datetime
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api import knowledge, subjects
from app.auth_deps import get_current_user
from app.database import Base, get_db
from app.models import Group, GroupMember, Subject, User


class KnowledgeTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[2] / ".tmp"
        base.mkdir(exist_ok=True)
        temp = self.enterContext(tempfile.TemporaryDirectory(dir=base))
        engine = create_engine(f"sqlite:///{Path(temp) / 'knowledge.db'}")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.sessions = sessionmaker(engine, autoflush=False)
        with self.sessions() as db:
            for id in range(1, 4):
                db.add(User(id=id, username=f"fixture{id}", hashed_password="unused"))
            db.add(Subject(id=1, name="Физика", created_by_id=1))
            db.add(Group(id=1, name="Учебная группа", owner_id=1))
            db.flush()
            db.add_all([GroupMember(group_id=1, user_id=1), GroupMember(group_id=1, user_id=2)])
            db.commit()

        app = FastAPI()
        app.include_router(knowledge.router)
        app.include_router(subjects.router)

        def fixture_db():
            with self.sessions() as db:
                yield db

        def fixture_user(x_fixture: int = Header(0)):
            if x_fixture not in (1, 2, 3):
                raise HTTPException(401)
            return User(id=x_fixture)

        app.dependency_overrides[get_db] = fixture_db
        app.dependency_overrides[get_current_user] = fixture_user
        self.api = self.enterContext(TestClient(app))

    def request(self, method, path="", uid=1, data=None, file=None):
        opts = {"headers": {"X-Fixture": str(uid)}}
        if data is not None:
            opts["data"] = {"material": json.dumps(data)}
        if file:
            opts["files"] = {"attachment": file}
        return self.api.request(method, "/knowledge/" + path, **opts)

    def material(self, **updates):
        return {"title": "Лекция ТермоДинамика", "kind": "lecture", "subject_id": 1, "body": "синтетика", **updates}

    def test_review_cards_require_confirmation_and_own_notes_and_persist_schedule(self):
        made = self.request("POST", data=self.material(kind="notes", scope="public", status="published")).json()
        url = f"/knowledge/{made['id']}/cards"
        mine = {"X-Fixture": "1"}
        other = {"X-Fixture": "2"}
        card_data = {"question": " Вопрос? ", "answer": " Ответ. ", "version": made["version"]}
        self.assertEqual(self.api.post(url, headers=mine, json=card_data).status_code, 422)
        self.assertEqual(self.api.post(url, headers=mine, json={**card_data, "confirmed": False}).status_code, 422)
        card_data["confirmed"] = True
        self.assertEqual(self.api.post(url, headers=other, json=card_data).status_code, 404)
        lecture = self.request("POST", data=self.material()).json()
        self.assertEqual(self.api.post(f"/knowledge/{lecture['id']}/cards", headers=mine, json=card_data).status_code, 404)
        self.assertEqual(self.api.post(url, headers=mine, json={**card_data, "version": 99}).status_code, 409)

        with patch.object(knowledge, "now", return_value=datetime(2026, 12, 28)):
            created = self.api.post(url, headers=mine, json=card_data)
            self.assertEqual(created.status_code, 201, created.text)
            card = created.json()
            self.assertEqual((card["question"], card["answer"]), ("Вопрос?", "Ответ."))
            self.assertEqual(self.api.post(url, headers=mine, json=card_data).json()["id"], card["id"])
            due = self.api.get("/knowledge/cards/", headers=mine)
            self.assertEqual(due.headers["Cache-Control"], "private, no-store")
            self.assertEqual(due.json()["items"], [card])
            self.assertEqual(self.api.get("/knowledge/cards/?due=false", headers=other).json()["items"], [])
            self.assertEqual(self.api.get("/knowledge/cards/").status_code, 401)

            review_url = f"/knowledge/cards/{card['id']}/review"
            review = {"result": "remembered", "version": card["version"]}
            self.assertEqual(self.api.post(review_url, headers=other, json=review).status_code, 404)
            reviewed = self.api.post(review_url, headers=mine, json=review).json()
            self.assertEqual((reviewed["last_review_on"], reviewed["next_review_on"]), ("2026-12-28", "2026-12-31"))
            self.assertEqual(self.api.post(review_url, headers=mine, json=review).status_code, 409)
            self.assertEqual(self.api.post(review_url, headers=mine, json={**review, "version": reviewed["version"]}).status_code, 409)
            self.assertEqual(self.api.get("/knowledge/cards/", headers=mine).json()["items"], [])
            self.assertEqual(self.api.get("/knowledge/cards/?due=false", headers=mine).json()["items"], [reviewed])

        with patch.object(knowledge, "now", return_value=datetime(2026, 12, 31)):
            self.assertEqual(self.api.get("/knowledge/cards/", headers=mine).json()["items"], [reviewed])
            again = self.api.post(review_url, headers=mine, json={"result": "again", "version": reviewed["version"]}).json()
            self.assertEqual((again["last_review_on"], again["next_review_on"]), ("2026-12-31", "2027-01-01"))

    def test_draft_group_public_archive_and_download(self):
        draft = self.material(scope="group", group_id=1, status="draft")
        created = self.request("POST", data=draft, file=("note.txt", b"offline"))
        self.assertEqual(created.status_code, 201, created.text)
        material = created.json()
        path = str(material["id"])
        for reader in (2, 3):
            self.assertEqual(self.request("GET", path, reader).status_code, 404)
            self.assertEqual(self.request("GET", path + "/attachment", reader).status_code, 404)
            self.assertEqual(self.request("GET", "?q=ТЕРМОДИНАМИКА", reader).json()["items"], [])
        self.assertEqual(self.request("GET", "?q=ТЕРМОДИНАМИКА").json()["items"][0]["id"], int(path))

        version = self.request("PUT", path, data={**draft, "status": "published", "version": material["version"]})
        self.assertEqual(version.status_code, 200, version.text)
        group_data = version.json()
        self.assertFalse(self.request("GET", path, 2).json()["can_edit"])
        self.assertEqual(self.request("GET", path + "/attachment", 2).content, b"offline")
        self.assertEqual(self.request("PUT", path, 2, draft).status_code, 403)
        self.assertEqual(self.request("GET", path, 3).status_code, 404)
        self.assertEqual(self.request("GET", path, 0).status_code, 401)
        self.assertEqual(self.request("PUT", path, data={**draft, "version": 1}).status_code, 409)

        public_form = self.material(scope="public", status="published", version=group_data["version"])
        public = self.request("PUT", path, data=public_form)
        self.assertEqual(public.status_code, 200)
        self.assertEqual(self.request("GET", path, 3).status_code, 200)
        archive = self.request("PUT", path, data={**public_form, "status": "archived",
                                                  "version": public.json()["version"]})
        self.assertEqual(archive.status_code, 200)
        self.assertEqual(self.request("GET", path + "/attachment", 3).status_code, 404)
        self.assertEqual(self.request("GET", path, 1).json()["status"], "archived")

    def test_validation_and_group_revocation(self):
        self.assertEqual(self.request("POST", uid=3, data=self.material(scope="group", group_id=1)).status_code, 403)
        self.assertEqual(self.request("POST", data=self.material(links=["javascript:void(0)"])).status_code, 422)
        self.assertEqual(self.request("POST", data=self.material(), file=("fake.pdf", b"not PDF")).status_code, 422)
        self.assertEqual(self.request("POST", data=self.material(status="published", body="")).status_code, 422)
        created = self.request("POST", data=self.material(scope="group", group_id=1, status="published"))
        self.assertEqual(created.status_code, 201, created.text)
        ident = str(created.json()["id"])
        self.assertEqual(self.request("GET", ident, 2).status_code, 200)
        with self.sessions() as db:
            db.query(GroupMember).filter_by(group_id=1, user_id=2).delete()
            db.commit()
        self.assertEqual(self.request("GET", ident, 2).status_code, 404)

    def test_archiving_without_group_and_subject_retirement_rejects_old_form(self):
        form = self.material(status="published", scope="group", group_id=1)
        made = self.request("POST", data=form)
        self.assertEqual(made.status_code, 201)
        item = made.json()
        ident = str(item["id"])
        with self.sessions() as db:
            db.query(GroupMember).filter_by(group_id=1, user_id=1).delete()
            db.commit()
        archived = self.request("PUT", ident, data={**form, "status": "archived", "version": item["version"]})
        self.assertEqual(archived.status_code, 200, archived.text)
        self.assertEqual(self.request("GET", ident, 2).status_code, 404)
        self.assertEqual(self.api.delete("/subjects/1", headers={"X-Fixture": "1"}).status_code, 204)
        with self.sessions() as db:
            db.add(Subject(id=1, name="Заменивший предмет", created_by_id=1))
            db.commit()
        stale = self.request("PUT", ident, data={**form, "status": "archived", "version": archived.json()["version"]})
        self.assertEqual(stale.status_code, 409)
        old = self.request("GET", ident).json()
        self.assertEqual((old["subject"], old["subject_id"]), ("Физика", None))
