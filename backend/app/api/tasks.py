from fastapi import APIRouter, Depends, HTTPException, status, UploadFile, File, Form, Request
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session, joinedload
from typing import List, Optional
from datetime import datetime, timedelta
import json
from pathlib import Path
from math import isfinite
from urllib.parse import urlsplit

from app.database import get_db, begin_serialized_write
from app.auth import get_current_user
from app.crud import (
    get_tasks, get_task, create_task, update_task, delete_task,
    approve_task_criteria, create_submission, get_submission,
    get_user_submissions, create_deadline_extension,
    get_user_deadline_extensions_count, get_past_tasks_for_calibration,
    user_can_view_task, is_group_member, get_prompt_text, latest_approved_prompt,
    record_task_revision, get_task_revisions, completed_task_ids,
)
from app.storage import save_file, delete_submission_files
from app.llm import determine_task_complexity, decompose_task_with_llm
from app import schemas, models
from app.api.study_chat import MAX_TELEGRAM_ID, Source, StudyChat, StudyChatMessage

router = APIRouter(prefix="/tasks", tags=["tasks"])
TASK_TYPES = ("normal", "simple", "defense", "live_check")


def _validate_content(title, description, description_file=None):
    if not title.strip() or len(title.strip()) > 200:
        raise HTTPException(400, "Название должно содержать от 1 до 200 символов")
    if not description.strip() and not description_file:
        raise HTTPException(400, "Введите описание или приложите файл с описанием")


def _validate_refs(db, subject_id, direction_id):
    for ref, model, label in ((subject_id, models.Subject, "Предмет"), (direction_id, models.Direction, "Направление")):
        if ref is not None and not db.get(model, ref):
            raise HTTPException(400, f"{label}: выбранная запись не найдена")


def _validate_files(*files):
    if sum(f.size or 0 for f in files if f) > 50 * 1024 * 1024:
        raise HTTPException(400, "Суммарный размер файлов задачи не должен превышать 50 МБ")


def _parse_links_json(raw):
    """Парсит JSON-строку ссылок [{title, url}] из формы. None — поле не прислали."""
    if raw is None:
        return None
    if raw == "":
        return []
    try:
        parsed = json.loads(raw)
    except Exception:
        raise HTTPException(status_code=400, detail="Ссылки должны быть в формате JSON")
    if not isinstance(parsed, list) or len(parsed) > 20:
        raise HTTPException(status_code=400, detail="Максимум 20 ссылок на задачу")
    links = []
    for item in parsed:
        if not isinstance(item, dict) or not all(isinstance(item.get(key, ""), str) for key in ("url", "title")):
            raise HTTPException(400, "У ссылки должны быть текстовое название и URL")
        url = (item.get("url") or "").strip()
        if not url:
            continue
        if "://" not in url:
            url = "https://" + url
        try:
            parsed_url = urlsplit(url)
            valid = parsed_url.scheme in ("http", "https") and parsed_url.hostname and not parsed_url.username and not any(c.isspace() for c in url)
        except ValueError:
            valid = False
        if not valid:
            raise HTTPException(400, "Ссылка должна быть HTTP(S)-адресом без логина и пароля")
        links.append({"title": (item.get("title") or "").strip() or url, "url": url})
    return links


def _parse_deadline(value, required=True):
    """Дедлайн обязателен и задаётся с точностью до получаса (минуты 00 или 30)."""
    if value is None or value == "":
        if required:
            raise HTTPException(status_code=400, detail="Дедлайн обязателен: укажите дату и время")
        return None
    try:
        dt = datetime.fromisoformat(value)
    except ValueError:
        raise HTTPException(status_code=400, detail="Неверный формат дедлайна (ожидается ISO 8601)")
    if dt.minute not in (0, 30) or dt.second != 0 or dt.microsecond != 0:
        raise HTTPException(status_code=400, detail="Дедлайн задаётся с точностью до получаса: минуты должны быть 00 или 30")
    if dt.tzinfo is not None:
        from datetime import timezone as _tz
        dt = dt.astimezone(_tz.utc).replace(tzinfo=None)
    return dt


def enrich_task(task, db: Session, user_id: int) -> dict:
    """TaskOut + персональные поля текущего пользователя."""
    data = schemas.TaskOut.model_validate(task).model_dump()
    data["links"] = getattr(task, "links", None) or []
    subs = db.query(models.Submission).filter(models.Submission.task_id == task.id).all()
    data["submissions_count"] = len(subs)
    data["has_submitted_by_me"] = any(s.user_id == user_id for s in subs)
    approvals = (
        db.query(models.TaskApproval)
        .options(joinedload(models.TaskApproval.user))
        .filter(models.TaskApproval.task_id == task.id, models.TaskApproval.agreed == True)  # noqa: E712
        .all()
    )
    data["approved_by_me"] = any(a.user_id == user_id for a in approvals)
    data["approvers"] = [a.user.username for a in approvals if a.user]
    data["group_name"] = None
    if getattr(task, "group_id", None):
        grp = db.query(models.Group).filter(models.Group.id == task.group_id).first()
        data["group_name"] = grp.name if grp else None
    children = db.query(models.Task).filter(models.Task.parent_task_id == task.id).all() if task.id else []
    children = [ch for ch in children if user_can_view_task(db, ch, user_id)]
    deps = task.dependency_ids or []
    done = completed_task_ids(db, [task.id, *deps, *(ch.id for ch in children)])
    data["subtasks_count"] = len(children)
    done_children = sum(ch.id in done for ch in children)
    data["subtasks_done"] = done_children
    data["blocked_by_ids"] = [dep for dep in deps if dep not in done]
    data["progress"] = (100 * done_children // len(children)) if children else 100 * (task.id in done)
    data["work_status"] = (
        "done" if data["progress"] == 100 else "in_progress" if children
        else "blocked" if data["blocked_by_ids"] else "approval" if not task.is_approved
        else "review" if any(s.status not in (models.SubmissionStatus.DONE, models.SubmissionStatus.ERROR) for s in subs)
        else "needs_revision" if subs else "ready"
    )
    submission_access = (is_group_member(db, task.group_id, user_id) if task.group_id
                         else task.author_id == user_id or task.visibility == models.TaskVisibility.PUBLIC)
    data["can_submit"] = not (children or data["blocked_by_ids"]) and task.is_approved and submission_access
    data["prompt_version_ids"] = getattr(task, "prompt_version_ids", None) or {}
    # Эффективная видимость для UI: групповая задача хранится как personal+group_id
    if getattr(task, "group_id", None):
        data["visibility"] = "group"
    return data


@router.get("/", response_model=List[schemas.TaskOut])
def list_tasks(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    tasks = get_tasks(db, current_user=current_user)
    return [enrich_task(t, db, current_user.id) for t in tasks]


@router.post("/", response_model=schemas.TaskOut, status_code=status.HTTP_201_CREATED)
async def create_task_endpoint(
    title: str = Form(...),
    description: str = Form(""),
    criteria: str = Form(""),
    criteria_file: UploadFile = File(None),           # файл с критериями
    task_file: UploadFile = File(None),               # файл с заданием/материалами
    description_file: UploadFile = File(None),        # файл с описанием
    deadline: str = Form(...),
    visibility: str = Form("personal"),
    subject_id: Optional[int] = Form(None),      # предмет
    direction_id: Optional[int] = Form(None),     # направление
    links_json: Optional[str] = Form(None),       # JSON: [{title, url}]
    task_type: str = Form("normal"),  # normal | simple | defense | live_check
    group_id: Optional[int] = Form(None),
    is_team: str = Form(None),  # "true"/"1" — командная задача
    prompt_version_ids_json: Optional[str] = Form(None),  # {"task_creation": id, "submission_check": id, ...}
    telegram_chat_id: Optional[int] = Form(None, gt=0),
    telegram_source: Optional[Source] = Form(None),
    telegram_message_id: Optional[int] = Form(None, gt=0, le=MAX_TELEGRAM_ID),
    telegram_confirmed: bool = Form(False),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    if task_type not in TASK_TYPES:
        raise HTTPException(status_code=400, detail="Тип задачи должен быть normal, simple, defense или live_check")
    _validate_content(title, description, description_file)
    title = title.strip()
    if visibility not in ("personal", "public", "group"):
        raise HTTPException(400, "Выберите область видимости задачи")
    deadline_dt = _parse_deadline(deadline)
    links = _parse_links_json(links_json) or []
    _validate_refs(db, subject_id, direction_id)
    _validate_files(criteria_file, task_file, description_file)
    telegram_draft = any(value is not None for value in (telegram_chat_id, telegram_source, telegram_message_id)) or telegram_confirmed
    if telegram_draft:
        if not (telegram_chat_id and telegram_source and telegram_confirmed):
            raise HTTPException(422, "Подтвердите создание задачи из выбранной сводки Telegram")
        if task_type != "simple" or visibility != "personal" or group_id or is_team or any((criteria_file, task_file, description_file)):
            raise HTTPException(422, "Из сводки можно создать только личную простую задачу без вложений")
        chat = db.query(StudyChat).filter_by(id=telegram_chat_id, user_id=current_user.id).one_or_none()
        if chat is None:
            raise HTTPException(404, "Источник Telegram не найден")
        source_messages = db.query(StudyChatMessage.chat_id).filter_by(chat_id=chat.id, source=telegram_source)
        if telegram_message_id:
            source_messages = source_messages.filter_by(telegram_message_id=telegram_message_id)
        if source_messages.first() is None:
            raise HTTPException(404, "Источник Telegram не найден")
        source_label = "сообщения бота" if telegram_source == "bot" else "импорт истории"
        reference = f"сообщение #{telegram_message_id}" if telegram_message_id else "сводка"
        description = f"{description.strip()}\n\nИсточник: {reference} Telegram · {chat.title} · {source_label}"
    is_team_bool = str(is_team).lower() in ("true", "1", "yes") if is_team else False
    # Групповая задача: видится участникам группы; хранится как personal + group_id
    stored_visibility = visibility
    if visibility == "group" or group_id:
        if not group_id:
            raise HTTPException(status_code=400, detail="Для групповой задачи выберите группу")
        if not is_group_member(db, group_id, current_user.id):
            raise HTTPException(status_code=403, detail="Вы не участник выбранной группы")
        stored_visibility = "personal"
    if is_team_bool and not group_id:
        raise HTTPException(status_code=400, detail="Командная задача должна быть задачей группы")
    if is_team_bool and task_type == "simple":
        raise HTTPException(status_code=400, detail="Командная задача не может быть простой")
    _explicit_prompt_versions = {}
    if prompt_version_ids_json:
        try:
            _parsed_pv = json.loads(prompt_version_ids_json)
            if isinstance(_parsed_pv, dict):
                _explicit_prompt_versions = {str(k): int(v) for k, v in _parsed_pv.items() if v}
        except Exception:
            raise HTTPException(status_code=400, detail="Версии промптов должны быть JSON-объектом")

    # Валидация лимитов файлов
    files_to_check = [f for f in [criteria_file, task_file, description_file] if f]
    if len(files_to_check) > 3:
        raise HTTPException(status_code=400, detail="Максимум 3 файла (задание, критерии, описание)")

    # Читаем файл с критериями
    criteria_text = criteria.strip()
    criteria_path = None
    if criteria_file:
        content = await criteria_file.read()
        try:
            file_text = content.decode("utf-8")
        except UnicodeDecodeError:
            file_text = f"[бинарный файл, размер {len(content)} байт]"
        criteria_text = "\n\n".join(text for text in (criteria_text, file_text.strip()) if text)
        criteria_path = await save_uploaded_file(criteria_file, content, current_user.id)

    # Читаем файл с описанием
    description_text = description
    description_path = None
    if description_file:
        content = await description_file.read()
        try:
            description_text = content.decode("utf-8")
        except UnicodeDecodeError:
            description_text = f"[бинарный файл, размер {len(content)} байт]"
        description_path = await save_uploaded_file(description_file, content, current_user.id)

    # Читаем файл с заданием
    task_file_path = None
    task_files_content = []
    if task_file:
        content = await task_file.read()
        try:
            content_text = content.decode("utf-8")
        except UnicodeDecodeError:
            content_text = f"[бинарный файл, размер {len(content)} байт]"
        task_files_content.append({
            "filename": task_file.filename,
            "content": content_text,
        })
        task_file_path = await save_uploaded_file(task_file, content, current_user.id)

    # Определяем сложность D через LLM
    complexity_result = {}
    if not telegram_draft:
        past_tasks = get_past_tasks_for_calibration(db, limit=10)
        subject = db.query(models.Subject).filter(models.Subject.id == subject_id).first() if subject_id else None
        direction = db.query(models.Direction).filter(models.Direction.id == direction_id).first() if direction_id else None
        complexity_result = await determine_task_complexity(
            task_description=description_text,
            criteria=criteria_text,
            files_content=task_files_content if task_files_content else None,
            past_tasks=past_tasks,
            subject_name=subject.name if subject else None,
            direction_name=direction.name if direction else None,
            db=db,
            user_id=current_user.id,
            prompt_override=get_prompt_text(db, "task_creation", group_id, _explicit_prompt_versions.get("task_creation"))[0] or None,
        )
    d = complexity_result.get("d")
    if complexity_result.get("error"):
        d = None

    task_in = schemas.TaskCreate(
        title=title,
        description=description_text,
        criteria=criteria_text,
        deadline=deadline_dt,
        visibility=stored_visibility,
        d=d,
        subject_id=subject_id,
        direction_id=direction_id,
        links=links,
        task_type=task_type,
        group_id=group_id,
        is_team=is_team_bool,
    )

    db_task = create_task(
        db, task_in, current_user.id,
        task_file_path=task_file_path,
        criteria_file_path=criteria_path,
        description_file_path=description_path,
        k_hard=complexity_result.get("k_hard", 1.0),
    )
    # Поля волны 4 и версии промптов (по умолчанию — последние одобренные контура задачи)
    db_task.group_id = group_id
    db_task.is_team = is_team_bool
    _pv_ids = {}
    for _ptype in ("task_creation", "submission_check", "defense_generate", "defense_evaluate"):
        _txt, _vid = get_prompt_text(db, _ptype, group_id, _explicit_prompt_versions.get(_ptype))
        if _vid:
            _pv_ids[_ptype] = _vid
    db_task.prompt_version_ids = _pv_ids
    db.add(db_task)
    db.commit()
    db.refresh(db_task)
    record_task_revision(db, db_task, current_user.id, summary="Создание задачи")
    if group_id:
        try:
            from app.crud import create_notification, get_group_member_ids
            for _uid in get_group_member_ids(db, group_id):
                if _uid != current_user.id:
                    _grp_name = db_task.group.name if db_task.group else "группы"
                    create_notification(db, _uid, "group_task", f"Новая задача группы {_grp_name}: {title}", "Опубликована задача в вашей группе.", f"/tasks/{db_task.id}")
            db.commit()
        except Exception:
            pass
    if stored_visibility == "public" and not group_id:
        try:
            from app.crud import notify_all_except
            notify_all_except(db, current_user.id, "new_task", f"Новая задача: {title}", "Опубликована новая общая задача — загляните в список задач.", f"/tasks/{db_task.id}")
            db.commit()
        except Exception:
            pass
    return enrich_task(db_task, db, current_user.id)


async def save_uploaded_file(upload_file: UploadFile, content: bytes, user_id: int) -> str:
    """Сохраняет загруженный файл в хранилище и возвращает путь."""
    import os
    from app.config import settings
    from pathlib import Path
    
    storage_path = Path(settings.FILE_STORAGE_PATH)
    storage_path.mkdir(parents=True, exist_ok=True)
    
    user_dir = storage_path / f"user_{user_id}"
    user_dir.mkdir(parents=True, exist_ok=True)
    
    import time
    _safe_base = Path(upload_file.filename or "file").name or "file"
    filename = f"{int(time.time() * 1000)}_{_safe_base}"
    file_path = user_dir / filename
    
    with open(file_path, "wb") as f:
        f.write(content)
    
    return str(file_path)


@router.get("/{task_id}", response_model=schemas.TaskOut)
def get_task_endpoint(task_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    task = get_task(db, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    if not user_can_view_task(db, task, current_user.id):
        raise HTTPException(status_code=403, detail="Нет доступа к этой задаче")
    return enrich_task(task, db, current_user.id)


def _read_existing_file_text(path) -> str:
    if not path:
        return ""
    from pathlib import Path
    p = Path(path)
    if not p.is_absolute():
        p = Path("/app") / p
    if not p.exists():
        return ""
    try:
        return p.read_bytes().decode("utf-8")
    except UnicodeDecodeError:
        return f"[бинарный файл, размер {p.stat().st_size} байт]"


@router.put("/{task_id}", response_model=schemas.TaskOut)
async def update_task_endpoint(
    task_id: int,
    request: Request,
    title: Optional[str] = Form(None),
    description: Optional[str] = Form(None),
    criteria: Optional[str] = Form(None),
    criteria_file: UploadFile = File(None),
    task_file: UploadFile = File(None),
    description_file: UploadFile = File(None),
    deadline: Optional[str] = Form(None),
    visibility: Optional[str] = Form(None),
    subject_id: Optional[str] = Form(None),
    direction_id: Optional[str] = Form(None),
    d: Optional[str] = Form(None),
    k_hard: Optional[str] = Form(None),
    links_json: Optional[str] = Form(None),
    task_type: Optional[str] = Form(None),
    group_id: Optional[str] = Form(None),
    is_team: Optional[str] = Form(None),
    prompt_version_ids_json: Optional[str] = Form(None),
    dependency_ids_json: Optional[str] = Form(None),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Редактирование задачи автором до первой сдачи.

    Любые изменённые поля сбрасывают одобрение (голоса удаляются в update_task).
    Оценки объёма (D) и сложности (K_hard) можно поправить вручную прямо в форме:
    если они присланы, используются они; иначе параметры пересчитываются через LLM.
    """
    existing = get_task(db, task_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    if existing.author_id != current_user.id or existing.is_locked:
        raise HTTPException(status_code=403, detail="Нельзя редактировать задачу (заблокирована или не ваша)")
    if existing.group_id and not is_group_member(db, existing.group_id, current_user.id):
        raise HTTPException(403, "Для редактирования нужно состоять в группе задачи")
    previous_updated = existing.updated_at
    raw = await request.form()
    # FastAPI replaces empty optional form fields with their defaults.
    title, description, criteria, deadline = (raw.get(k, v) for k, v in
        (("title", title), ("description", description), ("criteria", criteria), ("deadline", deadline)))
    subject_id, direction_id, group_id, links_json = (raw.get(k, v) for k, v in
        (("subject_id", subject_id), ("direction_id", direction_id), ("group_id", group_id), ("links_json", links_json)))
    if task_type is not None and task_type not in TASK_TYPES:
        raise HTTPException(400, "Неизвестный тип задачи")
    if visibility is not None and visibility not in ("personal", "public", "group"):
        raise HTTPException(400, "Выберите область видимости задачи")
    _validate_content(title if title is not None else existing.title,
                      description if description is not None else existing.description,
                      description_file or existing.description_file_path)
    _validate_files(criteria_file, task_file, description_file)
    _links = _parse_links_json(links_json)
    _child_ids = [c.id for c in db.query(models.Task).filter(models.Task.parent_task_id == existing.id).all()]
    if existing.parent_task_id or _child_ids:
        scope = "group" if existing.group_id else existing.visibility.value
        if ((visibility is not None and visibility != scope)
                or (group_id is not None and group_id != str(existing.group_id or ""))
                or (is_team is not None and (str(is_team).lower() in ("true", "1", "yes")) != existing.is_team)):
            raise HTTPException(400, "Видимость, группа и командный режим фиксированы для связанной задачи")
    if _child_ids and db.query(models.Submission).filter(models.Submission.task_id.in_(_child_ids)).first():
        raise HTTPException(status_code=403, detail="Нельзя редактировать родительскую задачу после сдач подзадач")

    dependency_ids = None
    if dependency_ids_json is not None:
        if not existing.parent_task_id:
            raise HTTPException(400, "Зависимости задаются только для подзадач")
        try:
            deps = json.loads(dependency_ids_json)
            if not isinstance(deps, list) or len(deps) > 10 or not all(type(dep) is int for dep in deps):
                raise ValueError()
        except ValueError:
            raise HTTPException(400, "Выберите до 10 зависимостей")
        allowed = {row.id for row in db.query(models.Task.id).filter(
            models.Task.parent_task_id == existing.parent_task_id, models.Task.id < existing.id,
        )}
        if not set(deps) <= allowed:
            raise HTTPException(400, "Зависимости должны быть более ранними подзадачами того же родителя")
        dependency_ids = sorted(set(deps))

    new_paths = {}
    files_content = []

    criteria_text = criteria if criteria is not None else existing.criteria
    if criteria_file:
        content = await criteria_file.read()
        try:
            file_text = content.decode("utf-8")
        except UnicodeDecodeError:
            file_text = f"[бинарный файл, размер {len(content)} байт]"
        criteria_text = "\n\n".join(t for t in ((criteria_text or "").strip(), file_text.strip()) if t)
        new_paths["criteria_file_path"] = await save_uploaded_file(criteria_file, content, current_user.id)

    description_text = description if description is not None else existing.description
    if description_file:
        content = await description_file.read()
        try:
            description_text = content.decode("utf-8")
        except UnicodeDecodeError:
            description_text = f"[бинарный файл, размер {len(content)} байт]"
        new_paths["description_file_path"] = await save_uploaded_file(description_file, content, current_user.id)

    if task_file:
        content = await task_file.read()
        try:
            content_text = content.decode("utf-8")
        except UnicodeDecodeError:
            content_text = f"[бинарный файл, размер {len(content)} байт]"
        files_content.append({"filename": task_file.filename, "content": content_text})
        new_paths["task_file_path"] = await save_uploaded_file(task_file, content, current_user.id)
    elif existing.task_file_path:
        files_content.append({"filename": existing.task_file_name or "task_file", "content": _read_existing_file_text(existing.task_file_path)})

    def _parse_optional_int(v, current):
        if v is None:
            return current
        try:
            return int(v) if v != "" else None
        except ValueError:
            raise HTTPException(400, "Некорректный идентификатор справочника")

    new_subject_id = _parse_optional_int(subject_id, existing.subject_id)
    new_direction_id = _parse_optional_int(direction_id, existing.direction_id)
    _validate_refs(db, new_subject_id, new_direction_id)
    new_visibility = visibility if visibility else existing.visibility
    if hasattr(new_visibility, "value"):
        new_visibility = new_visibility.value
    if new_visibility == "group":
        # Групповая задача хранится как personal + group_id (group остаётся из формы/существующей)
        new_visibility = "personal"

    deadline_dt = existing.deadline
    if deadline is not None:
        # Пустое значение в форме редактирования не допускается: дедлайн обязателен
        deadline_dt = _parse_deadline(deadline, required=True)
    elif deadline_dt is None:
        raise HTTPException(status_code=400, detail="Дедлайн обязателен: укажите дату и время")

    # Ручные оценки объёма/сложности из формы редактирования (если присланы)
    manual_d = None
    manual_k = None
    if d is not None and d != "":
        try:
            manual_d = int(d)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Объём (D) должен быть целым числом от 1 до 10")
        if manual_d < 1 or manual_d > 10:
            raise HTTPException(status_code=400, detail="Объём (D) должен быть от 1 до 10")
    if k_hard is not None and k_hard != "":
        try:
            manual_k = float(k_hard)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Сложность (K_hard) должна быть числом от 0.5 до 3.0")
        if not isfinite(manual_k) or manual_k < 0.5 or manual_k > 3.0:
            raise HTTPException(status_code=400, detail="Сложность (K_hard) должна быть от 0.5 до 3.0")

    # Группа / команда / версии промптов (волна 4)
    new_group_id = existing.group_id
    if group_id is not None:
        if group_id == "":
            new_group_id = None
        else:
            try:
                new_group_id = int(group_id)
            except ValueError:
                raise HTTPException(status_code=400, detail="Некорректный id группы")
            if not is_group_member(db, new_group_id, current_user.id):
                raise HTTPException(status_code=403, detail="Вы не участник выбранной группы")
    new_is_team = existing.is_team
    if is_team is not None and is_team != "":
        new_is_team = str(is_team).lower() in ("true", "1", "yes")
    if new_is_team and not new_group_id:
        raise HTTPException(status_code=400, detail="Командная задача должна быть задачей группы")
    if visibility == "group" and not new_group_id:
        raise HTTPException(400, "Для групповой задачи выберите группу")
    if (task_type or existing.task_type) == "simple" and new_is_team:
        raise HTTPException(400, "Командная задача не может быть простой")
    if new_group_id:
        new_visibility = "personal"
    _pv_updates = {}
    if prompt_version_ids_json:
        try:
            _pp = json.loads(prompt_version_ids_json)
            if isinstance(_pp, dict):
                _pv_updates = {str(k): int(v) for k, v in _pp.items() if v}
        except Exception:
            raise HTTPException(status_code=400, detail="Версии промптов должны быть JSON-объектом")

    # Пересчёт параметров LLM по обновлённым данным — только для тех оценок,
    # которые пользователь не поправил вручную
    new_d = manual_d if manual_d is not None else existing.d
    new_k_hard = manual_k if manual_k is not None else existing.k_hard
    if manual_d is None or manual_k is None:
        subject = db.query(models.Subject).filter(models.Subject.id == new_subject_id).first() if new_subject_id else None
        direction = db.query(models.Direction).filter(models.Direction.id == new_direction_id).first() if new_direction_id else None
        past_tasks = get_past_tasks_for_calibration(db, limit=10)
        complexity_result = await determine_task_complexity(
            task_description=description_text,
            criteria=criteria_text,
            files_content=files_content if files_content else None,
            past_tasks=past_tasks,
            subject_name=subject.name if subject else None,
            direction_name=direction.name if direction else None,
            db=db,
            user_id=current_user.id,
            prompt_override=get_prompt_text(db, "task_creation", new_group_id, _pv_updates.get("task_creation") or (existing.prompt_version_ids or {}).get("task_creation"))[0] or None,
        )
        if manual_d is None:
            new_d = complexity_result.get("d") or existing.d
        if manual_k is None:
            new_k_hard = complexity_result.get("k_hard") or existing.k_hard

    _task_kwargs = dict(
        title=title.strip() if title is not None else existing.title,
        description=description_text,
        criteria=criteria_text,
        deadline=deadline_dt,
        visibility=new_visibility,
        subject_id=new_subject_id,
        direction_id=new_direction_id,
    )
    if _links is not None:
        _task_kwargs["links"] = _links
    if task_type:
        if task_type not in ("normal", "simple", "defense", "live_check"):
            raise HTTPException(status_code=400, detail="Тип задачи должен быть normal, simple, defense или live_check")
        _task_kwargs["task_type"] = task_type
    if group_id is not None:
        _task_kwargs["group_id"] = new_group_id
        if new_group_id:
            _task_kwargs["visibility"] = "personal"  # групповая задача хранится как personal+group_id
    if is_team is not None and is_team != "":
        _task_kwargs["is_team"] = new_is_team
    task_in = schemas.TaskUpdate(**_task_kwargs)
    begin_serialized_write(db)
    db.expire_all()
    latest = get_task(db, task_id)
    if not latest or latest.updated_at != previous_updated or latest.is_locked:
        raise HTTPException(409, "Задача изменилась. Обновите страницу перед сохранением.")
    if _child_ids != [c.id for c in db.query(models.Task.id).filter_by(parent_task_id=task_id)]:
        raise HTTPException(409, "Состав подзадач изменился. Обновите страницу.")
    if _child_ids and db.query(models.Submission.id).filter(models.Submission.task_id.in_(_child_ids)).first():
        raise HTTPException(409, "По подзадачам уже есть сдачи")
    if dependency_ids is not None and db.query(models.Task.id).filter(
        models.Task.id.in_(dependency_ids), models.Task.parent_task_id == latest.parent_task_id
    ).count() != len(dependency_ids):
        raise HTTPException(409, "Список зависимостей изменился. Обновите страницу.")
    if any(gid and not is_group_member(db, gid, current_user.id) for gid in (latest.group_id, new_group_id)):
        raise HTTPException(403, "Нет доступа к группе задачи")
    task = update_task(db, task_id, task_in, current_user.id, commit=False)
    if not task:
        raise HTTPException(status_code=403, detail="Нельзя редактировать задачу (заблокирована или не ваша)")

    task.d = new_d
    task.k_hard = new_k_hard
    if dependency_ids is not None:
        task.dependency_ids = dependency_ids
    if _pv_updates:
        _merged_pv = dict(existing.prompt_version_ids or {})
        _merged_pv.update(_pv_updates)
        task.prompt_version_ids = _merged_pv
    for field, path in new_paths.items():
        setattr(task, field, path)
    db.add(task)
    db.flush()
    record_task_revision(db, task, current_user.id, commit=False)
    db.commit()
    db.refresh(task)
    return enrich_task(task, db, current_user.id)


@router.post("/{task_id}/decompose")
async def decompose_task_endpoint(
    task_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """LLM предлагает разбить большую задачу на подзадачи (для командной задачи)."""
    task = get_task(db, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    if task.author_id != current_user.id:
        raise HTTPException(status_code=403, detail="Разбивать задачу может только автор")
    if task.is_locked:
        raise HTTPException(status_code=400, detail="Задача заблокирована после первой сдачи")
    if task.parent_task_id:
        raise HTTPException(400, "Декомпозиция доступна только для родительской задачи")
    from app.config import settings
    if not settings.OPENROUTER_API_KEY:
        raise HTTPException(503, "LLM не настроена. Добавьте подзадачи вручную.")
    try:
        subtasks = await decompose_task_with_llm(
            task_description=task.description, criteria=task.criteria, task_d=task.d,
            db=db, user_id=current_user.id,
        )
    except Exception:
        raise HTTPException(status_code=502, detail="LLM не смогла предложить подзадачи")
    return {
        "task_id": task.id, "task_d": task.d,
        "suggested": bool(task.d and task.d >= 7),
        "subtasks": subtasks,
    }


@router.get("/{task_id}/subtasks", response_model=List[schemas.TaskOut])
def list_subtasks(task_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    parent = get_task(db, task_id)
    if not parent or not user_can_view_task(db, parent, current_user.id):
        raise HTTPException(404, "Задача не найдена")
    return [enrich_task(child, db, current_user.id) for child in
            db.query(models.Task).filter_by(parent_task_id=task_id).order_by(models.Task.id)
            if user_can_view_task(db, child, current_user.id)]


@router.post("/{task_id}/subtasks", status_code=status.HTTP_201_CREATED)
def create_subtasks_endpoint(
    task_id: int,
    req: schemas.SubtasksCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Подзадачи наследуют доступ и дедлайн; зависимости только на уже созданных соседей."""
    begin_serialized_write(db)
    parent = get_task(db, task_id)
    if not parent:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    if parent.author_id != current_user.id or parent.is_locked:
        raise HTTPException(status_code=403, detail="Подзадачи может создавать только автор до первой сдачи")
    if not req.subtasks or len(req.subtasks) > 5:
        raise HTTPException(status_code=400, detail="От 1 до 5 подзадач")
    if parent.parent_task_id:
        raise HTTPException(400, "Допускается один уровень вложенности")
    if parent.group_id and not is_group_member(db, parent.group_id, current_user.id):
        raise HTTPException(403, "Нет доступа к группе задачи")
    siblings = db.query(models.Task).filter_by(parent_task_id=parent.id).all()
    if len(siblings) + len(req.subtasks) > 30:
        raise HTTPException(400, "Максимум 30 подзадач у родителя")
    sibling_ids = {child.id for child in siblings}
    if db.query(models.Submission).filter(models.Submission.task_id == parent.id).first():
        raise HTTPException(status_code=400, detail="По родительской задаче уже есть сдачи — разбивать поздно")
    # Валидируем все элементы ДО создания хотя бы одной подзадачи (без частичных партий)
    for st in req.subtasks:
        _validate_content(st.title, st.description)
        if len(st.dependency_ids) > 10 or not set(st.dependency_ids) <= sibling_ids:
            raise HTTPException(400, "Выберите до 10 зависимостей из существующих подзадач этого родителя")
    if parent.is_team and siblings and db.query(models.Submission).filter(models.Submission.task_id.in_(sibling_ids)).first():
        raise HTTPException(409, "Командный план нельзя расширять после начала сдач")
    created = []
    child_d = max(1, (parent.d or 3) // len(req.subtasks)) if parent.d else None
    child_type = parent.task_type
    for st in req.subtasks:
        task_in = schemas.TaskCreate(
            title=st.title.strip(), description=st.description.strip(),
            criteria=(st.criteria or "").strip(), deadline=parent.deadline,
            visibility=parent.visibility.value, d=child_d,
            subject_id=parent.subject_id, direction_id=parent.direction_id,
            links=parent.links or [], task_type=child_type,
            group_id=parent.group_id, is_team=False,
        )
        child = create_task(db, task_in, current_user.id, k_hard=parent.k_hard or 1.0, commit=False)
        child.parent_task_id = parent.id
        child.dependency_ids = sorted(set(st.dependency_ids))
        child.prompt_version_ids = dict(parent.prompt_version_ids or {})
        if parent.is_team:
            child.is_approved = True
            child.criteria_approved = True
            child.approvals_count = 1
        db.flush()
        record_task_revision(db, child, current_user.id, summary="Создание подзадачи", commit=False)
        created.append(child)
    record_task_revision(db, parent, current_user.id, summary="Создание подзадач", commit=False)
    db.commit()
    try:
        from app.crud import create_notification, get_group_member_ids
        for _uid in get_group_member_ids(db, parent.group_id):
            if _uid != current_user.id:
                create_notification(db, _uid, "team_subtasks", f"Командная задача разбита на подзадачи: {parent.title}",
                                    f"Создано подзадач: {len(created)}. Сдавайте свои части!", f"/tasks/{parent.id}")
        db.commit()
    except Exception:
        pass
    return {"task": enrich_task(parent, db, current_user.id),
            "subtasks": [enrich_task(child, db, current_user.id) for child in created]}


@router.delete("/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task_endpoint(
    task_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    begin_serialized_write(db)
    if not delete_task(db, task_id, current_user.id):
        raise HTTPException(status_code=403, detail="Нельзя удалить задачу")
    return None


@router.post("/{task_id}/approve", response_model=schemas.TaskOut)
def approve_task(
    task_id: int,
    approval: schemas.TaskApprovalCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    begin_serialized_write(db)
    result = approve_task_criteria(db, task_id, current_user.id, approval.agreed)
    if not result:
        raise HTTPException(status_code=400, detail="Не удалось одобрить критерии")
    task = get_task(db, task_id)
    try:
        from app.crud import create_notification, notify_all_except, check_achievements
        if approval.agreed and task.author_id != current_user.id:
            create_notification(db, task.author_id, "task_approved", f"Вашу задачу одобрили: {task.title}", f"{current_user.username} одобрил задачу ({task.approvals_count}/{task.approvals_needed}).", f"/tasks/{task.id}")
        # «Одобрена и доступна всем» уведомляем только для публичных задач:
        # личную задачу посторонние не видят (403), уведомление им приходило зря.
        if task.is_approved and task.visibility == models.TaskVisibility.PUBLIC:
            notify_all_except(db, current_user.id, "task_approved_all", f"Задача одобрена и доступна: {task.title}", "Набрано нужное число одобрений — можно сдавать отчёт.", f"/tasks/{task.id}")
        db.commit()
        check_achievements(db, current_user)
        author = db.query(models.User).filter(models.User.id == task.author_id).first()
        if author:
            check_achievements(db, author)
    except Exception:
        pass
    task = get_task(db, task_id)
    return enrich_task(task, db, current_user.id)


@router.get("/{task_id}/revisions")
def list_task_revisions(task_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """История изменений задачи: версии снапшотов с автором, датой и изменёнными полями."""
    task = get_task(db, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    if not user_can_view_task(db, task, current_user.id):
        raise HTTPException(status_code=403, detail="Нет доступа к этой задаче")
    out = []
    for rev in get_task_revisions(db, task):
        snapshot = {k: v for k, v in (rev.snapshot or {}).items() if not k.endswith("_file_path")}
        out.append({
            "id": rev.id,
            "version_number": rev.version_number,
            "editor_id": rev.editor_id,
            "editor_username": rev.editor.username if rev.editor else None,
            "summary": rev.summary,
            "changed_fields": rev.changed_fields or [],
            "snapshot": snapshot,
            "created_at": rev.created_at.isoformat() if rev.created_at else None,
        })
    return out


@router.get("/{task_id}/submissions")
def list_task_submissions(task_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """История сдач по задаче (для вкладки на карточке задачи)."""
    task = get_task(db, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    if not user_can_view_task(db, task, current_user.id):
        raise HTTPException(status_code=403, detail="Нет доступа к этой задаче")
    subs = (
        db.query(models.Submission)
        .options(joinedload(models.Submission.user))
        .filter(models.Submission.task_id == task_id)
        .order_by(models.Submission.created_at.desc())
        .all()
    )
    return [
        {
            "id": s.id,
            "user_id": s.user_id,
            "username": s.user.username if s.user else None,
            "status": s.status.value if hasattr(s.status, "value") else str(s.status),
            "final_score": s.final_score,
            "d": s.d,
            "s_comp": s.s_comp,
            "k_match": s.k_match,
            "ai": s.ai,
            "justification": s.justification,
            "created_at": s.created_at.isoformat() if s.created_at else None,
            "checked_at": s.checked_at.isoformat() if s.checked_at else None,
        }
        for s in subs
    ]


@router.get("/{task_id}/files/{kind}")
def download_task_file(task_id: int, kind: str, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Скачивание прикреплённых файлов задачи: task | criteria | description."""
    task = get_task(db, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    if not user_can_view_task(db, task, current_user.id):
        raise HTTPException(status_code=403, detail="Нет доступа к этой задаче")
    mapping = {
        "task": (task.task_file_path, task.task_file_name),
        "criteria": (task.criteria_file_path, task.criteria_file_name),
        "description": (task.description_file_path, task.description_file_name),
    }
    if kind not in mapping:
        raise HTTPException(status_code=404, detail="Неизвестный тип файла")
    path_str, filename = mapping[kind]
    if not path_str:
        raise HTTPException(status_code=404, detail="Файл не прикреплён")
    from pathlib import Path
    p = Path(path_str)
    if not p.is_absolute():
        p = Path("/app") / p
    if not p.exists():
        raise HTTPException(status_code=404, detail="Файл не найден в хранилище")
    return FileResponse(path=p, filename=filename or p.name, media_type="application/octet-stream")


@router.post("/{task_id}/submit", response_model=schemas.SubmissionOut, status_code=status.HTTP_201_CREATED)
async def submit_report(
    task_id: int,
    report_text: str = Form(...),
    git_link: Optional[str] = Form(None),
    retry_from: Optional[int] = Form(None),
    files: List[UploadFile] = File(default=[]),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    task = get_task(db, task_id)
    if not task or not user_can_view_task(db, task, current_user.id):
        raise HTTPException(status_code=404, detail="Задача не найдена")

    # Валидация лимитов файлов (читаем один раз, сохраняем содержимое)
    if len(files) > 5:
        raise HTTPException(status_code=400, detail="Максимум 5 файлов")
    file_contents = []
    total_size = 0
    for f in files:
        content = await f.read()
        total_size += len(content)
        if total_size > 50 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Суммарный размер файлов превышает 50 МБ")
        file_contents.append((f.filename, content))

    begin_serialized_write(db)
    db.expire_all()
    task = get_task(db, task_id)
    if not task or not user_can_view_task(db, task, current_user.id):
        raise HTTPException(404, "Задача не найдена")
    # Вторая попытка: копия предыдущей отправки пользователя (форма предзаполнена
    # на фронтенде), файлы прикрепляются заново. Предмет списывается при отправке.
    is_retry = False
    if retry_from:
        old_sub = db.query(models.Submission).filter(models.Submission.id == retry_from).first()
        if not old_sub or old_sub.task_id != task_id or old_sub.user_id != current_user.id:
            raise HTTPException(status_code=400, detail="Предыдущая попытка не найдена")
        from app.crud import has_passive_item, consume_passive_item
        if not has_passive_item(db, current_user.id, ["second_chance"]):
            raise HTTPException(status_code=400, detail="Нет предмета «Вторая попытка»")
        is_retry = True

    sub_in = schemas.SubmissionCreate(task_id=task_id, report_text=report_text, git_link=git_link)
    try:
        submission = create_submission(db, sub_in, current_user.id, allow_duplicate=is_retry)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    if is_retry:
        from app.crud import consume_passive_item
        consume_passive_item(db, current_user.id, ["second_chance"])
        db.commit()

    # Сохраняем файлы отчёта
    for filename, contents in file_contents:
        save_file(task_id, submission.id, filename, contents)

    # После первой сдачи кем-либо задача фиксируется для редактирования автором.
    # Чужие сдачи по публичной задаче при этом не блокируются.
    # Простая задача: LLM не проверяется. Пользователь отметил «написал» —
    # сразу +10 рейтинга/монет; реальный балл будет введён позже вручную.
    if task.task_type == "simple":
        submission.status = models.SubmissionStatus.DONE
        submission.d = task.d
        submission.k_hard = task.k_hard
        submission.s_base = 10 * task.d if task.d else None
        submission.s_ddl = 100
        submission.final_score = 10
        submission.bonus_rating = 0
        submission.checked_at = datetime.utcnow()
        submission.files_deleted = True
        db.add(submission)
        current_user.current_season_rating = (current_user.current_season_rating or 0) + 10
        db.add(current_user)
        db.commit()
        from app.crud import update_user_coins
        update_user_coins(db, current_user, 10, type="task", description=f"Простая задача #{task_id}: отмечено «написал»")

    try:
        from app.crud import create_notification
        if task.author_id != current_user.id:
            create_notification(db, task.author_id, "new_submission", f"Новая сдача по задаче: {task.title}", f"{current_user.username} отправил отчёт на проверку.", f"/submission/{submission.id}")
            db.commit()
        # Своё уведомление сдававшему: простая задача зачтена сразу (+10),
        # обычная/защитная ушла на проверку LLM.
        if task.task_type == "simple":
            create_notification(db, current_user.id, "simple_accepted", "Простая задача зачтена: +10 рейтинга", "Вы отметили «написал». Позже введите реальный результат (0–100) на странице сдачи — сверху начислится дополнительный рейтинг.", f"/submission/{submission.id}")
        elif task.task_type == "defense":
            create_notification(db, current_user.id, "submission_sent", "Отчёт по задаче с защитой отправлен", "LLM проверяет отчёт. Когда проверка завершится, придёт ещё одно уведомление, а вопросы защиты появятся на отдельной странице.", f"/submission/{submission.id}")
        else:
            create_notification(db, current_user.id, "submission_sent", "Отчёт отправлен на проверку", "LLM проверяет ваш отчёт — результат придёт уведомлением.", f"/submission/{submission.id}")
        db.commit()
        from app.crud import check_achievements
        check_achievements(db, current_user)
    except Exception:
        pass

    return submission


@router.post("/{task_id}/extend-deadline")
def extend_deadline(
    task_id: int,
    request: schemas.DeadlineExtensionRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    task = get_task(db, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    if not user_can_view_task(db, task, current_user.id):
        raise HTTPException(status_code=403, detail="Нет доступа к этой задаче")

    # Лимит переносов: 2 в месяц
    now = datetime.utcnow()
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    count = get_user_deadline_extensions_count(db, current_user.id, month_start, now)
    if count >= 2:
        raise HTTPException(status_code=400, detail="Лимит переносов исчерпан (2 в месяц)")

    # Стоимость: каждый следующий в 2 раза дороже
    base_cost = 10
    cost = base_cost * (2 ** count)

    _base_deadline = task.deadline if (task.deadline and task.deadline > now) else now
    new_deadline = _base_deadline + timedelta(days=7)
    ext = create_deadline_extension(db, current_user, task_id, cost, new_deadline)
    if not ext:
        raise HTTPException(status_code=400, detail="Недостаточно монет")
    return {"message": "Дедлайн перенесён", "cost": cost, "new_deadline": new_deadline}
