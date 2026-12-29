"""Exercise actual startup and the project schema upgrade on disposable SQLite files."""
import asyncio
from contextlib import contextmanager
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app import main, models
from app.database import Base

ALEMBIC_INI = Path(__file__).resolve().parents[1] / "alembic.ini"
HEAD = "f912ca27b81a"


class ProjectMigrationTests(unittest.TestCase):
    def setUp(self):
        base = ALEMBIC_INI.parents[1] / ".tmp"
        base.mkdir(exist_ok=True)
        tmp = self.enterContext(tempfile.TemporaryDirectory(dir=base))
        self.engine = create_engine(f"sqlite:///{Path(tmp) / 'test.sqlite3'}")
        self.addCleanup(self.engine.dispose)

    @contextmanager
    def migration_config(self):
        with self.engine.begin() as connection:
            cfg = Config(str(ALEMBIC_INI))
            cfg.attributes["connection"] = connection
            yield cfg

    def start_backend(self):
        async def startup_shutdown():
            await main.on_startup()
            await main.stop_runner()

        with patch.object(main, "engine", self.engine), patch.object(
            main, "SessionLocal", sessionmaker(self.engine)
        ), patch.object(main, "seed_database"), patch.object(main, "policy"):
            asyncio.run(startup_shutdown())

    def assert_current_schema(self):
        tables = inspect(self.engine)
        self.assertIn("project_jobs", tables.get_table_names())
        self.assertIn("user_activity", tables.get_table_names())
        self.assertIn("telegram_login_challenges", tables.get_table_names())
        self.assertIn("knowledge_materials", tables.get_table_names())
        self.assertIn("study_chat_messages", tables.get_table_names())
        self.assertIn("itmo_imports", tables.get_table_names())
        self.assertIn("calendar_feeds", tables.get_table_names())
        self.assertIn("calendar_refresh_token", {column["name"] for column in tables.get_columns("google_oauth_links")})
        self.assertIn("dependency_ids", {column["name"] for column in tables.get_columns("tasks")})
        self.assertIn("uq_project_real_workspace", {item["name"] for item in tables.get_indexes("projects")})
        with self.engine.connect() as con:
            self.assertEqual(con.scalar(text("SELECT version_num FROM alembic_version")), HEAD)
            self.assertEqual(con.scalar(text(
                "SELECT COUNT(*) FROM sqlite_master WHERE name='calendar_feeds_cleanup_owner' AND type='trigger'"
            )), 1)

    def test_fresh_startup_and_repeated_startup(self):
        self.start_backend()
        self.assert_current_schema()
        self.start_backend()
        self.assert_current_schema()

    def test_upgrade_preserves_tasks_and_reserves_real_workspaces(self):
        Base.metadata.create_all(self.engine)
        with sessionmaker(self.engine)() as db:
            user = models.User(username="migration-fixture", hashed_password="unused")
            db.add(user)
            db.flush()
            db.add(models.Task(title="Legacy task", description="test", criteria="keep", author_id=user.id))
            db.commit()
        with self.migration_config() as cfg:
            command.stamp(cfg, HEAD)
            command.downgrade(cfg, "d8e2f6a9c415")
        self.start_backend()
        self.assert_current_schema()
        with sessionmaker(self.engine)() as db:
            task = db.query(models.Task).one()
            self.assertEqual((task.title, task.criteria), ("Legacy task", "keep"))
            self.assertIsNone(task.dependency_ids)
            fields = dict(owner_id=task.author_id, title="Fixture", description="", criteria="",
                          workspace="demo", model="mock/fast", binding="fixture")
            for n in range(2):
                db.add(models.Project(id=f"mock-{n}", mode="mock", **fields))
            db.add(models.Project(id="real-0", mode="opencode", **fields))
            db.commit()
            db.add(models.Project(id="real-1", mode="opencode", **fields))
            with self.assertRaises(IntegrityError):
                db.commit()
            db.rollback()

    def test_upgrade_preserves_google_identity_but_does_not_promote_old_calendar_grant(self):
        Base.metadata.create_all(self.engine)
        with sessionmaker(self.engine).begin() as db:
            db.add(models.User(id=1, username="google-migration-owner", hashed_password="unused"))
        with self.migration_config() as cfg:
            command.stamp(cfg, HEAD)
            command.downgrade(cfg, "f910fd8d3c72")
            con = cfg.attributes["connection"]
            con.execute(text("INSERT INTO google_oauth_links (user_id, google_sub, calendar_token, "
                             "calendar_expires_at) VALUES (1, 'existing-sub', 'old-fixture', 123)"))
        self.start_backend()
        self.assert_current_schema()
        with self.engine.begin() as con:
            self.assertEqual(tuple(con.execute(text(
                "SELECT google_sub, calendar_token, calendar_expires_at, calendar_refresh_token "
                "FROM google_oauth_links"
            )).one()), ("existing-sub", None, 123, None))
            con.execute(text("DELETE FROM users WHERE id = 1"))
            self.assertEqual(con.scalar(text("SELECT COUNT(*) FROM google_oauth_links")), 0)


if __name__ == "__main__":
    unittest.main()
