from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from typing_extensions import Annotated

from app.auth import get_current_user
from app.crud import is_group_member
from app.database import get_db, begin_serialized_write
from app.models import GroupMember, Project, ProjectJob, User
from app.project_runner import ACTIVE, RESUMABLE, latest_job, now, policy

def _local_runner_request(request: Request):
    if policy().mode == "opencode" and (
        not request.client or request.client.host not in ("127.0.0.1", "::1")
        or request.url.hostname not in ("localhost", "127.0.0.1", "::1")
    ):
        raise HTTPException(403, "OpenCode runner доступен только через локальный интерфейс")


router = APIRouter(prefix="/projects", tags=["projects"], dependencies=[Depends(_local_runner_request)])


class ProjectForm(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]
    criteria: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    workspace: str = Field(min_length=1, max_length=64)
    model: str = Field(min_length=1, max_length=160)
    group_id: int | None = Field(default=None, gt=0)


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["start", "resume", "pause", "cancel"]
    expected_job_id: int | None = Field(default=None, gt=0)


def _iso(ts):
    return ts.isoformat(timespec="seconds") + "Z" if ts else None


def _job(job):
    return dict(id=job.id, session_id=job.session_id, provider_session_id=job.provider_session_id,
                status=job.status, progress=job.progress, requested=job.requested, events=job.events,
                created_at=_iso(job.created_at), finished_at=_iso(job.finished_at)) if job else None


def _serialize(db, project, user, details=False, before=None):
    owner = user.id == project.owner_id
    last = latest_job(db, project.id)
    ws = policy().workspaces.get(project.workspace)
    value = dict(
        id=project.id, title=project.title, description=project.description, criteria=project.criteria,
        workspace=project.workspace, workspace_label=ws.label if ws else project.workspace, model=project.model,
        group_id=project.group_id, mode=project.mode, is_owner=owner,
        can_run=bool(owner and policy().resolve(project, user.username)),
        created_at=_iso(project.created_at), job=_job(last),
    )
    if details:
        rows = db.query(ProjectJob).filter_by(project_id=project.id)
        if before:
            rows = rows.filter(ProjectJob.id < before)
        rows = rows.order_by(ProjectJob.id.desc()).limit(26).all()
        value["history"] = [_job(job) for job in rows[:25]]
        value["next_before"] = rows[24].id if len(rows) > 25 else None
    return value


def _project(db, project_id, user, write=False):
    project = db.get(Project, project_id)
    if not project or not (project.owner_id == user.id or (
        project.group_id and is_group_member(db, project.group_id, user.id)
    )):
        raise HTTPException(404, "Проект не найден")
    if write and project.owner_id != user.id:
        raise HTTPException(403, "Участники группы могут только просматривать проект")
    return project


def _validate(db, form, user):
    rules = policy()
    if not rules.permits(user.username):
        raise HTTPException(403, "Запуск проектов не разрешён для этой учётной записи")
    ws = rules.allowed(user.username, form.workspace)
    if not ws or form.model not in ws.models:
        raise HTTPException(400, "Выберите разрешённую рабочую область и доступную для неё модель")
    if form.group_id and not is_group_member(db, form.group_id, user.id):
        raise HTTPException(403, "Можно выбрать только свою группу")
    return ws


@router.get("/options")
def options(user: User = Depends(get_current_user)):
    rules = policy()
    allowed = rules.permits(user.username)
    return dict(mode=rules.mode, can_create=allowed, workspaces=[
        dict(id=ident, label=ws.label, models=ws.models) for ident, ws in rules.workspaces.items()
        if rules.allowed(user.username, ident)
    ] if allowed else [])


@router.get("/")
def list_projects(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    groups = select(GroupMember.group_id).where(GroupMember.user_id == user.id)
    rows = db.query(Project).filter(or_(Project.owner_id == user.id, Project.group_id.in_(groups)))
    return [_serialize(db, p, user) for p in rows.order_by(Project.created_at.desc()).limit(200)]


@router.post("/", status_code=201)
def create_project(form: ProjectForm, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    ws = _validate(db, form, user)
    project = Project(id=str(uuid4()), owner_id=user.id, **form.model_dump(),
                      mode=policy().mode, binding=ws.binding(policy().mode))
    db.add(project)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Рабочая область уже закреплена за проектом") from None
    return _serialize(db, project, user)


@router.get("/{project_id}")
def detail(project_id: str, before: int | None = None, db: Session = Depends(get_db),
           user: User = Depends(get_current_user)):
    return _serialize(db, _project(db, project_id, user), user, details=True, before=before)


@router.put("/{project_id}")
def edit(project_id: str, form: ProjectForm, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    begin_serialized_write(db)
    project = _project(db, project_id, user, write=True)
    ws = _validate(db, form, user)
    last = latest_job(db, project.id)
    if last and (last.status in (*ACTIVE, "orphaned") or form.workspace != project.workspace or form.model != project.model
                 or not policy().resolve(project, user.username)):
        raise HTTPException(409, "Нельзя менять активный проект, а рабочая область и модель фиксируются после первого запуска")
    for key, value in form.model_dump().items():
        setattr(project, key, value)
    project.mode, project.binding = policy().mode, ws.binding(policy().mode)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Рабочая область уже закреплена за проектом") from None
    return _serialize(db, project, user, details=True)


@router.post("/{project_id}/actions")
def act(project_id: str, req: Command, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    begin_serialized_write(db)
    project = _project(db, project_id, user, write=True)
    job = latest_job(db, project_id)
    if req.expected_job_id != (job.id if job else None):
        raise HTTPException(409, "Состояние проекта изменилось. Обновите страницу.")
    if req.action in ("start", "resume"):
        if not policy().resolve(project, user.username):
            raise HTTPException(403, "Настройки запуска проекта больше не разрешены")
        if project.mode == "opencode" and db.query(ProjectJob.id).filter_by(status="orphaned").first():
            raise HTTPException(409, "Реальные запуски заблокированы до сверки осиротевшего процесса")
        if req.action == "start" and job and job.status not in ("cancelled", "completed", "failed", "interrupted"):
            raise HTTPException(409, "Сначала остановите текущий запуск или продолжите сессию")
        if req.action == "resume" and (not job or job.status not in RESUMABLE):
            raise HTTPException(409, "Сессию нельзя продолжить из этого состояния")
        resume = req.action == "resume"
        if db.query(ProjectJob.id).filter(ProjectJob.status.in_(ACTIVE)).count() >= 20:
            raise HTTPException(409, "Очередь заполнена, повторите позже")
        db.add(ProjectJob(project_id=project_id, workspace=project.workspace,
                          session_id=job.session_id if resume else str(uuid4()),
                          provider_session_id=job.provider_session_id if resume else None,
                          progress=job.progress if resume and job.status != "completed" else 0,
                          status="queued"))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Рабочая область занята другим запуском") from None
    else:
        if not job or (job.status not in ACTIVE and not (
            req.action == "cancel" and job.status in ("paused", "interrupted", "failed")
        )):
            raise HTTPException(409, "Это действие сейчас недоступно")
        if job.status == "running":
            if job.requested == "cancel":
                raise HTTPException(409, "Отмена уже запрошена")
            job.requested = req.action
        else:
            job.status = "paused" if req.action == "pause" else "cancelled"
            job.finished_at = now()
        db.commit()
    return _serialize(db, project, user, details=True)
