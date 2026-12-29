from datetime import datetime, timedelta
from typing import Optional, List
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy import func, desc, and_

from app.models import (
    User, Task, TaskApproval, Submission, Season, Achievement,
    UserAchievement, Item, UserItem, Box, BoxItem, UserBox,
    Transaction, DeadlineExtension, LLMLog, Invitation, Subject, Direction,
    RedemptionRequest, RedemptionConfirmation, Notification, SeasonVote,
    FriendLink, FriendAccess, Group, GroupMember, Review, Bet, TaskRevision,
    WeeklyQuestClaim, PromptVersion, PromptVote,
    SubmissionStatus, TaskVisibility, ItemType,
)
from app.core.security import hash_password
from app import schemas


# ---------- Users ----------
def get_user_by_username(db: Session, username: str) -> Optional[User]:
    return db.query(User).filter(User.username == username).first()


def get_user(db: Session, user_id: int) -> Optional[User]:
    return db.query(User).filter(User.id == user_id).first()


def create_user(db: Session, username: str, password: str, is_invited: bool = False, invited_by_id: Optional[int] = None) -> User:
    user = User(
        username=username,
        hashed_password=hash_password(password),
        is_invited=is_invited,
        invited_by_id=invited_by_id,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def generate_invitation(db: Session, created_by_id: int, expires_in_days: Optional[int] = 7) -> Invitation:
    """Генерирует новый код приглашения."""
    import secrets
    import string
    code = ''.join(secrets.choice(string.ascii_letters + string.digits) for _ in range(12))
    
    expires_at = None
    if expires_in_days:
        expires_at = datetime.utcnow() + timedelta(days=expires_in_days)
    
    invitation = Invitation(
        code=code,
        created_by_id=created_by_id,
        expires_at=expires_at,
    )
    db.add(invitation)
    db.commit()
    db.refresh(invitation)
    return invitation


def get_invitations_by_user(db: Session, user_id: int) -> List[Invitation]:
    """Возвращает все приглашения, созданные пользователем."""
    return db.query(Invitation).filter(Invitation.created_by_id == user_id).order_by(desc(Invitation.created_at)).all()


def verify_invitation_code(db: Session, code: str) -> Optional[Invitation]:
    """Проверяет код приглашения: существует ли, не использован ли, не истёк ли срок."""
    invitation = db.query(Invitation).filter(Invitation.code == code).first()
    if not invitation:
        return None
    if invitation.is_used:
        return None
    if invitation.expires_at and invitation.expires_at < datetime.utcnow():
        return None
    return invitation


def use_invitation_code(db: Session, code: str, user_id: int) -> Optional[Invitation]:
    """Помечает код приглашения как использованный пользователем."""
    invitation = verify_invitation_code(db, code)
    if not invitation:
        return None
    invitation.is_used = True
    invitation.used_by_id = user_id
    invitation.used_at = datetime.utcnow()
    db.add(invitation)
    db.commit()
    db.refresh(invitation)
    return invitation


def update_user_coins(db: Session, user: User, amount: int, type: str, description: str = None) -> User:
    user.coins += amount
    db.add(user)
    tx = Transaction(user_id=user.id, amount=amount, type=type, description=description)
    db.add(tx)
    db.commit()
    db.refresh(user)
    return user


def update_user_real_currency(db: Session, user: User, chocolates: int = 0, kozinaki: int = 0) -> User:
    user.chocolates += chocolates
    user.kozinaki += kozinaki
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


# ---------- Tasks ----------
def get_tasks(db: Session, skip: int = 0, limit: int = 500, current_user: User = None) -> List[Task]:
    # Новые сверху и лимит с запасом: календарь/список не должны терять свежие задачи при росте БД
    query = db.query(Task).options(joinedload(Task.author), joinedload(Task.subject), joinedload(Task.direction)).order_by(desc(Task.created_at), desc(Task.id))
    if current_user:
        uid = current_user.id
        member_group_ids = [m.group_id for m in db.query(GroupMember).filter(GroupMember.user_id == uid).all()]
        # личные задачи друзей с уровнем доступа 3 (только чтение/список)
        level3_owners = []
        for fa in db.query(FriendAccess).filter(FriendAccess.to_id == uid, FriendAccess.level >= 3).all():  # noqa: E712
            if are_friends(db, fa.from_id, uid):
                level3_owners.append(fa.from_id)
        conds = [
            Task.author_id == uid,
            (Task.visibility == TaskVisibility.PUBLIC) & (Task.group_id == None),  # noqa: E711
            and_(Task.author_id.in_(level3_owners), Task.visibility == TaskVisibility.PERSONAL, Task.group_id == None) if level3_owners else Task.id == -1,  # noqa: E711
        ]
        if member_group_ids:
            conds.append(Task.group_id.in_(member_group_ids))
        from sqlalchemy import or_ as _or
        query = query.filter(_or(*conds))
    return query.offset(skip).limit(limit).all()


def get_past_tasks_for_calibration(db: Session, limit: int = 10) -> List[Task]:
    """Возвращает прошедшие задачи с определённой сложностью D для калибровки LLM."""
    return (
        db.query(Task)
        .filter(Task.d.isnot(None), Task.visibility == TaskVisibility.PUBLIC, Task.group_id.is_(None))
        .order_by(desc(Task.created_at))
        .limit(limit)
        .all()
    )


def get_task(db: Session, task_id: int) -> Optional[Task]:
    return db.query(Task).options(joinedload(Task.author), joinedload(Task.subject), joinedload(Task.direction)).filter(Task.id == task_id).first()


def create_task(db: Session, task: schemas.TaskCreate, author_id: int, task_file_path: str = None, criteria_file_path: str = None, description_file_path: str = None, k_hard: float = 1.0, *, commit=True) -> Task:
    visibility = task.visibility
    if isinstance(visibility, str):
        visibility = TaskVisibility(visibility)
    db_task = Task(
        title=task.title,
        description=task.description,
        criteria=task.criteria,
        deadline=task.deadline,
        visibility=visibility,
        d=task.d,
        k_hard=k_hard if k_hard is not None else 1.0,
        subject_id=task.subject_id,
        direction_id=task.direction_id,
        links=[l.model_dump() if hasattr(l, 'model_dump') else l for l in (task.links or [])],
        task_type=(task.task_type or "normal"),
        group_id=task.group_id,
        is_team=task.is_team,
        author_id=author_id,
        task_file_path=task_file_path,
        criteria_file_path=criteria_file_path,
        description_file_path=description_file_path,
        is_approved=False,
        approvals_count=0,
        approvals_needed=1 if visibility == TaskVisibility.PERSONAL else 3,
    )
    db.add(db_task)
    db.flush()
    if commit:
        db.commit()
        db.refresh(db_task)
    return db_task


def update_task(db: Session, task_id: int, task_update: schemas.TaskUpdate, author_id: int, *, commit=True) -> Optional[Task]:
    task = db.query(Task).filter(Task.id == task_id, Task.author_id == author_id).first()
    if not task or task.is_locked:
        return None
    changed = task_update.model_dump(exclude_unset=True)
    for field, value in changed.items():
        if field == 'links' and value is not None:
            value = [l.model_dump() if hasattr(l, 'model_dump') else l for l in value]
        setattr(task, field, value)
    # Если задача редактируется до первой сдачи, одобрение сбрасывается полностью:
    # старые голоса удаляем, иначе повторное одобрение пересчитало бы их.
    if changed:
        db.query(TaskApproval).filter(TaskApproval.task_id == task_id).delete()
        task.is_approved = False
        task.criteria_approved = False
        task.approvals_count = 0
        vis = task.visibility
        task.approvals_needed = 1 if vis == TaskVisibility.PERSONAL else 3
    task.updated_at = datetime.utcnow()
    db.add(task)
    db.flush()
    if commit:
        db.commit()
        db.refresh(task)
    return task


def delete_task(db: Session, task_id: int, author_id: int) -> bool:
    task = db.query(Task).filter(Task.id == task_id, Task.author_id == author_id).first()
    if not task or task.is_locked:
        return False
    if db.query(Task.id).filter(Task.parent_task_id == task_id).first():
        return False
    if task.parent_task_id and any(task.id in (s.dependency_ids or []) for s in
                                  db.query(Task).filter(Task.parent_task_id == task.parent_task_id)):
        return False
    db.delete(task)
    db.commit()
    return True


def approve_task_criteria(db: Session, task_id: int, user_id: int, agreed: bool) -> Optional[TaskApproval]:
    task = db.query(Task).filter(Task.id == task_id).first()
    if not task or task.is_locked:
        return None
    if task.group_id and not is_group_member(db, task.group_id, user_id):
        return None
    # Личную задачу может одобрить только автор; публичную — любой (включая автора)
    if task.visibility == TaskVisibility.PERSONAL and task.author_id != user_id:
        return None
    existing = db.query(TaskApproval).filter(
        TaskApproval.task_id == task_id, TaskApproval.user_id == user_id
    ).first()
    if existing:
        existing.agreed = agreed
        if agreed:
            existing.created_at = datetime.utcnow()
        db.add(existing)
    else:
        existing = TaskApproval(task_id=task_id, user_id=user_id, agreed=agreed)
        db.add(existing)
    db.flush()  # autoflush=False: без flush запрос count не увидит новую строку
    # Считаем одобрения
    agreed_count = db.query(TaskApproval).filter(
        TaskApproval.task_id == task_id, TaskApproval.agreed == True
    ).count()
    task.approvals_count = agreed_count
    # Для персональных задач достаточно одобрения автора (1), для публичных — 3
    needed = 1 if task.visibility == TaskVisibility.PERSONAL else 3
    task.approvals_needed = needed
    task.is_approved = agreed_count >= needed
    task.criteria_approved = task.is_approved
    db.add(task)
    db.commit()
    db.refresh(existing)
    return existing


# ---------- История изменений задач (ревизии) ----------
REVISION_FIELDS = [
    "title", "description", "criteria", "deadline", "visibility", "subject_id", "direction_id",
    "links", "task_type", "group_id", "is_team", "parent_task_id", "d", "k_hard",
    "prompt_version_ids", "task_file_path", "criteria_file_path", "description_file_path",
    "subtasks_count", "dependency_ids",
]


def task_snapshot(db: Session, task) -> dict:
    """Снапшот содержательных полей задачи для истории изменений."""
    vis = task.visibility.value if hasattr(task.visibility, "value") else str(task.visibility) if task.visibility else None
    subject_name = None
    if task.subject_id:
        subj = db.query(Subject).filter(Subject.id == task.subject_id).first()
        subject_name = subj.name if subj else None
    direction_name = None
    if task.direction_id:
        direction = db.query(Direction).filter(Direction.id == task.direction_id).first()
        direction_name = direction.name if direction else None
    group_name = None
    if getattr(task, "group_id", None):
        grp = db.query(Group).filter(Group.id == task.group_id).first()
        group_name = grp.name if grp else None
    return {
        "title": task.title,
        "description": task.description,
        "criteria": task.criteria or "",
        "deadline": task.deadline.isoformat() if task.deadline else None,
        "visibility": vis,
        "subject_id": task.subject_id,
        "subject_name": subject_name,
        "direction_id": task.direction_id,
        "direction_name": direction_name,
        "links": task.links or [],
        "task_type": task.task_type or "normal",
        "group_id": getattr(task, "group_id", None),
        "group_name": group_name,
        "is_team": bool(getattr(task, "is_team", False)),
        "parent_task_id": getattr(task, "parent_task_id", None),
        "dependency_ids": task.dependency_ids or [],
        "d": task.d,
        "k_hard": task.k_hard,
        "prompt_version_ids": dict(task.prompt_version_ids or {}) if isinstance(getattr(task, "prompt_version_ids", None), dict) else {},
        "task_file_path": task.task_file_path,
        "criteria_file_path": task.criteria_file_path,
        "description_file_path": task.description_file_path,
        "subtasks_count": db.query(Task.id).filter(Task.parent_task_id == task.id).count() if task.id else 0,
        "task_file_name": task.task_file_name,
        "criteria_file_name": task.criteria_file_name,
        "description_file_name": task.description_file_name,
    }


def record_task_revision(db: Session, task, editor_id: int, summary: str = None, *, commit=True):
    """Записывает новую ревизию, если содержимое задачи изменилось с последней версии."""
    if not task or not task.id:
        return None
    snap = task_snapshot(db, task)
    prev = (
        db.query(TaskRevision)
        .filter(TaskRevision.task_id == task.id)
        .order_by(desc(TaskRevision.version_number))
        .first()
    )
    _core = lambda d: {k: (d or {}).get(k) for k in REVISION_FIELDS}
    if prev and _core(prev.snapshot) == _core(snap):
        return prev
    if prev:
        changed = [f for f in REVISION_FIELDS if (prev.snapshot or {}).get(f) != snap.get(f)]
        version_no = (prev.version_number or 1) + 1
        rev_summary = summary
    else:
        changed = []
        version_no = 1
        rev_summary = summary or "Создание задачи"
    rev = TaskRevision(
        task_id=task.id, editor_id=editor_id, version_number=version_no,
        summary=rev_summary, changed_fields=changed, snapshot=snap,
    )
    db.add(rev)
    db.flush()
    if commit:
        db.commit()
        db.refresh(rev)
    return rev


def get_task_revisions(db: Session, task) -> List[TaskRevision]:
    """Ревизии задачи (новые сверху); для старых задач лениво создаёт v1 из текущего состояния."""
    rows = (
        db.query(TaskRevision)
        .options(joinedload(TaskRevision.editor))
        .filter(TaskRevision.task_id == task.id)
        .order_by(desc(TaskRevision.version_number))
        .all()
    )
    if not rows:
        record_task_revision(db, task, task.author_id, summary="Создание задачи")
        rows = (
            db.query(TaskRevision)
            .options(joinedload(TaskRevision.editor))
            .filter(TaskRevision.task_id == task.id)
            .order_by(desc(TaskRevision.version_number))
            .all()
        )
    return rows


def backfill_task_revisions(db: Session) -> int:
    """Создаёт v1 для задач без ревизий с датой создания самой задачи (идемпотентно, на старте)."""
    created = 0
    for task in db.query(Task).all():
        if db.query(TaskRevision).filter(TaskRevision.task_id == task.id).first():
            continue
        rev = TaskRevision(
            task_id=task.id, editor_id=task.author_id, version_number=1,
            summary="Создание задачи", changed_fields=[], snapshot=task_snapshot(db, task),
            created_at=task.created_at or datetime.utcnow(),
        )
        db.add(rev)
        created += 1
    if created:
        db.commit()
    return created


# ---------- Submissions ----------
def completed_task_ids(db: Session, ids) -> set:
    if not ids:
        return set()
    return {row[0] for row in db.query(Submission.task_id).filter(
        Submission.task_id.in_(ids), Submission.status == SubmissionStatus.DONE,
        Submission.final_score > 0,
    ).distinct()}


def create_submission(db: Session, sub: schemas.SubmissionCreate, user_id: int, allow_duplicate: bool = False) -> Submission:
    task = db.query(Task).filter(Task.id == sub.task_id).first()
    if not task:
        raise ValueError("Задача не найдена")
    # Проверка видимости: группа -> только участники группы; личная -> только автор
    # (друзья с доступом 3 личные задачи видят, но не сдают); публичная -> все.
    if task.group_id:
        if not is_group_member(db, task.group_id, user_id):
            raise ValueError("Недостаточно прав для сдачи по этой задаче")
    elif task.visibility == TaskVisibility.PERSONAL and task.author_id != user_id:
        raise ValueError("Недостаточно прав для сдачи по этой задаче")
    # У командной задачи сдаются подзадачи, а не сама родительская задача
    if db.query(Task).filter(Task.parent_task_id == task.id).first():
        raise ValueError("Это родительская задача: сдавайте её подзадачи")
    if task.dependency_ids and completed_task_ids(db, task.dependency_ids) != set(task.dependency_ids):
        raise ValueError("Сначала завершите подзадачи, от которых зависит эта работа")
    if not task.is_approved:
        raise ValueError("Задача ещё не одобрена")
    # Один пользователь не может сдавать одну задачу дважды;
    # при этом is_locked (запрет редактирования после первой сдачи кем-либо)
    # не блокирует сдачи других пользователей по публичной задаче.
    already = db.query(Submission).filter(
        Submission.task_id == sub.task_id, Submission.user_id == user_id
    ).first()
    if already and not allow_duplicate:
        raise ValueError("Вы уже сдали эту задачу")

    db_sub = Submission(
        task_id=sub.task_id,
        user_id=user_id,
        report_text=sub.report_text,
        git_link=sub.git_link,
        status=SubmissionStatus.PENDING_SERVER,
    )
    db.add(db_sub)
    task.is_locked = True
    db.commit()
    db.refresh(db_sub)
    return db_sub


def get_submission(db: Session, sub_id: int) -> Optional[Submission]:
    return db.query(Submission).options(joinedload(Submission.task)).filter(Submission.id == sub_id).first()


def get_user_submissions(db: Session, user_id: int, skip: int = 0, limit: int = 100) -> List[Submission]:
    return db.query(Submission).filter(Submission.user_id == user_id).order_by(desc(Submission.created_at)).offset(skip).limit(limit).all()


def consume_passive_item(db: Session, user_id: int, codes) -> Optional[UserItem]:
    """Списывает первый неиспользованный пассивный предмет пользователя по кодам."""
    if isinstance(codes, str):
        codes = [codes]
    ui = (
        db.query(UserItem)
        .options(joinedload(UserItem.item))
        .join(Item, UserItem.item_id == Item.id)
        .filter(UserItem.user_id == user_id, UserItem.is_active == True, Item.code.in_(codes))  # noqa: E712
        .order_by(UserItem.id.asc())
        .first()
    )
    if not ui:
        return None
    ui.is_active = False
    ui.used_at = datetime.utcnow()
    db.add(ui)
    db.flush()
    return ui


def has_passive_item(db: Session, user_id: int, codes) -> bool:
    if isinstance(codes, str):
        codes = [codes]
    return (
        db.query(UserItem)
        .join(Item, UserItem.item_id == Item.id)
        .filter(UserItem.user_id == user_id, UserItem.is_active == True, Item.code.in_(codes))  # noqa: E712
        .first()
        is not None
    )


def update_submission_result(
    db: Session,
    sub_id: int,
    status: str,
    d: int = None,
    s_comp: int = None,
    k_match: float = None,
    ai: int = None,
    justification: str = None,
    prompt_used: str = None,
    llm_response: str = None,
    prompt_version: int = None,
    llm_model: str = None,
    task_deadline: datetime = None,
    task_k_hard: float = None,
    task_d: int = None,
) -> Optional[Submission]:
    # Объём D при проверке НЕ переоценивается: он задан при создании задачи (task_d).
    # Параметр d от LLM игнорируем, если передан task_d.
    if task_d is not None:
        d = task_d
    sub = db.query(Submission).filter(Submission.id == sub_id).first()
    if not sub:
        return None
    sub.status = status
    if d is not None:
        sub.d = d
    if s_comp is not None:
        sub.s_comp = s_comp
    if k_match is not None:
        sub.k_match = k_match
    if ai is not None:
        sub.ai = ai
    if justification is not None:
        sub.justification = justification
    if prompt_used is not None:
        sub.prompt_used = prompt_used
    if llm_response is not None:
        sub.llm_response = llm_response
    if prompt_version is not None:
        sub.prompt_version = prompt_version
    if llm_model is not None:
        sub.llm_model = llm_model
    if status == SubmissionStatus.DONE:
        sub.checked_at = datetime.utcnow()
        # Считаем S_ddl: мин(целых_дней(день_ддл - сегодня)*10, 100)
        s_ddl = 100
        if task_deadline:
            from datetime import timezone
            now = datetime.now(timezone.utc).replace(tzinfo=None)
            delta_days = (task_deadline - now).days
            s_ddl = min(max(delta_days * 10, 0), 100)
        # Пассивный предмет «Щит дедлайна»: следующая проверка получает S_ddl = 100
        print('UPD before_shield', flush=True)
        if consume_passive_item(db, sub.user_id, ["shield_deadline"]):
            s_ddl = 100
        sub.s_ddl = s_ddl
        # S_base = 10 * D
        sub.s_base = 10 * d if d is not None else None
        # K_hard из задачи
        sub.k_hard = task_k_hard if task_k_hard is not None else None
        # Итоговый S по формуле; пассивный бустер ×1.2 списывается на этой проверке
        if k_match is not None and k_match >= 0.6 and d is not None and s_comp is not None and ai is not None and task_k_hard is not None:
            k_ai = ((100 - ai) ** 2) / 10000
            boost_mult = 1.2 if consume_passive_item(db, sub.user_id, ["boost_1x2_1d"]) else 1.0
            s = ((sub.s_base + s_ddl + s_comp) / 3) * k_match * k_ai * task_k_hard * boost_mult
            sub.final_score = int(round(s))
        else:
            sub.final_score = 0
    sub.files_deleted = True
    db.add(sub)
    db.commit()
    db.refresh(sub)
    return sub


# ---------- Rating ----------
def calculate_rating(
    db: Session,
    period: str = "season",
    start_date: datetime = None,
    end_date: datetime = None,
) -> List[dict]:
    # Диапазон периода попадает в условие JOIN (не в WHERE), иначе пустой период
    # превращает внешний join во внутренний и все пользователи пропадают из рейтинга.
    range_start = None
    range_end = None
    if period in ("week", "month") and start_date and end_date:
        range_start, range_end = start_date, end_date
    elif period == "season":
        season = db.query(Season).filter(Season.is_active == True).first()  # noqa: E712
        if season:
            range_start, range_end = season.start_date, season.end_date
    elif start_date and end_date:
        range_start, range_end = start_date, end_date

    join_conds = [
        Submission.user_id == User.id,
        Submission.status == SubmissionStatus.DONE,
        Submission.final_score != None,  # noqa: E711
    ]
    if range_start:
        join_conds.append(Submission.checked_at >= range_start)
    if range_end:
        join_conds.append(Submission.checked_at <= range_end)

    base_query = (
        db.query(User.id, User.username, func.coalesce(func.sum(Submission.final_score), 0).label("total_rating"))
        .outerjoin(Submission, and_(*join_conds))
    )
    results = base_query.group_by(User.id, User.username).order_by(desc("total_rating"), User.username.asc()).all()

    rating = []
    for i, (user_id, username, total) in enumerate(results, 1):
        user = db.query(User).filter(User.id == user_id).first()
        subs = db.query(Submission).filter(Submission.user_id == user_id, Submission.status == SubmissionStatus.DONE).all()
        best = max([s.final_score or 0 for s in subs], default=0)
        by_subject = {}
        for s in subs:
            t = db.query(Task).filter(Task.id == s.task_id).first()
            subj_name = None
            if t and t.subject_id:
                subj = db.query(Subject).filter(Subject.id == t.subject_id).first()
                subj_name = subj.name if subj else None
            if subj_name:
                by_subject[subj_name] = by_subject.get(subj_name, 0) + (s.final_score or 0)
        top_subject_name = None
        top_subject_rating = 0
        if by_subject:
            top_subject_name, top_subject_rating = max(by_subject.items(), key=lambda kv: kv[1])
        bonus_rating = int(db.query(func.coalesce(func.sum(Transaction.amount), 0)).filter(
            Transaction.user_id == user_id, Transaction.type.in_(["live_review_reward", "rating_bonus"])
        ).scalar() or 0)
        total = int(total or 0) + bonus_rating
        rating.append({
            "username": username,
            "user_id": user_id,
            "rating": int(total or 0),
            "place": i,
            "coins": user.coins if user else 0,
            "submissions_count": len(subs),
            "best_score": int(best or 0),
            "streak": user.streak if user else 0,
            "top_subject_name": top_subject_name,
            "top_subject_rating": int(top_subject_rating or 0),
        })
    return rating


# ---------- Seasons ----------
def get_active_season(db: Session) -> Optional[Season]:
    return db.query(Season).filter(Season.is_active == True).first()


def create_season(db: Session, name: str, start_date: datetime, end_date: datetime) -> Season:
    # деактивируем старые
    db.query(Season).update({Season.is_active: False})
    season = Season(name=name, start_date=start_date, end_date=end_date, is_active=True)
    db.add(season)
    db.commit()
    db.refresh(season)
    return season


# ---------- Subjects ----------
def get_subjects(db: Session) -> List[Subject]:
    return db.query(Subject).order_by(Subject.name).all()


def get_subject(db: Session, subject_id: int) -> Optional[Subject]:
    return db.query(Subject).filter(Subject.id == subject_id).first()


def create_subject(db: Session, name: str, description: Optional[str] = None, color: str = "blue", created_by_id: int = None) -> Subject:
    subject = Subject(
        name=name,
        description=description,
        color=color,
        created_by_id=created_by_id,
    )
    db.add(subject)
    db.commit()
    db.refresh(subject)
    return subject


# ---------- Directions ----------
def get_directions(db: Session) -> List[Direction]:
    return db.query(Direction).order_by(Direction.name).all()


def get_direction(db: Session, direction_id: int) -> Optional[Direction]:
    return db.query(Direction).filter(Direction.id == direction_id).first()


def create_direction(db: Session, name: str, description: Optional[str] = None, created_by_id: int = None) -> Direction:
    direction = Direction(
        name=name,
        description=description,
        created_by_id=created_by_id,
    )
    db.add(direction)
    db.commit()
    db.refresh(direction)
    return direction


# ---------- Achievements ----------
def get_achievements(db: Session) -> List[Achievement]:
    return db.query(Achievement).all()


def get_user_achievements(db: Session, user_id: int) -> List[UserAchievement]:
    return db.query(UserAchievement).options(joinedload(UserAchievement.achievement)).filter(UserAchievement.user_id == user_id).all()


def award_achievement(db: Session, user_id: int, achievement_code: str):
    achievement = db.query(Achievement).filter(Achievement.code == achievement_code).first()
    if not achievement:
        return
    existing = db.query(UserAchievement).filter(
        UserAchievement.user_id == user_id,
        UserAchievement.achievement_id == achievement.id,
    ).first()
    if existing:
        return
    ua = UserAchievement(user_id=user_id, achievement_id=achievement.id)
    db.add(ua)
    db.commit()


ACHIEVEMENT_DEFS = [
    # code, name, desc, icon, target, stat, family, tier
    # Степени (семейства): одна статистика, несколько порогов tier=1..N.
    # Старые коды сохранены как одна из степеней (у пользователей уже есть UserAchievement).
    ("first_step", "Первый шаг", "Первая проверенная сдача задачи", "👣", 1, "done_count", "submissions", 1),
    ("workaholic", "Трудоголик", "10 проверенных сдач задач", "💼", 10, "done_count", "submissions", 2),
    ("submissions_25", "Мастер сдач", "25 проверенных сдач задач", "📚", 25, "done_count", "submissions", 3),
    ("submissions_50", "Полсотни сдач", "50 проверенных сдач задач", "🏅", 50, "done_count", "submissions", 4),
    ("submissions_100", "Сотня сдач", "100 проверенных сдач задач", "👑", 100, "done_count", "submissions", 5),
    ("box_opener_1", "Первая коробка", "Открыть первую коробку", "🎁", 1, "boxes_opened", "boxes", 1),
    ("box_opener", "Лудоман", "Открыть 10 коробок", "🎲", 10, "boxes_opened", "boxes", 2),
    ("box_opener_25", "Опытный открыватель", "Открыть 25 коробок", "🧰", 25, "boxes_opened", "boxes", 3),
    ("box_opener_50", "Коробочный магнат", "Открыть 50 коробок", "💎", 50, "boxes_opened", "boxes", 4),
    ("task_author_1", "Первая задача", "Создать первую задачу", "✍️", 1, "tasks_authored", "author", 1),
    ("task_author", "Автор задач", "Создать 5 задач", "📝", 5, "tasks_authored", "author", 2),
    ("task_author_15", "Опытный автор", "Создать 15 задач", "🖋️", 15, "tasks_authored", "author", 3),
    ("inviter", "Пригласитель", "Пригласить друга по коду", "📩", 1, "invited_count", "inviter", 1),
    ("inviter_3", "Хозяин компании", "Пригласить 3 друзей по коду", "👥", 3, "invited_count", "inviter", 2),
    ("inviter_5", "Душа компании", "Пригласить 5 друзей по коду", "🎉", 5, "invited_count", "inviter", 3),
    ("inviter_10", "Легенда приглашений", "Пригласить 10 друзей по коду", "⭐", 10, "invited_count", "inviter", 4),
    ("streak_3", "Разогрев", "Стрик 3 дня подряд", "🔥", 3, "streak_days", "streak", 1),
    ("streak_week", "Неделя без выходных", "Стрик 7 дней подряд", "🔥", 7, "streak_days", "streak", 2),
    ("streak_14", "Две недели подряд", "Стрик 14 дней подряд", "🌋", 14, "streak_days", "streak", 3),
    ("streak_30", "Месяц без перерыва", "Стрик 30 дней подряд", "🏆", 30, "streak_days", "streak", 4),
    ("rich_1000", "Первая тысяча", "Накопить 1000 монет", "🪙", 1000, "coins_balance", "rich", 1),
    ("rich", "Магнат", "Накопить 5000 монет", "💰", 5000, "coins_balance", "rich", 2),
    ("rich_20000", "Состояние", "Накопить 20000 монет", "🏦", 20000, "coins_balance", "rich", 3),
    ("defense_passed", "Защитник", "Пройти защиту работы", "🛡️", 1, "defense_passed", "defense", 1),
    ("defense_3", "Оратор", "Пройти защиту 3 раза", "🎤", 3, "defense_passed", "defense", 2),
    ("defense_5", "Мастер защиты", "Пройти защиту 5 раз", "🎓", 5, "defense_passed", "defense", 3),
    ("collector_3", "Начинающий коллекционер", "Владеть 3 разными предметами из магазина", "🎒", 3, "distinct_items", "collector", 1),
    ("collector", "Коллекционер", "Владеть 5 разными предметами из магазина", "🧺", 5, "distinct_items", "collector", 2),
    ("collector_10", "Собиратель редкостей", "Владеть 10 разными предметами из магазина", "🏺", 10, "distinct_items", "collector", 3),
    ("helper", "Бескорыстный", "Одобрить критерии чужой задачи", "🤝", 1, "helper_count", "helper", 1),
    ("helper_5", "Правша сообщества", "Одобрить задачи чужих авторов 5 раз", "👍", 5, "helper_count", "helper", 2),
    ("helper_15", "Хранитель качества", "Одобрить задачи чужих авторов 15 раз", "✅", 15, "helper_count", "helper", 3),
    ("simple_scorer", "Сам себе судья", "Ввести реальный результат простой задачи", "🧾", 1, "simple_real_count", "simple", 1),
    ("simple_5", "Реалист", "Ввести реальный результат 5 простых задач", "🎯", 5, "simple_real_count", "simple", 2),
    ("simple_10", "Эксперт по тестам", "Ввести реальный результат 10 простых задач", "📊", 10, "simple_real_count", "simple", 3),
    ("best_50", "Полсотни рейтинга", "Итоговый рейтинг за задачу от 50", "🥉", 50, "best_score", "best_score", 1),
    ("perfect_score", "Идеал", "Итоговый рейтинг за задачу от 100", "💯", 100, "best_score", "best_score", 2),
    ("best_200", "Двести рейтинга", "Итоговый рейтинг за задачу от 200", "🌟", 200, "best_score", "best_score", 3),
    # Одиночные (без степеней)
    ("marathoner", "Марафонец", "Сдачи во все 7 дней недели", "🏃", 7, "distinct_weekdays", None, None),
    ("night_owl", "Бессонная ночь", "Сдача задачи ночью (00:00–06:00)", "🦉", 1, "night_owl", None, None),
    ("last_minute", "Лови момент", "Сдача за час до дедлайна", "⏰", 1, "last_minute", None, None),
    ("half_score", "Золотая середина", "Итоговый рейтинг за задачу ровно 50", "🥈", 1, "exact_fifty", None, None),
    ("sweet_tooth", "Аппетит", "Первая шоколадка (куплена, выиграна или получена)", "🍫", 1, "has_chocolate", None, None),
    ("veteran", "Ветеран", "Участие в 2 сезонах", "🎖️", 2, "seasons_participation", None, None),
    ("season_titan", "Сезонный титан", "Первое место в рейтинге сезона", "🏆", 1, "season_rank1", None, None),
    ("public_approved", "Признанный автор", "Ваша публичная задача одобрена и доступна всем", "✅", 1, "public_approved_authored", None, None),
]

ACHIEVEMENT_FAMILY_NAMES = {
    "submissions": "Сдачи задач",
    "boxes": "Коробки",
    "author": "Авторство задач",
    "inviter": "Приглашения друзей",
    "streak": "Стрик",
    "rich": "Монеты",
    "defense": "Защита работ",
    "collector": "Коллекция предметов",
    "helper": "Помощь сообществу",
    "simple": "Простые задачи",
    "best_score": "Лучшая сдача",
}


def sync_achievement_catalog(db: Session):
    """Синхронизирует каталог достижений (ACHIEVEMENT_DEFS) с таблицей achievements."""
    for code, name, desc, icon, _target, _stat, _family, _tier in ACHIEVEMENT_DEFS:
        row = db.query(Achievement).filter(Achievement.code == code).first()
        if row:
            row.name, row.description, row.icon = name, desc, icon
        else:
            db.add(Achievement(code=code, name=name, description=desc, icon=icon))
    db.flush()


def get_user_stats(db: Session, user: User) -> dict:
    done_subs = db.query(Submission).filter(Submission.user_id == user.id, Submission.status == SubmissionStatus.DONE).all()
    weekdays = set()
    night = 0
    last_minute = 0
    for s in done_subs:
        dt = s.checked_at or s.created_at
        if dt:
            weekdays.add(dt.weekday())
            if 0 <= dt.hour < 6:
                night = 1
        t = db.query(Task).filter(Task.id == s.task_id).first()
        if t and t.deadline and dt:
            delta = (t.deadline - dt).total_seconds()
            if 0 <= delta <= 3600:
                last_minute = 1
    distinct_items = db.query(UserItem.item_id).filter(UserItem.user_id == user.id).distinct().count()
    helper_count = (
        db.query(TaskApproval)
        .join(Task, TaskApproval.task_id == Task.id)
        .filter(TaskApproval.user_id == user.id, TaskApproval.agreed == True, Task.author_id != user.id)  # noqa: E712
        .count()
    )
    season_ids = set()
    seasons = db.query(Season).all()
    for sea in seasons:
        for s in done_subs:
            dt = s.checked_at or s.created_at
            if dt and sea.start_date <= dt <= sea.end_date:
                season_ids.add(sea.id)
    # Место в текущем сезоне по сумме проверенных сдач (как в рейтинге)
    season_rank1 = 0
    active_season = db.query(Season).filter(Season.is_active == True).first()  # noqa: E712
    if active_season:
        totals = (
            db.query(Submission.user_id, func.coalesce(func.sum(Submission.final_score), 0))
            .filter(Submission.status == SubmissionStatus.DONE, Submission.checked_at >= active_season.start_date, Submission.checked_at <= active_season.end_date)
            .group_by(Submission.user_id)
            .order_by(desc(func.coalesce(func.sum(Submission.final_score), 0)))
            .all()
        )
        if totals and totals[0][0] == user.id and int(totals[0][1] or 0) > 0:
            season_rank1 = 1
    return {
        "done_count": len(done_subs),
        "distinct_weekdays": len(weekdays),
        "night_owl": night,
        "last_minute": last_minute,
        "distinct_items": distinct_items,
        "best_score": max([s.final_score or 0 for s in done_subs], default=0),
        "exact_fifty": 1 if any((s.final_score or 0) == 50 for s in done_subs) else 0,
        "has_chocolate": 1 if (user.chocolates or 0) >= 1 or db.query(Transaction).filter(Transaction.user_id == user.id, Transaction.type.in_(["real_currency_buy", "box_win"])).count() > 0 else 0,
        "seasons_participation": len(season_ids),
        "season_rank1": season_rank1,
        "helper_count": helper_count,
        "tasks_authored": db.query(Task).filter(Task.author_id == user.id).count(),
        "public_approved_authored": db.query(Task).filter(Task.author_id == user.id, Task.is_approved == True).count(),  # noqa: E712
        "defense_passed": db.query(Submission).filter(Submission.user_id == user.id, Submission.defense_status == "passed").count(),
        "simple_real_count": db.query(Submission).filter(Submission.user_id == user.id, Submission.real_score != None).count(),  # noqa: E711
        "boxes_opened": db.query(UserBox).filter(UserBox.user_id == user.id, UserBox.is_opened == True).count(),  # noqa: E712
        "coins_balance": user.coins or 0,
        "streak_days": user.streak or 0,
        "invited_count": db.query(User).filter(User.invited_by_id == user.id).count(),
    }


def get_achievement_progress(db: Session, user: User) -> List[dict]:
    sync_achievement_catalog(db)
    stats = get_user_stats(db, user)

    # Авто-выдача: если текущая статистика уже достигла порога, достижение
    # записывается пользователю ДО подсчёта держателей. Иначе карточка показывала
    # «completed» при holders_count=0 (как было с inviter).
    added = False
    for code, _name, _desc, _icon, target, stat_key, _family, _tier in ACHIEVEMENT_DEFS:
        ach = db.query(Achievement).filter(Achievement.code == code).first()
        if not ach:
            continue
        current0 = int(stats.get(stat_key, 0) or 0)
        if current0 >= target:
            existing = db.query(UserAchievement).filter(
                UserAchievement.user_id == user.id,
                UserAchievement.achievement_id == ach.id,
            ).first()
            if not existing:
                db.add(UserAchievement(user_id=user.id, achievement_id=ach.id))
                added = True
    if added:
        db.commit()

    # Сколько ступеней в каждом семействе и следующая ступень для прогресса
    family_totals = {}
    family_tiers = {}
    for code, _name, _desc, _icon, target, stat_key, family, tier in ACHIEVEMENT_DEFS:
        if family and tier:
            family_totals[family] = max(family_totals.get(family, 0), tier)
            family_tiers.setdefault(family, []).append((tier, target))

    result = []
    for code, name, desc, icon, target, stat_key, family, tier in ACHIEVEMENT_DEFS:
        ach = db.query(Achievement).filter(Achievement.code == code).first()
        current = int(stats.get(stat_key, 0) or 0)
        percent = min(100, int(current * 100 / target)) if target else 0
        earned_row = None
        holders = []
        if ach:
            earned_row = db.query(UserAchievement).filter(UserAchievement.user_id == user.id, UserAchievement.achievement_id == ach.id).first()
            holder_rows = (
                db.query(UserAchievement)
                .options(joinedload(UserAchievement.user))
                .filter(UserAchievement.achievement_id == ach.id)
                .all()
            )
            holders = [r.user.username for r in holder_rows if r.user]
        completed = bool(earned_row) or current >= target
        tiers_total = family_totals.get(family, 1) if family else 1
        # Следующая ступень семейства (для прогресса «до следующей степени» на фронте)
        next_target = None
        if family and tier:
            for t_no, t_target in sorted(family_tiers.get(family, [])):
                if t_no > tier and current < t_target:
                    next_target = t_target
                    break
        result.append({
            "id": ach.id if ach else None,
            "code": code,
            "name": name,
            "description": desc,
            "icon": icon,
            "current": current,
            "target": target,
            "percent": percent if not completed else 100,
            "completed": completed,
            "earned_at": earned_row.earned_at if earned_row else None,
            "holders_count": len(holders),
            "holders": holders,
            "family": family,
            "family_name": ACHIEVEMENT_FAMILY_NAMES.get(family) if family else None,
            "tier": tier,
            "tiers_total": tiers_total,
            "next_target": next_target,
        })
    return result


def check_achievements(db: Session, user: User):
    """Проверяет и выдаёт достижения пользователю после действия (по прогрессу)."""
    try:
        get_achievement_progress(db, user)
    except Exception:
        return


# ---------- Wave 4: друзья, группы, доступ к задачам ----------
def get_friend_link_between(db: Session, a_id: int, b_id: int):
    return db.query(FriendLink).filter(
        ((FriendLink.from_id == a_id) & (FriendLink.to_id == b_id)) |
        ((FriendLink.from_id == b_id) & (FriendLink.to_id == a_id))
    ).order_by(desc(FriendLink.id)).first()


def are_friends(db: Session, a_id: int, b_id: int) -> bool:
    if a_id == b_id:
        return True
    link = get_friend_link_between(db, a_id, b_id)
    return bool(link and link.status == "accepted")


def friend_access_level(db: Session, owner_id: int, viewer_id: int) -> int:
    """Сколько видит viewer_id из данных владельца: 0 ничего (не друзья), 1 рейтинг, 2 +профиль, 3 +личные задачи."""
    if owner_id == viewer_id:
        return 3
    if not are_friends(db, owner_id, viewer_id):
        return 0
    fa = db.query(FriendAccess).filter(FriendAccess.from_id == owner_id, FriendAccess.to_id == viewer_id).first()
    return fa.level if fa else 1


def set_friend_access(db: Session, owner_id: int, friend_id: int, level: int):
    fa = db.query(FriendAccess).filter(FriendAccess.from_id == owner_id, FriendAccess.to_id == friend_id).first()
    if fa:
        fa.level = level
    else:
        db.add(FriendAccess(from_id=owner_id, to_id=friend_id, level=level))
    db.commit()


def ensure_friend_access_rows(db: Session, a_id: int, b_id: int, level: int = 1):
    for owner, friend in ((a_id, b_id), (b_id, a_id)):
        if not db.query(FriendAccess).filter(FriendAccess.from_id == owner, FriendAccess.to_id == friend).first():
            db.add(FriendAccess(from_id=owner, to_id=friend, level=level))
    db.commit()


def make_accepted_friendship(db: Session, from_id: int, to_id: int, access_level: int = 1):
    """Создаёт принятую заявку (если ещё нет) и строки доступа в обе стороны."""
    link = get_friend_link_between(db, from_id, to_id)
    if not link:
        link = FriendLink(from_id=from_id, to_id=to_id, status="accepted", responded_at=datetime.utcnow())
        db.add(link)
        db.commit()
    elif link.status != "accepted":
        link.status = "accepted"
        link.responded_at = datetime.utcnow()
        db.add(link)
        db.commit()
    ensure_friend_access_rows(db, from_id, to_id, level=access_level)
    return link


def list_friends(db: Session, user_id: int):
    """Принятые друзья: (друг-User, FriendLink, мой уровень доступа к нему)."""
    out = []
    links = db.query(FriendLink).filter(
        FriendLink.status == "accepted",
        ((FriendLink.from_id == user_id) | (FriendLink.to_id == user_id)),
    ).all()
    for link in links:
        fid = link.to_id if link.from_id == user_id else link.from_id
        friend = db.query(User).filter(User.id == fid).first()
        if friend:
            out.append((friend, link, friend_access_level(db, user_id, fid)))
    return out


# ---------- Wave 4: группы ----------
def is_group_member(db: Session, group_id: int, user_id: int) -> bool:
    if not group_id:
        return False
    return db.query(GroupMember).filter(GroupMember.group_id == group_id, GroupMember.user_id == user_id).first() is not None


def get_group_member_ids(db: Session, group_id: int):
    return [m.user_id for m in db.query(GroupMember).filter(GroupMember.group_id == group_id).all()]


def user_can_view_task(db: Session, task, user_id: int) -> bool:
    if task is None:
        return False
    if task.author_id == user_id:
        return True
    if task.group_id:
        return is_group_member(db, task.group_id, user_id)
    vis = task.visibility.value if hasattr(task.visibility, "value") else str(task.visibility)
    if vis == "public":
        return True
    # личная задача: видят друзья автора с уровнем доступа 3
    return friend_access_level(db, task.author_id, user_id) >= 3


# ---------- Wave 4: еженедельные квесты ----------
WEEKLY_QUEST_CATALOG = [
    ("week_sub_2", "Сдача недели", "Сдать 2 задачи на этой неделе", "✅", "subs_done_week", 2, 100),
    ("week_sub_5", "Марафонец недели", "Сдать 5 задач на этой неделе", "🏃", "subs_done_week", 5, 250),
    ("week_create_1", "Автор недели", "Создать 1 задачу на этой неделе", "✍️", "tasks_created_week", 1, 50),
    ("week_approve_3", "Поддержка недели", "Одобрить 3 чужие задачи на этой неделе", "🤝", "approvals_week", 3, 75),
    ("week_box_2", "Открыватель недели", "Открыть 2 коробки на этой неделе", "🎁", "boxes_week", 2, 100),
    ("week_defense_1", "Защитник недели", "Пройти защиту на этой неделе", "🛡️", "defense_week", 1, 150),
    ("week_review_2", "Рецензент недели", "Сделать 2 живых ревью на этой неделе", "🧐", "reviews_week", 2, 100),
    ("week_simple_2", "Простой ритм", "Сдать 2 простые задачи на этой неделе", "🧾", "simple_done_week", 2, 80),
]


def current_week_key(now=None):
    now = now or datetime.utcnow()
    monday = now.date() - timedelta(days=now.weekday())
    return monday.isoformat(), datetime.combine(monday, datetime.min.time())


def weekly_quest_stats(db: Session, user: User, week_start: datetime) -> dict:
    done_subs = db.query(Submission).filter(
        Submission.user_id == user.id, Submission.status == SubmissionStatus.DONE,
        Submission.checked_at >= week_start,
    ).all()
    simple_done = 0
    defense_week = 0
    for s in done_subs:
        t = db.query(Task).filter(Task.id == s.task_id).first()
        if t and t.task_type == "simple":
            simple_done += 1
        if (s.defense_status or "") == "passed":
            passed_at = getattr(s, "defense_passed_at", None) or s.checked_at
            if passed_at and passed_at >= week_start:
                defense_week += 1
    from sqlalchemy import and_ as _and
    return {
        "subs_done_week": len(done_subs),
        "simple_done_week": simple_done,
        "defense_week": defense_week,
        "tasks_created_week": db.query(Task).filter(Task.author_id == user.id, Task.created_at >= week_start).count(),
        "approvals_week": (
            db.query(TaskApproval).join(Task, TaskApproval.task_id == Task.id)
            .filter(TaskApproval.user_id == user.id, TaskApproval.agreed == True, Task.author_id != user.id, TaskApproval.created_at >= week_start)  # noqa: E712
            .count()
        ),
        "boxes_week": db.query(UserBox).filter(UserBox.user_id == user.id, UserBox.is_opened == True, UserBox.opened_at >= week_start).count(),  # noqa: E712
        "reviews_week": db.query(Review).filter(Review.reviewer_id == user.id, Review.created_at >= week_start).count(),
    }


def weekly_quests_for_week(week_key: str):
    """3 квеста недели одинаковых для всех: детерминированно по номеру недели."""
    monday = datetime.fromisoformat(week_key).date()
    week_no = monday.isocalendar()[1] + monday.year * 53
    n = len(WEEKLY_QUEST_CATALOG)
    idxs = []
    i = week_no % n
    for step in (0, 3, 5):
        j = (i + step) % n
        if j not in idxs:
            idxs.append(j)
    k = 0
    while len(idxs) < 3:
        j = (i + k) % n
        if j not in idxs:
            idxs.append(j)
        k += 1
    return [WEEKLY_QUEST_CATALOG[j] for j in idxs[:3]]


def get_weekly_quests(db: Session, user: User) -> List[dict]:
    week_key, week_start = current_week_key()
    stats = weekly_quest_stats(db, user, week_start)
    claims = {c.quest_code for c in db.query(WeeklyQuestClaim).filter(WeeklyQuestClaim.user_id == user.id, WeeklyQuestClaim.week_key == week_key).all()}
    out = []
    for code, title, desc, icon, stat_key, target, reward in weekly_quests_for_week(week_key):
        current = int(stats.get(stat_key, 0) or 0)
        out.append({
            "code": code, "title": title, "description": desc, "icon": icon,
            "target": target, "current": current,
            "percent": min(100, int(current * 100 / target)) if target else 0,
            "completed": current >= target, "reward_coins": reward,
            "claimed": code in claims,
        })
    return out


# ---------- Wave 4: версии промптов ----------
PROMPT_TYPES = ["task_creation", "submission_check", "defense_generate", "defense_evaluate"]


def default_prompt_texts() -> dict:
    from app.config import settings
    from app.llm import DEFAULT_TASK_CREATION_PROMPT, DEFAULT_DEFENSE_GENERATE_PROMPT, DEFAULT_DEFENSE_EVALUATE_PROMPT
    return {
        "task_creation": DEFAULT_TASK_CREATION_PROMPT,
        "submission_check": settings.SYSTEM_PROMPT,
        "defense_generate": DEFAULT_DEFENSE_GENERATE_PROMPT,
        "defense_evaluate": DEFAULT_DEFENSE_EVALUATE_PROMPT,
    }


def sync_prompt_versions(db: Session):
    """Сидит v1 глобальных версий из текущих хардкод-промптов (created_by=None = одобрена по умолчанию)."""
    texts = default_prompt_texts()
    for ptype in PROMPT_TYPES:
        exists = db.query(PromptVersion).filter(
            PromptVersion.prompt_type == ptype, PromptVersion.group_id == None,  # noqa: E711
        ).first()
        if not exists:
            db.add(PromptVersion(prompt_type=ptype, group_id=None, version_number=1, text=texts[ptype], created_by_id=None))
    db.flush()


def prompt_electorate_ids(db: Session, pv) -> List[int]:
    if pv.group_id:
        return get_group_member_ids(db, pv.group_id)
    return [u.id for u in db.query(User.id).all()]


def prompt_vote_counts(db: Session, pv):
    electorate = set(prompt_electorate_ids(db, pv))
    votes = [v for v in db.query(PromptVote).filter(PromptVote.prompt_version_id == pv.id).all() if v.user_id in electorate]
    yes = sum(1 for v in votes if v.choice == "yes")
    return yes, len(votes) - yes


def is_prompt_approved(db: Session, pv) -> bool:
    if pv is None:
        return False
    if pv.created_by_id is None:
        return True  # сидовая v1
    electorate = prompt_electorate_ids(db, pv)
    if not electorate:
        return False
    yes, _no = prompt_vote_counts(db, pv)
    return yes > len(electorate) / 2


def latest_approved_prompt(db: Session, prompt_type: str, group_id: int = None):
    sync_prompt_versions(db)
    scopes = []
    if group_id:
        scopes.append(group_id)
    scopes.append(None)
    for scope in scopes:
        rows = db.query(PromptVersion).filter(
            PromptVersion.prompt_type == prompt_type,
            PromptVersion.group_id == scope,  # noqa: E711 (None работает как IS NULL в SQLAlchemy)
        ).order_by(desc(PromptVersion.version_number)).all()
        for pv in rows:
            if is_prompt_approved(db, pv):
                return pv
    return None


def get_prompt_text(db: Session, prompt_type: str, group_id: int = None, version_id: int = None):
    """Текст промпта: явная версия задачи -> последняя одобренная (группа -> глобальная) -> хардкод."""
    if version_id:
        pv = db.query(PromptVersion).filter(PromptVersion.id == version_id).first()
        # Явная версия принимается только если: тот же тип, одобрена большинством,
        # и её контур совместим (глобальная или именно эта группа). Иначе — fallback ниже.
        if pv and pv.prompt_type == prompt_type and (pv.group_id is None or pv.group_id == group_id) and is_prompt_approved(db, pv):
            return pv.text, pv.id
    pv = latest_approved_prompt(db, prompt_type, group_id)
    if pv:
        return pv.text, pv.id
    return default_prompt_texts().get(prompt_type, ""), None


def maybe_check_team_bonus(db: Session, subtask_id: int):
    """Если все подзадачи командной задачи зачтены — командный бонус каждому участнику (один раз, атомарно)."""
    sub_task = db.query(Task).filter(Task.id == subtask_id).first()
    if not sub_task or not sub_task.parent_task_id:
        return
    parent = db.query(Task).filter(Task.id == sub_task.parent_task_id).first()
    if not parent:
        return
    children = db.query(Task).filter(Task.parent_task_id == parent.id).all()
    if not children:
        return
    contributors = set()
    for ch in children:
        done_subs = db.query(Submission).filter(
            Submission.task_id == ch.id, Submission.status == SubmissionStatus.DONE,
            Submission.final_score > 0,
        ).all()
        if not done_subs:
            return
        for ds in done_subs:
            if ds.user_id != parent.author_id:  # автор родительской задачи командный бонус не получает
                contributors.add(ds.user_id)
    marker = f"Командный бонус за задачу #{parent.id}"
    if db.query(Transaction).filter(Transaction.type == "team_bonus", Transaction.description == marker).first():
        return
    users = [u for uid in contributors if (u := db.query(User).filter(User.id == uid).first())]
    # Одна транзакция на всех: либо выплачиваем всем, либо никому (без частичных выплат)
    for u in users:
        u.current_season_rating = (u.current_season_rating or 0) + 5
        u.coins = (u.coins or 0) + 20
        db.add(u)
        db.add(Transaction(user_id=u.id, amount=20, type="team_bonus", description=marker))
        db.add(Transaction(user_id=u.id, amount=5, type="rating_bonus", description=marker))
    db.commit()
    for u in users:
        create_notification(db, u.id, "team_bonus", f"Командный бонус за задачу «{parent.title}»: +5 рейтинга и +20 монет",
                            "Все подзадачи командной задачи зачтены — спасибо за командную работу!", f"/tasks/{parent.id}")
    db.commit()


# ---------- Shop / Items ----------
def get_items(db: Session) -> List[Item]:
    return db.query(Item).all()


def get_item(db: Session, item_id: int) -> Optional[Item]:
    return db.query(Item).filter(Item.id == item_id).first()


def buy_item(db: Session, user: User, item_id: int) -> Optional[UserItem]:
    item = get_item(db, item_id)
    if not item or item.cost_coins <= 0:
        return None
    if user.coins < item.cost_coins:
        return None
    user.coins -= item.cost_coins
    tx = Transaction(user_id=user.id, amount=-item.cost_coins, type="shop", description=f"Покупка предмета: {item.name}")
    db.add(tx)
    db.add(user)
    user_item = UserItem(user_id=user.id, item_id=item_id)
    db.add(user_item)
    db.commit()
    db.refresh(user_item)
    return user_item


def get_user_items(db: Session, user_id: int) -> List[UserItem]:
    return db.query(UserItem).options(joinedload(UserItem.item)).filter(UserItem.user_id == user_id).all()


def buy_box(db: Session, user: User, box_id: int) -> Optional[UserBox]:
    """Покупка коробки в инвентарь (не открывается сразу)."""
    box = get_box_by_id(db, box_id)
    if not box:
        return None
    if user.coins < box.cost_coins:
        return None
    cost = box.cost_coins or 0
    user.coins -= cost
    if cost:
        tx = Transaction(user_id=user.id, amount=-cost, type="box", description=f"Покупка коробки: {box.name}")
        db.add(tx)
    db.add(user)
    user_box = UserBox(user_id=user.id, box_id=box_id, item_id=None, is_opened=False)  # не открыта
    db.add(user_box)
    db.commit()
    db.refresh(user_box)
    return user_box


def get_box_by_id(db: Session, box_id: int) -> Optional[Box]:
    return db.query(Box).filter(Box.id == box_id).first()


REAL_CURRENCIES = {"chocolates", "kozinaki", "cocoa"}


def open_user_box(db: Session, user: User, user_box_id: int) -> Optional[UserBox]:
    """Открытие конкретной коробки из хранилища.

    Стоимость коробки уже оплачена при покупке в магазине (buy_box) —
    при открытии монеты повторно НЕ списываются.
    Выигрыш: монеты / реальная валюта / предмет во владения / вложенная коробка.
    """
    user_box = db.query(UserBox).filter(
        UserBox.id == user_box_id, UserBox.user_id == user.id, UserBox.is_opened == False  # noqa: E712
    ).first()
    if not user_box:
        return None

    box = db.query(Box).filter(Box.id == user_box.box_id).first()
    if not box:
        return None

    box_items = db.query(BoxItem).filter(BoxItem.box_id == box.id).all()
    if not box_items:
        return None

    import random
    roll = random.random() * 100
    cumulative = 0
    selected = None
    for bi in box_items:
        cumulative += bi.probability
        if roll <= cumulative:
            selected = bi
            break
    if not selected:
        selected = box_items[-1]

    user_box.won_coins = None
    user_box.won_currency_code = None
    user_box.won_currency_amount = None
    user_box.won_box_id = None
    user_box.item_id = None

    if selected.contained_box_id:
        # Выпала вложенная коробка — строка становится коробкой следующего уровня и остаётся неоткрытой
        nested_box = db.query(Box).filter(Box.id == selected.contained_box_id).first()
        if nested_box:
            user_box.won_box_id = nested_box.id
            user_box.box_id = nested_box.id
            user_box.is_opened = False
    elif selected.coins_amount:
        user.coins += int(selected.coins_amount)
        db.add(user)
        db.add(Transaction(user_id=user.id, amount=int(selected.coins_amount), type="box_win", description=f"Выигрыш монет из коробки: {box.name}"))
        user_box.won_coins = int(selected.coins_amount)
        user_box.is_opened = True
    elif selected.currency_code in REAL_CURRENCIES and selected.currency_amount:
        setattr(user, selected.currency_code, (getattr(user, selected.currency_code) or 0) + int(selected.currency_amount))
        db.add(user)
        db.add(Transaction(user_id=user.id, amount=int(selected.currency_amount), type="box_win", description=f"Выигрыш {selected.currency_code} из коробки: {box.name}"))
        user_box.won_currency_code = selected.currency_code
        user_box.won_currency_amount = int(selected.currency_amount)
        user_box.is_opened = True
    elif selected.item_id:
        # Предмет реально попадает во владения пользователя
        new_item = UserItem(user_id=user.id, item_id=selected.item_id)
        db.add(new_item)
        user_box.item_id = selected.item_id
        user_box.is_opened = True
    else:
        user_box.is_opened = True

    if user_box.is_opened:
        user_box.opened_at = datetime.utcnow()
    db.commit()
    db.refresh(user_box)
    return user_box


def get_user_unopened_boxes(db: Session, user_id: int) -> List[UserBox]:
    """Непротектированные коробки пользователя (item_id IS NULL)."""
    return (
        db.query(UserBox)
        .options(joinedload(UserBox.box))
        .filter(UserBox.user_id == user_id, UserBox.is_opened == False)  # noqa: E712
        .order_by(UserBox.id.desc())
        .all()
    )


PASSIVE_ITEM_CODES = {"boost_1x2_1d", "shield_deadline", "second_chance"}


def use_item(db: Session, user_id: int, user_item_id: int, target_type: str = None, target_id: int = None) -> Optional[UserItem]:
    """Использование предмета.

    - deadline_extend: применяется к задаче (target_type='task'), дедлайн +7 дней;
    - strike_freeze_1d / strike_freeze_3d: заморозка стрика на 1/3 дня;
    - пассивные (boost/shield/second_chance) и косметика вручную не активируются —
      они срабатывают при следующей проверке / отображаются в профиле.
    """
    user_item = (
        db.query(UserItem)
        .options(joinedload(UserItem.item))
        .filter(UserItem.id == user_item_id, UserItem.user_id == user_id)
        .first()
    )
    if not user_item or not user_item.is_active:
        return None
    code = user_item.item.code if user_item.item else None
    user = db.query(User).filter(User.id == user_id).first()

    if code in PASSIVE_ITEM_CODES:
        raise ValueError("Этот предмет срабатывает автоматически при следующей проверке отправленного отчёта")
    if user_item.item and user_item.item.type == ItemType.COSMETIC:
        raise ValueError("Косметический предмет уже активен в профиле и не требует активации")

    if code == "deadline_extend":
        if target_type != "task" or not target_id:
            raise ValueError("Для переноса дедлайна выберите задачу")
        task = db.query(Task).filter(Task.id == target_id).first()
        if not task:
            raise ValueError("Задача не найдена")
        if task.visibility == TaskVisibility.PERSONAL and task.author_id != user_id:
            raise ValueError("Нельзя переносить дедлайн чужой личной задачи")
        now = datetime.utcnow()
        base = task.deadline if task.deadline and task.deadline > now else now
        task.deadline = base + timedelta(days=7)
        db.add(task)
        db.flush()
        record_task_revision(db, task, user_id, summary="Перенос дедлайна (+7 дней)")
    elif code and code.startswith("strike_freeze"):
        days = 3 if code.endswith("_3d") else 1
        from datetime import date as _date
        today = _date.today()
        current = None
        if user and user.streak_frozen_until:
            try:
                current = _date.fromisoformat(user.streak_frozen_until)
            except ValueError:
                current = None
        start = max(today, current) if current else today
        frozen_until = start + timedelta(days=days)
        if user:
            user.streak_frozen_until = frozen_until.isoformat()
            db.add(user)
    else:
        raise ValueError("Этот предмет нельзя использовать вручную")

    user_item.is_active = False
    user_item.used_at = datetime.utcnow()
    db.add(user_item)
    db.commit()
    db.refresh(user_item)
    return user_item


# ---------- Реальная валюта (шоколадки / козинаки / какао) ----------
REAL_CURRENCY_PRICES = {"chocolates": 500, "kozinaki": 400, "cocoa": 300}
REAL_CURRENCY_LABELS = {"chocolates": "шоколадка", "kozinaki": "козинак", "cocoa": "какао"}


def buy_real_currency(db: Session, user: User, currency: str, amount: int) -> Optional[User]:
    if currency not in REAL_CURRENCY_PRICES or not amount or amount <= 0 or amount > 100:
        return None
    cost = REAL_CURRENCY_PRICES[currency] * amount
    if user.coins < cost:
        return None
    user.coins -= cost
    setattr(user, currency, (getattr(user, currency) or 0) + amount)
    db.add(user)
    db.add(Transaction(user_id=user.id, amount=-cost, type="real_currency_buy", description=f"Покупка {REAL_CURRENCY_LABELS.get(currency, currency)} x{amount} за монеты"))
    db.commit()
    db.refresh(user)
    return user


def _needed_confirmations(db: Session, owner_id: int) -> int:
    others = db.query(User).filter(User.id != owner_id).count()
    return 2 if others >= 2 else 1


def create_redemption(db: Session, user: User, currency: str, amount: int) -> Optional[RedemptionRequest]:
    if currency not in REAL_CURRENCIES or not amount or amount <= 0 or amount > 100:
        return None
    if (getattr(user, currency) or 0) < amount:
        return None
    existing = (
        db.query(RedemptionRequest)
        .filter(RedemptionRequest.user_id == user.id, RedemptionRequest.currency == currency, RedemptionRequest.status == "pending")
        .first()
    )
    if existing:
        return existing
    req = RedemptionRequest(
        user_id=user.id,
        currency=currency,
        amount=amount,
        status="pending",
        needed_confirmations=_needed_confirmations(db, user.id),
    )
    db.add(req)
    db.commit()
    db.refresh(req)
    return req


def confirm_redemption(db: Session, confirmer: User, redemption_id: int) -> Optional[RedemptionRequest]:
    req = db.query(RedemptionRequest).filter(RedemptionRequest.id == redemption_id).first()
    if not req or req.status != "pending":
        raise ValueError("Заявка не найдена или уже обработана")
    if req.user_id == confirmer.id:
        raise ValueError("Нельзя подтверждать собственную покупку")
    existing = (
        db.query(RedemptionConfirmation)
        .filter(RedemptionConfirmation.redemption_id == redemption_id, RedemptionConfirmation.user_id == confirmer.id)
        .first()
    )
    if existing:
        return req
    db.add(RedemptionConfirmation(redemption_id=redemption_id, user_id=confirmer.id))
    db.flush()
    count = db.query(RedemptionConfirmation).filter(RedemptionConfirmation.redemption_id == redemption_id).count()
    if count >= req.needed_confirmations:
        owner = db.query(User).filter(User.id == req.user_id).first()
        if not owner or (getattr(owner, req.currency) or 0) < req.amount:
            req.status = "failed"
            db.add(req)
            db.commit()
            raise ValueError("У владельца недостаточно валюты для списания")
        setattr(owner, req.currency, getattr(owner, req.currency) - req.amount)
        db.add(owner)
        db.add(Transaction(user_id=owner.id, amount=-req.amount, type="real_currency_redeem", description=f"Списание {req.currency} x{req.amount} после покупки друзьями в реале"))
        req.status = "completed"
        req.completed_at = datetime.utcnow()
        db.add(req)
    db.commit()
    db.refresh(req)
    return req


def cancel_redemption(db: Session, user: User, redemption_id: int) -> Optional[RedemptionRequest]:
    req = db.query(RedemptionRequest).filter(RedemptionRequest.id == redemption_id, RedemptionRequest.user_id == user.id).first()
    if not req or req.status != "pending":
        return None
    req.status = "cancelled"
    db.add(req)
    db.commit()
    db.refresh(req)
    return req


def get_my_redemptions(db: Session, user_id: int) -> List[RedemptionRequest]:
    return (
        db.query(RedemptionRequest)
        .options(joinedload(RedemptionRequest.user), joinedload(RedemptionRequest.confirmations).joinedload(RedemptionConfirmation.user))
        .filter(RedemptionRequest.user_id == user_id)
        .order_by(desc(RedemptionRequest.created_at))
        .all()
    )


def get_pending_redemptions_for_others(db: Session, user_id: int) -> List[RedemptionRequest]:
    return (
        db.query(RedemptionRequest)
        .options(joinedload(RedemptionRequest.user), joinedload(RedemptionRequest.confirmations).joinedload(RedemptionConfirmation.user))
        .filter(RedemptionRequest.user_id != user_id, RedemptionRequest.status == "pending")
        .order_by(desc(RedemptionRequest.created_at))
        .all()
    )


# ---------- Boxes ----------
def get_boxes(db: Session) -> List[Box]:
    return db.query(Box).options(selectinload(Box.box_items)).all()


def open_box(db: Session, user: User, box_id: int) -> Optional[UserBox]:
    box = db.query(Box).filter(Box.id == box_id).first()
    if not box:
        return None
    if user.coins < box.cost_coins:
        return None
    # выбираем предмет по вероятности
    box_items = db.query(BoxItem).filter(BoxItem.box_id == box_id).all()
    if not box_items:
        return None
    import random
    roll = random.random() * 100
    cumulative = 0
    selected_item = None
    for bi in box_items:
        cumulative += bi.probability
        if roll <= cumulative:
            selected_item = bi.item
            break
    if not selected_item:
        selected_item = box_items[-1].item

    user.coins -= box.cost_coins
    tx = Transaction(user_id=user.id, amount=-box.cost_coins, type="box", description=f"Открытие коробки: {box.name}")
    db.add(tx)
    db.add(user)

    user_box = UserBox(user_id=user.id, box_id=box_id, item_id=selected_item.id)
    db.add(user_box)
    db.commit()
    db.refresh(user_box)
    return user_box


def get_user_boxes(db: Session, user_id: int) -> List[UserBox]:
    return db.query(UserBox).options(joinedload(UserBox.box), joinedload(UserBox.item)).filter(UserBox.user_id == user_id).order_by(desc(UserBox.opened_at)).all()


# ---------- Deadline ----------
def get_user_deadline_extensions_count(db: Session, user_id: int, period_start: datetime, period_end: datetime) -> int:
    return db.query(DeadlineExtension).filter(
        DeadlineExtension.user_id == user_id,
        DeadlineExtension.created_at.between(period_start, period_end),
    ).count()


def create_deadline_extension(db: Session, user: User, task_id: int, cost_coins: int, new_deadline: datetime) -> Optional[DeadlineExtension]:
    if user.coins < cost_coins:
        return None
    user.coins -= cost_coins
    tx = Transaction(user_id=user.id, amount=-cost_coins, type="deadline_penalty", description=f"Перенос дедлайна задачи {task_id}")
    db.add(tx)
    db.add(user)

    task = db.query(Task).filter(Task.id == task_id).first()
    if task:
        task.deadline = new_deadline
        db.add(task)

    ext = DeadlineExtension(
        task_id=task_id,
        user_id=user.id,
        cost_coins=cost_coins,
        new_deadline=new_deadline,
    )
    db.add(ext)
    db.commit()
    if task:
        record_task_revision(db, task, user.id, summary="Перенос дедлайна (+7 дней)")
    db.refresh(ext)
    return ext


# ---------- LLM Logs ----------
def create_llm_log(
    db: Session,
    user_id: int,
    prompt: str,
    response: str = None,
    prompt_version: int = 1,
    model: str = "nemotron",
    score: int = None,
    submission_id: int = None,
    kind: str = "submission_check",
    task_id: int = None,
) -> LLMLog:
    log = LLMLog(
        submission_id=submission_id,
        user_id=user_id,
        prompt=prompt,
        response=response,
        prompt_version=prompt_version,
        model=model,
        score=score,
        kind=kind,
        task_id=task_id,
    )
    db.add(log)
    db.commit()
    db.refresh(log)
    return log


def get_llm_logs(db: Session, skip: int = 0, limit: int = 100, kind: str = None, user_id: int = None, q: str = None) -> List[LLMLog]:
    query = db.query(LLMLog).options(joinedload(LLMLog.user))
    if kind:
        query = query.filter(LLMLog.kind == kind)
    if user_id:
        query = query.filter(LLMLog.user_id == user_id)
    if q:
        like = f"%{q}%"
        query = query.filter((LLMLog.kind != "task_creation") &
                             (LLMLog.prompt.like(like) | LLMLog.response.like(like)))
    return query.order_by(desc(LLMLog.created_at)).offset(skip).limit(limit).all()


# ---------- Notifications ----------

def create_notification(db: Session, user_id: int, type_: str, title: str, body: str = None, link: str = None):
    n = Notification(user_id=user_id, type=type_, title=title, body=body, link=link)
    db.add(n)
    db.flush()
    return n


def notify_all_except(db: Session, except_user_id: int, type_: str, title: str, body: str = None, link: str = None):
    recipients = db.query(User).filter(User.id != except_user_id).all()
    for u in recipients:
        db.add(Notification(user_id=u.id, type=type_, title=title, body=body, link=link))
    db.flush()
    return recipients


# ---------- Real currency ----------
def award_top1_daily(db: Session, user: User):
    user.chocolates += 1
    user.kozinaki += 1
    db.add(user)
    db.commit()
    db.refresh(user)
