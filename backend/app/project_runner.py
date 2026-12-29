"""Local, bounded project queue. No provider output or environment reaches the API."""
import asyncio
import fcntl
import hashlib
import json
import logging
import os
import re
import signal
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path

from sqlalchemy import update

from app.config import settings
from app.database import SessionLocal, engine
from app.models import Project, ProjectJob, User


log = logging.getLogger(__name__)
ACTIVE = ("queued", "running")
RESUMABLE = ("paused", "interrupted", "failed", "completed")
SAFE_EVENTS = {"plan", "execution", "checks_passed", "checks_failed", "demo"}
SESSION_ID = re.compile(r"ses_[A-Za-z0-9_-]{1,100}")
MAX_JOBS = 2


def now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


@dataclass(frozen=True)
class Workspace:
    label: str
    models: tuple[str, ...]
    path: Path | None = None
    argv: tuple[str, ...] = ()
    operator: str | None = None

    def binding(self, mode):
        value = (mode, str(self.path), self.argv, self.models, self.operator)
        return hashlib.sha256(json.dumps(value).encode()).hexdigest()


@dataclass(frozen=True)
class Policy:
    mode: str
    workspaces: dict[str, Workspace]
    operators: frozenset[str] = frozenset()

    def permits(self, username):
        return self.mode == "mock" or (self.mode == "opencode" and username in self.operators)

    def allowed(self, username, key):
        ws = self.workspaces.get(key)
        if ws and self.permits(username) and (self.mode == "mock" or ws.operator == username):
            return ws

    def resolve(self, project, username):
        ws = self.allowed(username, project.workspace)
        binding = ws.binding(self.mode) if ws else None
        # The former mock format had no operator field. Never relax a real binding.
        legacy_mock = ws and self.mode == "mock" and project.binding == hashlib.sha256(
            json.dumps((self.mode, str(ws.path), ws.argv, ws.models)).encode()).hexdigest()
        if (ws and project.mode == self.mode and project.model in ws.models
                and (project.binding == binding or legacy_mock)):
            return ws


def _absolute_existing(value):
    path = Path(value)
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise ValueError("Use a canonical absolute path")
    return path


@lru_cache(maxsize=1)
def policy():
    mode = settings.PROJECT_RUNNER_MODE
    if mode == "disabled":
        return Policy(mode, {})
    if engine.dialect.name != "sqlite" or not engine.url.database or engine.url.database == ":memory:":
        raise RuntimeError("Project runner requires file-backed SQLite")
    if mode == "mock":
        return Policy(mode, {
            "demo-a": Workspace("Песочница A", ("mock/standard", "mock/fast")),
            "demo-b": Workspace("Песочница B", ("mock/standard", "mock/fast")),
        })
    try:
        if (mode != "opencode" or settings.SEED_DEMO_USERS
                or len(settings.SECRET_KEY) < 32 or settings.SECRET_KEY == "change-me-secret"):
            raise ValueError()
        config = json.loads(_absolute_existing(settings.PROJECT_RUNNER_CONFIG).read_text())
        root = _absolute_existing(config["test_root"])
        if not root.is_dir() or root == Path("/"):
            raise ValueError()
        operators = config["operators"]
        if not isinstance(operators, list) or not operators or not all(isinstance(u, str) and u for u in operators):
            raise ValueError()
        workspaces = {}
        for key, entry in config["workspaces"].items():
            path = _absolute_existing(entry["path"])
            argv, models = entry["argv"], entry["models"]
            operator = entry["operator"]
            if (not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", key) or not path.is_dir()
                    or path == root or not path.is_relative_to(root)
                    or any(path.is_relative_to(ws.path) or ws.path.is_relative_to(path) for ws in workspaces.values())
                    or not isinstance(argv, list) or not argv or not all(isinstance(a, str) and a and "\0" not in a for a in argv)
                    or not isinstance(models, list) or not models or len(models) != len(set(models))
                    or operator not in operators
                    or not all(re.fullmatch(r"[A-Za-z0-9._-]+/[A-Za-z0-9._:/-]{1,120}", m) for m in models)):
                raise ValueError()
            exe = _absolute_existing(argv[0])
            if not exe.is_file() or not os.access(exe, os.X_OK) or exe.is_relative_to(root):
                raise ValueError()
            if not isinstance(entry["label"], str) or not 1 <= len(entry["label"]) <= 100:
                raise ValueError()
            workspaces[key] = Workspace(entry["label"], tuple(models), path, tuple(argv), operator)
        if not workspaces:
            raise ValueError()
        return Policy(mode, workspaces, frozenset(operators))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        raise RuntimeError("Invalid local OpenCode runner configuration") from None


def latest_job(db, project_id):
    return db.query(ProjectJob).filter_by(project_id=project_id).order_by(ProjectJob.id.desc()).first()


def _claim():
    with SessionLocal() as db:
        if policy().mode == "opencode" and db.query(ProjectJob.id).filter_by(status="orphaned").first():
            return None
        job = db.query(ProjectJob).filter_by(status="queued").order_by(ProjectJob.id).first()
        if job is None:
            return None
        job_id = job.id
        changed = db.execute(update(ProjectJob).where(
            ProjectJob.id == job_id, ProjectJob.status == "queued",
        ).values(status="running")).rowcount
        db.commit()
        return job_id if changed else None


def _requested(job_id):
    with SessionLocal() as db:
        return db.get(ProjectJob, job_id).requested


def _event(job_id, event, progress, session=None):
    with SessionLocal() as db:
        job = db.get(ProjectJob, job_id)
        if job.status != "running":
            return
        if event and event not in job.events:
            job.events = [*job.events, event]
        if session and not job.provider_session_id:
            job.provider_session_id = session
        job.progress = max(job.progress, progress)
        db.commit()


def _finish(job_id, status):
    with SessionLocal() as db:
        # Compare-and-set preserves a pause/cancel request racing with completion.
        for _ in range(3):
            job = db.get(ProjectJob, job_id)
            if job.status != "running":
                return
            requested = job.requested
            final = status if status == "orphaned" else {"pause": "paused", "cancel": "cancelled"}.get(requested, status)
            changed = db.execute(update(ProjectJob).where(
                ProjectJob.id == job_id, ProjectJob.status == "running", ProjectJob.requested == requested,
            ).values(status=final, requested=None, finished_at=now())).rowcount
            db.commit()
            if changed:
                return


async def _mock(job_id, session_id, progress):
    _event(job_id, None, progress, "ses_mock_" + session_id.replace("-", ""))
    for mark, event in ((15, "plan"), (60, "execution"), (90, "checks_passed"), (100, "demo")):
        if mark <= progress:
            _event(job_id, event, mark)
            continue
        for _ in range(10):
            if _requested(job_id):
                return
            await asyncio.sleep(0.12)
        _event(job_id, event, mark)


async def _stop_process(proc):
    # No pid from the client or DB. The group belongs to this subprocess only.
    with suppress(ProcessLookupError):
        os.killpg(proc.pid, signal.SIGTERM)
    try:
        await asyncio.wait_for(proc.wait(), timeout=2)
    except TimeoutError:
        pass
    # Clean up remaining descendants even if the leader exited first.
    with suppress(ProcessLookupError):
        os.killpg(proc.pid, signal.SIGKILL)
    await asyncio.wait_for(proc.wait(), timeout=3)


class UnconfirmedStop(Exception):
    """The next real run needs operator reconciliation."""


async def _discard(stream):
    while await stream.read(8192):
        pass


async def _opencode(job_id, ws, payload, expected_session):
    # The admin-approved launcher is the sandbox boundary. No inherited keys,
    # home, config, proxy, or shared OpenCode service.
    if _absolute_existing(str(ws.path)) != ws.path or not ws.path.is_dir():
        raise ValueError()
    _absolute_existing(ws.argv[0])
    proc = await asyncio.create_subprocess_exec(
        *ws.argv, cwd=ws.path, env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"},
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, start_new_session=True, limit=8192,
    )
    try:
        async with asyncio.timeout(900):
            proc.stdin.write(json.dumps(payload, ensure_ascii=False).encode() + b"\n")
            proc.stdin.close()
            seen_session = expected_session
            done = False
            checkpoint = False
            checks_ok = None
            consumed = 0
            while True:
                line_task = asyncio.create_task(proc.stdout.readline())
                try:
                    while not line_task.done():
                        if _requested(job_id):
                            return
                        await asyncio.wait({line_task}, timeout=0.2)
                    line = line_task.result()
                finally:
                    if not line_task.done():
                        line_task.cancel()
                        with suppress(asyncio.CancelledError):
                            await line_task
                if not line:
                    break
                consumed += len(line)
                if consumed > 64 * 1024:
                    raise ValueError()
                item = json.loads(line)
                key = item["type"]
                if key == "session":
                    val = item["id"]
                    if not SESSION_ID.fullmatch(val) or (seen_session and val != seen_session):
                        raise ValueError()
                    seen_session = val
                    _event(job_id, None, 0, val)
                elif key in SAFE_EVENTS and seen_session:
                    marks = {"plan": 15, "execution": 60, "checks_passed": 90, "checks_failed": 90, "demo": 95}
                    if key in ("checks_passed", "checks_failed"):
                        checks_ok = key == "checks_passed"
                    if key == "demo" and checks_ok is not True:
                        raise ValueError()
                    _event(job_id, key, marks[key])
                elif key == "done" and seen_session:
                    done = True
                elif key == "checkpoint" and seen_session and expected_session is None:
                    checkpoint = True
                else:
                    raise ValueError()
            while proc.returncode is None:
                if _requested(job_id):
                    return
                await asyncio.sleep(0.2)
            if not proc.returncode and checkpoint and not done and checks_ok is None:
                return "paused"
            if proc.returncode or not done or checks_ok is not True:
                raise ValueError()
            _event(job_id, None, 100)
    finally:
        # Drain pending pipe reads while waiting for the process transport.
        drain = asyncio.create_task(_discard(proc.stdout))
        try:
            await _stop_process(proc)
        except (OSError, TimeoutError) as e:
            raise UnconfirmedStop() from e
        finally:
            drain.cancel()
            with suppress(asyncio.CancelledError):
                await drain


async def _run(job_id):
    try:
        with SessionLocal() as db:
            job = db.get(ProjectJob, job_id)
            project = db.get(Project, job.project_id)
            owner = db.get(User, project.owner_id)
            workspace = policy().resolve(project, owner.username) if owner else None
            session, progress = job.session_id, job.progress
            provider_session = job.provider_session_id
            mode = project.mode
            payload = dict(model=project.model, title=project.title, goal=project.description,
                           criteria=project.criteria, session_id=provider_session, run_id=session, job_id=job_id)
        if not workspace:
            _finish(job_id, "failed")
            return
        status = "completed"
        if not _requested(job_id):
            if mode == "mock":
                await _mock(job_id, session, progress)
            else:
                status = await _opencode(job_id, workspace, payload, provider_session) or status
        _finish(job_id, status)
    except asyncio.CancelledError:
        _finish(job_id, "interrupted")
        raise
    except UnconfirmedStop:
        _finish(job_id, "orphaned")
    except Exception:
        log.warning("Project job %s failed (runner details withheld)", job_id)
        _finish(job_id, "failed")


async def serve():
    if policy().mode == "disabled":
        return
    active = set()
    path = Path(engine.url.database).resolve().with_suffix(".project-runner.lock")
    with path.open("a") as lock:
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                await asyncio.sleep(1)
        # Never replay possibly completed real work after a crash.
        with SessionLocal() as db:
            rows = db.query(ProjectJob, Project.mode).join(Project, Project.id == ProjectJob.project_id)
            for job, mode in rows.filter(ProjectJob.status == "running"):
                # A hard crash bypasses subprocess cleanup. Never unlock real execution
                # until an operator has independently verified the sandbox is gone.
                job.status = "orphaned" if mode == "opencode" else "interrupted"
                job.requested, job.finished_at = None, now()
            db.commit()
        try:
            while True:
                try:
                    done = {task for task in active if task.done()}
                    for task in done:
                        if task.exception():
                            log.warning("Project worker could not persist a terminal state")
                    active -= done
                    while len(active) < MAX_JOBS:
                        job_id = _claim()
                        if job_id is None:
                            break
                        active.add(asyncio.create_task(_run(job_id)))
                except Exception:
                    log.warning("Project queue temporarily unavailable")
                await asyncio.sleep(0.2)
        finally:
            for task in active:
                task.cancel()
            await asyncio.gather(*active, return_exceptions=True)
