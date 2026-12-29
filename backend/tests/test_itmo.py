"""Offline ITMO import and preflight tests; no university service is contacted."""

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api import itmo
from app.config import settings
from app.core.security import create_access_token
from app.database import Base, get_db
from app.models import User

DATA_URL = "/itmo/data"
STATUS_URL = "/itmo/status"
SCHEDULE_URL = "/itmo/schedule"
LESSON = {"subject": "Тестовая пара", "starts_at": "2027-02-08T10:00:00+03:00"}
GRADE = {"subject": "Тестовый предмет", "grade": "Зачтено", "semester": "2"}


class ItmoImportTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[2] / ".tmp"
        base.mkdir(exist_ok=True)
        test_dir = self.enterContext(tempfile.TemporaryDirectory(dir=base))
        engine = create_engine(f"sqlite:///{Path(test_dir) / 'itmo-test.db'}")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine, tables=[User.__table__, itmo.ItmoImport.__table__])
        sessions = sessionmaker(engine, autoflush=False)
        self.sessions = sessions
        with sessions() as db:
            db.add_all([User(username=name, hashed_password="unused") for name in ("owner", "other")])
            db.commit()

        def test_db():
            with sessions() as db:
                yield db

        app = FastAPI()
        app.include_router(itmo.router)
        app.dependency_overrides[get_db] = test_db
        self.client = self.enterContext(TestClient(app))
        self.enterContext(patch.object(settings, "SECRET_KEY", "itmo-offline-tests-only-signing-key"))
        self.enterContext(patch.multiple(
            settings, ITMO_OAUTH_CLIENT_ID="", ITMO_OAUTH_REDIRECT_URI="",
            ITMO_SCHEDULE_CONTRACT_REF="", ITMO_RECORD_BOOK_CONTRACT_REF="",
        ))
        self.owner = {"Authorization": f"Bearer {create_access_token({'sub': 'owner'})}"}
        self.other = {"Authorization": f"Bearer {create_access_token({'sub': 'other'})}"}

    def get_data(self, headers=None):
        return self.client.get(DATA_URL, headers=self.owner if headers is None else headers)

    def put_data(self, data):
        return self.client.put(DATA_URL, json=data, headers=self.owner)

    def put_table(self, text, section):
        return self.client.put(DATA_URL, params={"format": "table", "section": section}, content=text, headers=self.owner)

    def test_authentication_is_required_for_all_operations(self):
        self.assertEqual(self.client.get(STATUS_URL).status_code, 401)
        self.assertEqual(self.client.get(SCHEDULE_URL).status_code, 401)
        self.assertEqual(self.client.get(DATA_URL).status_code, 401)
        self.assertEqual(self.client.put(DATA_URL, json={"grades": [GRADE]}).status_code, 401)
        self.assertEqual(self.client.delete(DATA_URL).status_code, 401)

    def test_manual_snapshots_are_private_replaceable_and_deletable(self):
        response = self.get_data()
        self.assertEqual(response.json(), {"mode": "manual", "schedule": None, "grades": None})
        self.assertEqual(response.headers["cache-control"], "no-store")
        afternoon = {**LESSON, "subject": "Тестовая вторая пара", "starts_at": "2027-02-08T09:00:00Z"}
        response = self.put_data({"schedule": [afternoon, LESSON], "grades": [GRADE]})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.json()["schedule"]["items"], [LESSON, afternoon])
        response = self.put_data({"grades": [{**GRADE, "grade": 5}]})
        self.assertEqual(response.status_code, 200, response.text)
        snapshot = self.get_data().json()
        self.assertEqual(snapshot["schedule"]["items"], [LESSON, afternoon])
        self.assertEqual(snapshot["grades"]["items"], [{**GRADE, "grade": 5}])
        self.assertIsNone(self.get_data(self.other).json()["grades"])
        self.assertIsNone(self.get_data(self.other).json()["schedule"])

        other_response = self.client.put(DATA_URL, json={"grades": [GRADE]}, headers=self.other)
        self.assertEqual(other_response.status_code, 200, other_response.text)
        response = self.client.delete(DATA_URL, headers=self.owner)
        self.assertEqual(response.status_code, 204, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertIsNone(self.get_data().json()["grades"])
        self.assertIsNone(self.get_data().json()["schedule"])
        self.assertEqual(self.get_data(self.other).json()["grades"]["items"], [GRADE])

    def test_table_accepts_copied_columns_bom_and_quoted_csv(self):
        grades = self.put_table(
            "\ufeffДисциплина\tСеместр\tВид контроля\tОценка\r\n"
            "Тестовый предмет\t2\tЗачёт\tЗачтено\r\n",
            "grades",
        )
        self.assertEqual(grades.status_code, 200, grades.text)
        self.assertEqual(grades.json()["grades"]["items"], [{**GRADE, "assessment": "Зачёт"}])
        schedule = self.put_table(
            'Дисциплина;Дата;Начало;Конец;Аудитория\r\n"Тестовая; пара";08.02.2027;10:00;11:30;101\r\n',
            "schedule",
        )
        self.assertEqual(schedule.status_code, 200, schedule.text)
        self.assertEqual(schedule.json()["schedule"]["items"], [{
            **LESSON,
            "subject": "Тестовая; пара",
            "ends_at": "2027-02-08T11:30:00+03:00",
            "location": "101",
        }])
        self.assertEqual(schedule.json()["grades"], grades.json()["grades"])
        absolute = self.put_table("subject,starts_at,ends_at\nТест,2027-02-08T10:00Z,\n", "schedule")
        self.assertEqual(absolute.status_code, 200, absolute.text)
        self.assertEqual(absolute.json()["schedule"]["items"][0]["starts_at"], "2027-02-08T10:00:00Z")

    def test_invalid_imports_leave_saved_sections_and_do_not_echo_input(self):
        self.assertEqual(self.put_data({"grades": [GRADE]}).status_code, 200)
        original = self.get_data().json()
        invalid = [
            {},
            {"grades": []},
            {"grades": None},
            {"grades": [GRADE], "schedule": None},
            {"grades": [{"subject": "Белая строка", "grade": "  "}]},
            {"grades": [{**GRADE, "grade": True}]},
            {"grades": [GRADE] * (itmo.MAX_ROWS + 1)},
            {"grades": [GRADE], "user_id": 2},
            {"grades": [{**GRADE, "secret_field_fixture": "private_value_fixture"}]},
            {"grades": [GRADE], "schedule": [{**LESSON, "starts_at": "2027-02-08T10:00:00"}]},
            {"schedule": [{**LESSON, "ends_at": "2027-02-08T07:00:00Z"}]},
        ]
        for data in invalid:
            with self.subTest(fields=tuple(data)):
                response = self.put_data(data)
                self.assertEqual(response.status_code, 422, response.text)
                self.assertNotIn("private_value_fixture", response.text)
                self.assertNotIn("secret_field_fixture", response.text)
        self.assertEqual(self.get_data().json(), original)

    def test_malformed_tables_and_over_limit_data_are_rejected(self):
        for table in (
            'subject,grade\n"broken',
            "subject,grade\nТест\n",
            "subject,grade,оценка\nТест,5,5\n",
        ):
            with self.subTest(table=table):
                self.assertEqual(self.put_table(table, "grades").status_code, 422)
        response = self.client.put(DATA_URL, content=b"\xff", headers=self.owner)
        self.assertEqual(response.status_code, 422)
        response = self.client.put(DATA_URL, content=b" " * (itmo.MAX_BYTES + 1), headers=self.owner)
        self.assertEqual(response.status_code, 413)
        self.assertIsNone(self.get_data().json()["grades"])

    def test_concurrent_imports_of_distinct_sections_both_persist(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            schedule = pool.submit(self.put_data, {"schedule": [LESSON]})
            grades = pool.submit(self.put_data, {"grades": [GRADE]})
            for task in (schedule, grades):
                response = task.result()
                self.assertEqual(response.status_code, 200, response.text)
        snapshot = self.get_data().json()
        self.assertEqual(snapshot["schedule"]["items"], [LESSON])
        self.assertEqual(snapshot["grades"]["items"], [GRADE])

    def test_status_reports_only_own_import_times_and_does_not_change_snapshot(self):
        self.assertEqual(self.put_data({"schedule": [LESSON], "grades": [GRADE]}).status_code, 200)
        saved = self.get_data().json()
        response = self.client.get(STATUS_URL, headers=self.owner)
        other = self.client.get(STATUS_URL, headers=self.other)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.json()["mode"], "manual")
        self.assertEqual(response.json()["official"]["configuration"], {
            "client_id": "missing",
            "redirect_uri": "missing",
            "schedule_contract": "missing",
            "record_book_contract": "missing",
        })
        self.assertFalse(response.json()["official"]["available"])
        self.assertEqual(response.json()["last_import_at"], {
            section: saved[section]["imported_at"] for section in ("schedule", "grades")
        })
        self.assertEqual(other.json()["last_import_at"], {"schedule": None, "grades": None})
        self.assertNotIn(LESSON["subject"], response.text)
        self.assertNotIn(GRADE["subject"], response.text)
        self.assertEqual(self.get_data().json(), saved)

    def test_schedule_endpoint_returns_only_the_owners_schedule(self):
        saved = self.put_data({"schedule": [LESSON], "grades": [GRADE]})
        self.assertEqual(saved.status_code, 200, saved.text)
        response = self.client.get(SCHEDULE_URL, headers=self.owner)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.json(), {"schedule": saved.json()["schedule"]})
        self.assertEqual(self.client.get(SCHEDULE_URL, headers=self.other).json(), {"schedule": None})

    def test_configuration_alone_never_activates_provider_or_exposes_values(self):
        env = {
            "ITMO_OAUTH_CLIENT_ID": "fixture-client",
            "ITMO_OAUTH_REDIRECT_URI": "https://lms.example/itmo-callback",
            "ITMO_SCHEDULE_CONTRACT_REF": "fixture-schedule-reference",
            "ITMO_RECORD_BOOK_CONTRACT_REF": "fixture-record-book-reference",
        }
        with patch.multiple(settings, **env):
            response = self.client.get(STATUS_URL, headers=self.owner)
        self.assertEqual(response.status_code, 200, response.text)
        official = response.json()["official"]
        self.assertEqual(set(official["configuration"].values()), {"configured"})
        self.assertFalse(official["available"])
        self.assertEqual(official["reason"], "official_contracts_unverified")
        for value in env.values():
            self.assertNotIn(value, response.text)

    def test_unsafe_redirect_uris_are_rejected_by_preflight(self):
        for uri in (
            "http://lms.example/callback", "//lms.example/callback",
            "https://user:pass@lms.example/callback", "https://lms.example/callback#secret",
            "https://lms.example/callback?query=1", "https://lms.example/*",
            "https://lms.example\\callback", "https://lms.example:99999/callback",
        ):
            with self.subTest(uri=uri), patch.object(settings, "ITMO_OAUTH_REDIRECT_URI", uri):
                response = self.client.get(STATUS_URL, headers=self.owner)
                self.assertEqual(response.json()["official"]["configuration"]["redirect_uri"], "invalid")

    def test_inactive_user_cannot_read_or_change_saved_imports(self):
        self.assertEqual(self.put_data({"grades": [GRADE]}).status_code, 200)
        saved = self.get_data().json()
        with self.sessions.begin() as db:
            db.query(User).filter_by(username="owner").one().is_active = False
        for response in (
            self.get_data(),
            self.client.get(STATUS_URL, headers=self.owner),
            self.client.get(SCHEDULE_URL, headers=self.owner),
            self.put_data({"schedule": [LESSON]}),
            self.client.delete(DATA_URL, headers=self.owner),
        ):
            self.assertEqual(response.status_code, 403, response.text)
            self.assertEqual(response.headers["cache-control"], "no-store")
        with self.sessions.begin() as db:
            db.query(User).filter_by(username="owner").one().is_active = True
        self.assertEqual(self.get_data().json(), saved)

    def test_sqlite_owner_deletion_cleans_snapshots_even_without_foreign_keys(self):
        self.assertEqual(self.put_data({"schedule": [LESSON], "grades": [GRADE]}).status_code, 200)
        self.assertEqual(self.client.put(DATA_URL, json={"grades": [GRADE]}, headers=self.other).status_code, 200)
        with self.sessions.begin() as db:
            self.assertEqual(db.connection().exec_driver_sql("PRAGMA foreign_keys").scalar(), 0)
            old_id = db.query(User).filter_by(username="owner").one().id
            db.execute(User.__table__.delete().where(User.id == old_id))
            db.add(User(id=old_id, username="replacement", hashed_password="unused"))
        replacement = {"Authorization": f"Bearer {create_access_token({'sub': 'replacement'})}"}
        self.assertEqual(self.get_data(replacement).json(), {"mode": "manual", "schedule": None, "grades": None})
        self.assertEqual(self.get_data(self.other).json()["grades"]["items"], [GRADE])

    def test_in_flight_request_cannot_use_recreated_owner_with_same_id_and_name(self):
        with self.sessions() as db:
            old_owner = db.query(User).filter_by(username="owner").one()
            db.expunge(old_owner)
        with self.sessions.begin() as db:
            db.execute(User.__table__.delete().where(User.id == old_owner.id))
            db.add(User(id=old_owner.id, username=old_owner.username, hashed_password="unused"))
        self.assertEqual(self.put_data({"grades": [GRADE]}).status_code, 401)
        new_session = {"Authorization": f"Bearer {create_access_token({'sub': 'owner'})}"}
        self.assertEqual(self.client.put(DATA_URL, headers=new_session, json={"grades": [GRADE]}).status_code, 200)
        with self.sessions() as db:
            self.assertIsNone(itmo.read_snapshot(db, old_owner)["grades"])
            with self.assertRaises(HTTPException) as caught:
                itmo.save_snapshot(db, old_owner, itmo.ImportData.model_validate({"schedule": [LESSON]}))
            self.assertEqual(caught.exception.status_code, 403)
        self.assertEqual(self.get_data().status_code, 401)
        self.assertIsNone(self.get_data(new_session).json()["schedule"])
