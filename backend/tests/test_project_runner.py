"""Offline runner safety tests; no OpenCode CLI, model, or production database."""
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import project_runner as runner
from app.config import settings
from app.database import Base
from app.models import Project, ProjectJob, User


class RunnerTests(unittest.TestCase):
    def setUp(self):
        base = Path(__file__).resolve().parents[2] / ".tmp"
        base.mkdir(exist_ok=True)
        tmp = self.enterContext(tempfile.TemporaryDirectory(dir=base))
        self.root = Path(tmp)
        self.engine = create_engine(f"sqlite:///{self.root / 'test.db'}")
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(self.engine)
        self.db = sessionmaker(self.engine)
        self.enterContext(patch.object(runner, "engine", self.engine))
        self.enterContext(patch.object(runner, "SessionLocal", self.db))
        self.enterContext(patch.object(settings, "SEED_DEMO_USERS", False))
        self.enterContext(patch.object(settings, "PROJECT_RUNNER_MODE", "mock"))
        runner.policy.cache_clear()
        self.addCleanup(runner.policy.cache_clear)

    def _real_config(self):
        test_root = self.root / "test-workspaces"
        test_root.mkdir()
        ws = test_root / "workspace"
        ws.mkdir()
        file = self.root / "policy.json"
        self.enterContext(patch.object(settings, "PROJECT_RUNNER_CONFIG", str(file)))
        self.enterContext(patch.object(settings, "PROJECT_RUNNER_MODE", "opencode"))
        self.enterContext(patch.object(settings, "SECRET_KEY", "offline-fixture-only-not-a-runtime-credential"))
        config = {"test_root": str(test_root), "operators": ["owner", "other"], "workspaces": {
            "test-a": {"label": "Fixture", "operator": "owner", "path": str(ws),
                       "argv": [str(Path("/usr/bin/true").resolve())], "models": ["test/fixture"]},
        }}
        file.write_text(json.dumps(config))
        return file, config

    def test_real_policy_is_owner_and_model_scoped_and_rejects_outside_or_symlink(self):
        file, config = self._real_config()
        policy = runner.policy()
        ws = policy.allowed("owner", "test-a")
        self.assertIsNotNone(ws)
        self.assertIsNone(policy.allowed("other", "test-a"))
        project = Project(mode="opencode", workspace="test-a", model="test/fixture", binding=ws.binding("opencode"))
        self.assertIs(policy.resolve(project, "owner"), ws)
        project.model = "test/unapproved"
        self.assertIsNone(policy.resolve(project, "owner"))
        root = Path(config["test_root"])
        link = root / "alias"
        link.symlink_to(ws.path, target_is_directory=True)
        for bad in (str(link), str(self.root), str(root), "relative"):
            with self.subTest(bad=bad):
                config["workspaces"]["test-a"]["path"] = bad
                file.write_text(json.dumps(config))
                runner.policy.cache_clear()
                with self.assertRaises(RuntimeError):
                    runner.policy()

    def _insert(self, mode, jobs=("running", "queued")):
        ws = next(iter(runner.policy().workspaces))
        workspace = runner.policy().workspaces[ws]
        with self.db() as db:
            owner = User(username="owner", hashed_password="unused")
            db.add(owner)
            db.flush()
            for n, status in enumerate(jobs):
                key = ws if n == 0 else "demo-b"
                project = Project(id=f"project-{n}", owner_id=owner.id, mode=mode, title=f"Project {n}",
                                  description="Offline", criteria="Offline", workspace=key,
                                  model=workspace.models[0], binding=workspace.binding(mode))
                db.add(project)
                db.add(ProjectJob(project_id=project.id, workspace=key, session_id=f"session-{n}",
                                  provider_session_id="ses_persisted" if status == "running" else None,
                                  status=status, progress=15 if status == "running" else 0))
            db.commit()

    def _jobs(self):
        with self.db() as db:
            return [(j.status, j.session_id, j.provider_session_id, j.progress) for j
                    in db.query(ProjectJob).order_by(ProjectJob.id)]

    def _run_worker_once(self):
        async def run():
            task = asyncio.create_task(runner.serve())
            try:
                async with asyncio.timeout(3):
                    while self._jobs()[0][0] == "running":
                        await asyncio.sleep(0.02)
            finally:
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
        asyncio.run(run())

    def test_worker_restart_preserves_mock_session_and_checkpoint(self):
        self._insert("mock", ("running",))
        self._run_worker_once()
        self.assertEqual(self._jobs(), [("interrupted", "session-0", "ses_persisted", 15)])

    def test_real_orphan_blocks_launches_after_restart_without_spawning(self):
        self._real_config()
        self._insert("opencode")
        with patch.object(runner, "_opencode", side_effect=AssertionError("must not spawn")) as launch:
            self._run_worker_once()
            self.assertIsNone(runner._claim())
            launch.assert_not_called()
        self.assertEqual([row[0] for row in self._jobs()], ["orphaned", "queued"])


    def test_failed_provider_attempt_resumes_once_with_same_session_and_progress(self):
        """A local JSONL fixture mimics quota exhaustion, without using model credentials."""
        from fastapi import HTTPException
        from app.api.projects import Command, act

        file, config = self._real_config()
        fixture = self.root / "fixture_launcher.py"
        fixture.write_text("""import json
from pathlib import Path
import sys

payload = json.loads(sys.stdin.readline())
journal = Path("invocations.jsonl")
with journal.open("a") as out:
    out.write(json.dumps(payload) + "\\n")
def emit(event, **fields):
    print(json.dumps({"type": event, **fields}), flush=True)
if payload["session_id"] is None:
    emit("session", id="ses_fixture_quota")
    emit("plan")
    sys.exit(1)
assert payload["session_id"] == "ses_fixture_quota"
emit("session", id=payload["session_id"])
emit("execution")
emit("checks_passed")
emit("demo")
emit("done")
""")
        config["workspaces"]["test-a"]["argv"] = [
            str(Path("/usr/bin/python3").resolve()), str(fixture)
        ]
        file.write_text(json.dumps(config))
        runner.policy.cache_clear()
        self._insert("opencode", ("queued",))

        first = runner._claim()
        self.assertIsNotNone(first)
        asyncio.run(runner._run(first))
        self.assertEqual(self._jobs(), [("failed", "session-0", "ses_fixture_quota", 15)])

        with self.db() as db:
            db_user = db.query(User).filter_by(username="owner").one()
            response = act("project-0", Command(action="resume", expected_job_id=first), db, db_user)
            second = response["job"]["id"]
            self.assertNotEqual(first, second)

        with self.db() as db:
            db_user = db.query(User).filter_by(username="owner").one()
            with self.assertRaises(HTTPException) as reject:
                act("project-0", Command(action="resume", expected_job_id=first), db, db_user)
            self.assertEqual(reject.exception.status_code, 409)

        self.assertEqual(self._jobs()[-1], ("queued", "session-0", "ses_fixture_quota", 15))
        self.assertEqual(runner._claim(), second)
        self.assertIsNone(runner._claim())
        asyncio.run(runner._run(second))
        self.assertEqual(self._jobs(), [
            ("failed", "session-0", "ses_fixture_quota", 15),
            ("completed", "session-0", "ses_fixture_quota", 100),
        ])
        self.assertIsNone(runner._claim())
        journal = Path(config["workspaces"]["test-a"]["path"]) / "invocations.jsonl"
        attempts = [json.loads(line) for line in journal.read_text().splitlines()]
        self.assertEqual(len(attempts), 2)
        self.assertEqual([p["session_id"] for p in attempts], [None, "ses_fixture_quota"])
        self.assertEqual([p["run_id"] for p in attempts], ["session-0", "session-0"])

    def test_checkpoint_pauses_without_requeueing_and_resumes_same_session(self):
        from app.api.projects import Command, act

        file, config = self._real_config()
        fixture = self.root / "checkpoint_launcher.py"
        fixture.write_text("""import json, sys
attempt = json.loads(sys.stdin.readline())
session = attempt["session_id"]
def emit(kind, **values):
    print(json.dumps({"type": kind, **values}), flush=True)
emit("session", id=session or "ses_fixture_checkpoint")
emit("plan")
if not session:
    emit("checkpoint")
else:
    for event in ("execution", "checks_passed", "demo", "done"):
        emit(event)
""")
        config["workspaces"]["test-a"]["argv"] = [str(Path("/usr/bin/python3").resolve()), str(fixture)]
        file.write_text(json.dumps(config))
        self._insert("opencode", ("queued",))
        first = runner._claim()
        asyncio.run(runner._run(first))
        self.assertEqual(self._jobs(), [("paused", "session-0", "ses_fixture_checkpoint", 15)])
        self.assertIsNone(runner._claim())
        with self.db() as db:
            owner = db.query(User).filter_by(username="owner").one()
            second = act("project-0", Command(action="resume", expected_job_id=first), db, owner)["job"]["id"]
        self.assertEqual(runner._claim(), second)
        asyncio.run(runner._run(second))
        self.assertEqual(self._jobs()[-1], ("completed", "session-0", "ses_fixture_checkpoint", 100))
        self.assertIsNone(runner._claim())



if __name__ == "__main__":
    unittest.main()
