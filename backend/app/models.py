import enum
from datetime import datetime
from typing import Optional, List

from sqlalchemy import (
    Column, Integer, String, Text, DateTime, ForeignKey,
    Float, Boolean, Enum, Table, JSON, UniqueConstraint, Index
)
from sqlalchemy.orm import relationship, declarative_base

from app.database import Base


class TaskVisibility(str, enum.Enum):
    PERSONAL = "personal"
    PUBLIC = "public"


class SubmissionStatus(str, enum.Enum):
    PENDING_SERVER = "pending_server"   # валидация сервером
    PENDING_LLM = "pending_llm"         # проверяет LLM
    DONE = "done"                       # проверено
    ERROR = "error"                     # ошибка


class ItemType(str, enum.Enum):
    COSMETIC = "cosmetic"       # аватарка, рамка, титул, тема
    BOOST = "boost"             # бустер к баллам
    STRIKE_FREEZE = "strike_freeze"  # заморозка стрика
    DEADLINE_EXTEND = "deadline_extend"  # перенос дедлайна
    SHIELD = "shield"           # щит дедлайна: S_ddl = 100 на следующей проверке
    SECOND_CHANCE = "second_chance"  # вторая попытка при K_match < 0.6
    OTHER = "other"


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String(64), unique=True, index=True, nullable=False)
    hashed_password = Column(String(255), nullable=False)
    avatar = Column(String(255), nullable=True)
    coins = Column(Integer, default=0)
    chocolates = Column(Integer, default=0)
    kozinaki = Column(Integer, default=0)
    cocoa = Column(Integer, default=0)
    current_season_rating = Column(Integer, default=0)
    streak = Column(Integer, default=0)
    last_submission_date = Column(String(10), nullable=True)  # YYYY-MM-DD
    streak_frozen_until = Column(String(10), nullable=True)   # YYYY-MM-DD
    is_active = Column(Boolean, default=True)
    is_invited = Column(Boolean, default=False)  # приглашён по ссылке
    invited_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)  # кто пригласил
    created_at = Column(DateTime, default=datetime.utcnow)

    tasks = relationship("Task", back_populates="author")
    submissions = relationship("Submission", back_populates="user")
    approvals = relationship("TaskApproval", back_populates="user")
    user_achievements = relationship("UserAchievement", back_populates="user")
    user_items = relationship("UserItem", back_populates="user")
    user_boxes = relationship("UserBox", back_populates="user")
    transactions = relationship("Transaction", back_populates="user")
    deadline_extensions = relationship("DeadlineExtension", back_populates="user")
    invitations_created = relationship("Invitation", foreign_keys="[Invitation.created_by_id]", back_populates="created_by")
    invitations_used = relationship("Invitation", foreign_keys="[Invitation.used_by_id]", back_populates="used_by")
    redemption_requests = relationship("RedemptionRequest", back_populates="user")
    redemption_confirmations = relationship("RedemptionConfirmation", back_populates="user")
    notifications = relationship("Notification", back_populates="user")
    season_votes = relationship("SeasonVote", back_populates="user")


class Subject(Base):
    __tablename__ = "subjects"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    code = Column(String(64), unique=True, nullable=True, index=True)
    color = Column(String(20), default="blue")
    created_by_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)

    created_by = relationship("User")
    tasks = relationship("Task", back_populates="subject")


class Direction(Base):
    __tablename__ = "directions"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    code = Column(String(64), unique=True, nullable=True, index=True)
    created_by_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)

    created_by = relationship("User")
    tasks = relationship("Task", back_populates="direction")


class Task(Base):
    __tablename__ = "tasks"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(String(200), nullable=False)
    description = Column(Text, nullable=False)
    criteria = Column(Text, nullable=False)
    deadline = Column(DateTime, nullable=True)
    visibility = Column(Enum(TaskVisibility), default=TaskVisibility.PERSONAL)
    criteria_approved = Column(Boolean, default=False)
    is_locked = Column(Boolean, default=False)  # после первой сдачи read-only
    d = Column(Integer, nullable=True)          # сложность объёма работы (1-10), определяется LLM
    k_hard = Column(Float, default=1.0)         # коэффициент сложности, задаёт LLM
    subject_id = Column(Integer, ForeignKey("subjects.id"), nullable=True)  # предмет
    direction_id = Column(Integer, ForeignKey("directions.id"), nullable=True)  # направление
    links = Column(JSON, nullable=True, default=list)  # [{title, url}] — ссылки из формы создания/редактирования
    task_type = Column(String(20), default="normal", nullable=False)  # normal | simple | defense
    group_id = Column(Integer, ForeignKey("groups.id"), nullable=True)  # группа: видимость через группу (visibility хранится personal)
    parent_task_id = Column(Integer, ForeignKey("tasks.id"), nullable=True)  # подзадача командной задачи
    dependency_ids = Column(JSON, nullable=True)
    is_team = Column(Boolean, default=False, nullable=False)  # командная родительская задача
    prompt_version_ids = Column(JSON, nullable=True, default=dict)  # {"task_creation": id, "submission_check": id, ...}
    group = relationship("Group")
    parent_task = relationship("Task", remote_side="Task.id")
    revisions = relationship("TaskRevision", back_populates="task", cascade="all, delete-orphan", order_by="TaskRevision.version_number")

    # Файлы в хранилище
    task_file_path = Column(String(500), nullable=True)      # файл с заданием
    criteria_file_path = Column(String(500), nullable=True)  # файл с критериями
    description_file_path = Column(String(500), nullable=True)  # файл с описанием

    # Одобрение задачи
    is_approved = Column(Boolean, default=False)  # задача одобрена enough пользователями
    approvals_count = Column(Integer, default=0)  # сколько пользователей одобрили
    approvals_needed = Column(Integer, default=1)  # сколько нужно одобрений (1 для personal, 3 для public)

    author_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    author = relationship("User", back_populates="tasks")

    submissions = relationship("Submission", back_populates="task")
    approvals = relationship("TaskApproval", back_populates="task")
    subject = relationship("Subject", back_populates="tasks")
    direction = relationship("Direction", back_populates="tasks")

    @property
    def author_username(self):
        return self.author.username if self.author else None

    @property
    def subject_name(self):
        return self.subject.name if self.subject else None

    @property
    def direction_name(self):
        return self.direction.name if self.direction else None

    @staticmethod
    def _original_file_name(path):
        if not path:
            return None
        import os
        base = os.path.basename(path)
        # our save adds "<timestamp>_" prefix
        parts = base.split("_", 1)
        return parts[1] if len(parts) == 2 and parts[0].isdigit() else base

    @property
    def task_file_name(self):
        return self._original_file_name(self.task_file_path)

    @property
    def criteria_file_name(self):
        return self._original_file_name(self.criteria_file_path)

    @property
    def description_file_name(self):
        return self._original_file_name(self.description_file_path)

    @property
    def can_submit(self) -> bool:
        """Можно ли сдавать отчёт по задаче"""
        if self.is_locked:
            return False
        if self.visibility == TaskVisibility.PERSONAL:
            return self.is_approved
        return self.is_approved

    @property
    def submit_status_text(self) -> str:
        if self.is_locked:
            return "Заблокирована (уже сдано)"
        if self.visibility == TaskVisibility.PERSONAL:
            return "Можно сдавать отчёт" if self.is_approved else "Не одобрена"
        return "Можно сдавать отчёт" if self.is_approved else "Не одобрена"

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class Project(Base):
    __tablename__ = "projects"

    id = Column(String(36), primary_key=True)
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    group_id = Column(Integer, ForeignKey("groups.id", ondelete="SET NULL"), nullable=True, index=True)
    title = Column(String(200), nullable=False)
    description = Column(Text, nullable=False)
    criteria = Column(Text, nullable=False)
    workspace = Column(String(64), nullable=False)
    model = Column(String(160), nullable=False)
    mode = Column(String(12), nullable=False)
    binding = Column(String(64), nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)


class ProjectJob(Base):
    __tablename__ = "project_jobs"

    id = Column(Integer, primary_key=True)
    project_id = Column(String(36), ForeignKey("projects.id"), nullable=False, index=True)
    workspace = Column(String(64), nullable=False)
    session_id = Column(String(36), nullable=False)
    provider_session_id = Column(String(128), nullable=True)
    status = Column(String(20), nullable=False, index=True)
    requested = Column(String(12), nullable=True)
    progress = Column(Integer, nullable=False, default=0)
    events = Column(JSON, nullable=False, default=list)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)
    finished_at = Column(DateTime, nullable=True)


Index("uq_project_jobs_active_project", ProjectJob.project_id, unique=True,
      sqlite_where=ProjectJob.status.in_(("queued", "running")))
Index("uq_project_jobs_active_workspace", ProjectJob.workspace, unique=True,
      sqlite_where=ProjectJob.status.in_(("queued", "running")))
Index("uq_project_real_workspace", Project.workspace, unique=True, sqlite_where=Project.mode == "opencode")


class TaskApproval(Base):
    __tablename__ = "task_approvals"

    id = Column(Integer, primary_key=True, index=True)
    task_id = Column(Integer, ForeignKey("tasks.id"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    agreed = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    task = relationship("Task", back_populates="approvals")
    user = relationship("User", back_populates="approvals")


class Submission(Base):
    __tablename__ = "submissions"

    id = Column(Integer, primary_key=True, index=True)
    task_id = Column(Integer, ForeignKey("tasks.id"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    report_text = Column(Text, nullable=False)
    git_link = Column(String(500), nullable=True)

    status = Column(Enum(SubmissionStatus), default=SubmissionStatus.PENDING_SERVER)

    # Оценки от LLM (0-100, кроме K_match 0-1, D 1-10)
    d = Column(Integer, nullable=True)           # Сложность объёма работы (1-10)
    s_comp = Column(Integer, nullable=True)      # Процент полноты (0-100)
    k_match = Column(Float, nullable=True)       # Доля соответствия (0-1)
    ai = Column(Integer, nullable=True)          # Процент использования ИИ (0-100)

    # Считает сервер
    s_ddl = Column(Integer, nullable=True)       # Дедлайн-балл
    s_base = Column(Integer, nullable=True)      # 10 * D
    k_hard = Column(Float, nullable=True)        # Крит. сложности (задаётся автором задачи)
    final_score = Column(Integer, nullable=True) # Итоговый S по формуле
    justification = Column(Text, nullable=True)

    prompt_used = Column(Text, nullable=True)
    llm_response = Column(Text, nullable=True)
    prompt_version = Column(Integer, nullable=True)
    llm_model = Column(String(100), nullable=True)

    # Простые задачи: реальный результат вводит сам пользователь
    real_score = Column(Integer, nullable=True)  # 0-100, балл с внешнего теста
    bonus_rating = Column(Integer, default=0, nullable=False)  # доп. рейтинг от реального балла
    # Задачи с защитой: вопросы, ответы, статус защиты
    defense_questions = Column(JSON, nullable=True)
    defense_answers = Column(JSON, nullable=True)
    defense_status = Column(String(20), default="none", nullable=False)  # none|pending|passed|failed|generation_failed
    defense_correct_count = Column(Integer, nullable=True)
    defense_passed_at = Column(DateTime, nullable=True)  # момент прохождения защиты (для недельной статистики)
    defense_bonus = Column(Integer, default=0, nullable=False)
    llm_score = Column(Integer, nullable=True)  # исходный S от LLM по формуле (для типа live_check: человеческая часть считается от min(llm_score,100))
    live_credited = Column(Integer, default=0, nullable=False)  # сколько уже начислено сдававшему по живой проверке (LLM-часть + пересчёты)
    files_deleted = Column(Boolean, default=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    checked_at = Column(DateTime, nullable=True)

    task = relationship("Task", back_populates="submissions")
    user = relationship("User", back_populates="submissions")

    @property
    def task_title(self):
        return self.task.title if self.task else None

    @property
    def task_type(self):
        return self.task.task_type if self.task else None


class Season(Base):
    __tablename__ = "seasons"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    start_date = Column(DateTime, nullable=False)
    end_date = Column(DateTime, nullable=False)
    is_active = Column(Boolean, default=True)
    status = Column(String(20), default="active", nullable=False)  # pending | active | rejected | completed
    votes_total = Column(Integer, default=0, nullable=False)
    created_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    subject_links = relationship("SeasonSubject", back_populates="season", cascade="all, delete-orphan")
    votes = relationship("SeasonVote", back_populates="season", cascade="all, delete-orphan")


class SeasonSubject(Base):
    """Предмет в сезоне: задачи этого предмета автоматически попадают в сезон."""
    __tablename__ = "season_subjects"

    id = Column(Integer, primary_key=True, index=True)
    season_id = Column(Integer, ForeignKey("seasons.id"), nullable=False, index=True)
    subject_id = Column(Integer, ForeignKey("subjects.id"), nullable=False, index=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    season = relationship("Season", back_populates="subject_links")
    subject = relationship("Subject")


class Achievement(Base):
    __tablename__ = "achievements"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String(64), unique=True, nullable=True, index=True)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=False)
    icon = Column(String(64), nullable=True)  # emoji или имя иконки
    created_at = Column(DateTime, default=datetime.utcnow)


class UserAchievement(Base):
    __tablename__ = "user_achievements"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    achievement_id = Column(Integer, ForeignKey("achievements.id"), nullable=False)
    earned_at = Column(DateTime, default=datetime.utcnow)

    user = relationship("User", back_populates="user_achievements")
    achievement = relationship("Achievement")

    # Поля, которые ждёт schemas.UserAchievementOut (иначе /profile/me падал с 500)
    @property
    def achievement_name(self):
        return self.achievement.name if self.achievement else None

    @property
    def achievement_description(self):
        return self.achievement.description if self.achievement else None

    @property
    def achievement_icon(self):
        return self.achievement.icon if self.achievement else None


class Item(Base):
    __tablename__ = "items"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String(64), unique=True, nullable=True, index=True)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    type = Column(Enum(ItemType), default=ItemType.OTHER)
    cost_coins = Column(Integer, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)

    user_items = relationship("UserItem", back_populates="item")
    box_items = relationship("BoxItem", back_populates="item")


class UserItem(Base):
    __tablename__ = "user_items"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    item_id = Column(Integer, ForeignKey("items.id"), nullable=False)
    obtained_at = Column(DateTime, default=datetime.utcnow)
    used_at = Column(DateTime, nullable=True)
    is_active = Column(Boolean, default=True)

    user = relationship("User", back_populates="user_items")
    item = relationship("Item", back_populates="user_items")

    @property
    def item_code(self):
        return self.item.code if self.item else None

    @property
    def item_name(self):
        return self.item.name if self.item else None

    @property
    def item_type(self):
        if not self.item:
            return None
        t = self.item.type
        return t.value if hasattr(t, "value") else str(t)


class Box(Base):
    __tablename__ = "boxes"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String(64), unique=True, nullable=True, index=True)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    cost_coins = Column(Integer, default=0)
    level = Column(Integer, default=1)
    created_at = Column(DateTime, default=datetime.utcnow)

    box_items = relationship("BoxItem", back_populates="box", foreign_keys="BoxItem.box_id")
    user_boxes = relationship("UserBox", back_populates="box", foreign_keys="UserBox.box_id")
    contained_in = relationship("BoxItem", back_populates="contained_box", foreign_keys="BoxItem.contained_box_id")


class BoxItem(Base):
    __tablename__ = "box_items"

    id = Column(Integer, primary_key=True, index=True)
    box_id = Column(Integer, ForeignKey("boxes.id"), nullable=False)
    item_id = Column(Integer, ForeignKey("items.id"), nullable=True)  # обычный предмет
    contained_box_id = Column(Integer, ForeignKey("boxes.id"), nullable=True)  # вложенная коробка (для многоуровневых)
    coins_amount = Column(Integer, nullable=True)  # выигрыш монет
    currency_code = Column(String(20), nullable=True)  # chocolates | kozinaki | cocoa
    currency_amount = Column(Integer, nullable=True)  # количество реальной валюты
    probability = Column(Float, nullable=False)  # 0-100

    box = relationship("Box", back_populates="box_items", foreign_keys=[box_id])
    item = relationship("Item", back_populates="box_items")
    contained_box = relationship("Box", back_populates="contained_in", foreign_keys=[contained_box_id])


class UserBox(Base):
    __tablename__ = "user_boxes"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    box_id = Column(Integer, ForeignKey("boxes.id"), nullable=False)
    item_id = Column(Integer, ForeignKey("items.id"), nullable=True)  # что выпало (предмет)
    is_opened = Column(Boolean, default=False, nullable=False)  # явно: открыта или ещё в хранилище
    won_coins = Column(Integer, nullable=True)  # выигрыш монет при открытии
    won_currency_code = Column(String(20), nullable=True)  # chocolates | kozinaki | cocoa
    won_currency_amount = Column(Integer, nullable=True)
    won_box_id = Column(Integer, ForeignKey("boxes.id"), nullable=True)  # выпавшая вложенная коробка
    opened_at = Column(DateTime, default=datetime.utcnow)

    user = relationship("User", back_populates="user_boxes")
    box = relationship("Box", back_populates="user_boxes", foreign_keys=[box_id])
    item = relationship("Item")
    won_box = relationship("Box", foreign_keys=[won_box_id])


class RedemptionRequest(Base):
    """Заявка на списание реальной валюты после покупки друзьями в реальной жизни."""
    __tablename__ = "redemption_requests"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)  # владелец валюты
    currency = Column(String(20), nullable=False)  # chocolates | kozinaki | cocoa
    amount = Column(Integer, nullable=False, default=1)
    status = Column(String(20), nullable=False, default="pending")  # pending | completed | cancelled | failed
    needed_confirmations = Column(Integer, nullable=False, default=2)
    created_at = Column(DateTime, default=datetime.utcnow)
    completed_at = Column(DateTime, nullable=True)

    user = relationship("User", back_populates="redemption_requests")
    confirmations = relationship("RedemptionConfirmation", back_populates="redemption", cascade="all, delete-orphan")


class RedemptionConfirmation(Base):
    __tablename__ = "redemption_confirmations"

    id = Column(Integer, primary_key=True, index=True)
    redemption_id = Column(Integer, ForeignKey("redemption_requests.id"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)  # кто подтвердил покупку в реале
    created_at = Column(DateTime, default=datetime.utcnow)

    redemption = relationship("RedemptionRequest", back_populates="confirmations")
    user = relationship("User", back_populates="redemption_confirmations")


class Transaction(Base):
    __tablename__ = "transactions"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    amount = Column(Integer, nullable=False)  # положительное - начисление, отрицательное - списание
    type = Column(String(64), nullable=False)  # task, achievement, shop, box, rating_exchange, deadline_penalty
    description = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    user = relationship("User", back_populates="transactions")


class DeadlineExtension(Base):
    __tablename__ = "deadline_extensions"

    id = Column(Integer, primary_key=True, index=True)
    task_id = Column(Integer, ForeignKey("tasks.id"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    cost_coins = Column(Integer, nullable=False)
    new_deadline = Column(DateTime, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)

    task = relationship("Task")
    user = relationship("User", back_populates="deadline_extensions")


class LLMLog(Base):
    __tablename__ = "llm_logs"

    id = Column(Integer, primary_key=True, index=True)
    submission_id = Column(Integer, ForeignKey("submissions.id"), nullable=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    prompt = Column(Text, nullable=False)
    response = Column(Text, nullable=True)
    prompt_version = Column(Integer, nullable=False)
    model = Column(String(100), nullable=False)
    score = Column(Integer, nullable=True)
    kind = Column(String(30), default="submission_check", nullable=False)  # submission_check|task_creation|defense_generate|defense_evaluate
    task_id = Column(Integer, ForeignKey("tasks.id"), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    user = relationship("User")

    @property
    def username(self):
        return self.user.username if self.user else None


class Invitation(Base):
    __tablename__ = "invitations"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String(32), unique=True, nullable=False, index=True)
    created_by_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    used_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    is_used = Column(Boolean, default=False)
    expires_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    used_at = Column(DateTime, nullable=True)

    created_by = relationship("User", foreign_keys=[created_by_id])
    used_by = relationship("User", foreign_keys=[used_by_id])




class SeasonVote(Base):
    """Голос пользователя за начало нового сезона (нужны голоса всех пользователей)."""
    __tablename__ = "season_votes"

    id = Column(Integer, primary_key=True, index=True)
    season_id = Column(Integer, ForeignKey("seasons.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    choice = Column(String(10), nullable=False, default="yes")  # yes | no
    created_at = Column(DateTime, default=datetime.utcnow)

    season = relationship("Season", back_populates="votes")
    user = relationship("User", back_populates="season_votes")


class TaskRevision(Base):
    """Снапшот полей задачи после создания/редактирования (история изменений)."""
    __tablename__ = "task_revisions"
    __table_args__ = (
        UniqueConstraint("task_id", "version_number", name="uq_task_revision_version"),
        Index("ix_task_revisions_task", "task_id"),
        Index("ix_task_revisions_editor", "editor_id"),
    )

    id = Column(Integer, primary_key=True, index=True)
    task_id = Column(Integer, ForeignKey("tasks.id"), nullable=False)
    editor_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    version_number = Column(Integer, nullable=False, default=1)
    summary = Column(String(300), nullable=True)
    changed_fields = Column(JSON, nullable=True, default=list)
    snapshot = Column(JSON, nullable=False, default=dict)
    created_at = Column(DateTime, default=datetime.utcnow)

    task = relationship("Task", back_populates="revisions")
    editor = relationship("User")


class FriendLink(Base):
    """Заявка/подтверждение дружбы (from_id -> to_id)."""
    __tablename__ = "friend_links"
    id = Column(Integer, primary_key=True, index=True)
    from_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    to_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    status = Column(String(16), nullable=False, default="pending")  # pending | accepted | declined
    created_at = Column(DateTime, default=datetime.utcnow)
    responded_at = Column(DateTime, nullable=True)
    from_user = relationship("User", foreign_keys=[from_id])
    to_user = relationship("User", foreign_keys=[to_id])


class FriendAccess(Base):
    """Уровень доступа, который владелец (from_id) даёт другу (to_id): 1 рейтинг, 2 +профиль, 3 +личные задачи."""
    __tablename__ = "friend_accesses"
    id = Column(Integer, primary_key=True, index=True)
    from_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    to_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    level = Column(Integer, nullable=False, default=1)


class Group(Base):
    __tablename__ = "groups"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    owner = relationship("User")
    members = relationship("GroupMember", back_populates="group", cascade="all, delete-orphan")


class GroupMember(Base):
    __tablename__ = "group_members"
    id = Column(Integer, primary_key=True, index=True)
    group_id = Column(Integer, ForeignKey("groups.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    role = Column(String(16), nullable=False, default="member")  # owner | member
    joined_at = Column(DateTime, default=datetime.utcnow)
    group = relationship("Group", back_populates="members")
    user = relationship("User")


class Review(Base):
    """Живая проверка: отзыв участника группы на сдачу типа live_check."""
    __tablename__ = "reviews"
    id = Column(Integer, primary_key=True, index=True)
    submission_id = Column(Integer, ForeignKey("submissions.id"), nullable=False, index=True)
    reviewer_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    score = Column(Integer, nullable=False)  # 0-100 по критериям задачи
    text = Column(Text, nullable=False)
    author_useful = Column(Boolean, nullable=True)  # оценка отзыва автором решения
    reviewer_reward = Column(Integer, nullable=True)  # начислено ревьюеру (5/10)
    created_at = Column(DateTime, default=datetime.utcnow)
    submission = relationship("Submission")
    reviewer = relationship("User")


class Bet(Base):
    """Пари между двумя пользователями на задачу (гонка/качество/комбо/вызов)."""
    __tablename__ = "bets"
    id = Column(Integer, primary_key=True, index=True)
    challenger_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    opponent_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    task_id = Column(Integer, ForeignKey("tasks.id"), nullable=False)
    bet_type = Column(String(20), nullable=False)  # race | quality | combo | challenge
    amount = Column(Integer, nullable=False)  # ставка каждого (эскроу)
    deadline = Column(DateTime, nullable=True)  # для challenge: срок «сделать до»
    expires_at = Column(DateTime, nullable=True)  # общий срок жизни пари
    status = Column(String(20), nullable=False, default="pending")  # pending|active|declined|cancelled|resolved|refunded
    winner_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    result_note = Column(String(300), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    accepted_at = Column(DateTime, nullable=True)
    resolved_at = Column(DateTime, nullable=True)
    challenger = relationship("User", foreign_keys=[challenger_id])
    opponent = relationship("User", foreign_keys=[opponent_id])
    task = relationship("Task")


class WeeklyQuestClaim(Base):
    __tablename__ = "weekly_quest_claims"
    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    week_key = Column(String(16), nullable=False)  # YYYY-MM-DD понедельника
    quest_code = Column(String(64), nullable=False)
    claimed_at = Column(DateTime, default=datetime.utcnow)


class PromptVersion(Base):
    """Версия промпта LLM одного типа; group_id=None — глобальная версия."""
    __tablename__ = "prompt_versions"
    id = Column(Integer, primary_key=True, index=True)
    prompt_type = Column(String(32), nullable=False, index=True)  # task_creation|submission_check|defense_generate|defense_evaluate
    group_id = Column(Integer, ForeignKey("groups.id"), nullable=True, index=True)
    version_number = Column(Integer, nullable=False, default=1)
    text = Column(Text, nullable=False)
    created_by_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class PromptVote(Base):
    __tablename__ = "prompt_votes"
    id = Column(Integer, primary_key=True, index=True)
    prompt_version_id = Column(Integer, ForeignKey("prompt_versions.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    choice = Column(String(4), nullable=False, default="yes")  # yes | no
    created_at = Column(DateTime, default=datetime.utcnow)


class Notification(Base):
    """Уведомление пользователю со ссылкой на нужный раздел."""
    __tablename__ = "notifications"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    type = Column(String(40), nullable=False)
    title = Column(String(300), nullable=False)
    body = Column(Text, nullable=True)
    link = Column(String(500), nullable=True)
    is_read = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)

    user = relationship("User", back_populates="notifications")
