from datetime import datetime
from typing import Optional, List
from pydantic import BaseModel, ConfigDict, field_validator


# ---------- Auth ----------
class UserRegister(BaseModel):
    username: str
    password: str
    invitation_code: Optional[str] = None  # код приглашения от другого пользователя


class UserLogin(BaseModel):
    username: str
    password: str


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"


class TokenData(BaseModel):
    username: Optional[str] = None


class UserOut(BaseModel):
    id: int
    username: str
    avatar: Optional[str] = None
    coins: int
    chocolates: int
    kozinaki: int
    cocoa: int = 0
    current_season_rating: int
    streak: int
    last_submission_date: Optional[str] = None
    streak_frozen_until: Optional[str] = None
    is_active: bool
    is_invited: bool
    invited_by_id: Optional[int] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------- Tasks ----------
class TaskLink(BaseModel):
    title: Optional[str] = None
    url: str


class TaskBase(BaseModel):
    title: str
    description: str
    criteria: str
    deadline: Optional[datetime] = None
    visibility: str = "personal"
    d: Optional[int] = None  # сложность объёма работы (1-10), определяется LLM
    subject_id: Optional[int] = None  # предмет
    direction_id: Optional[int] = None  # направление
    links: List[TaskLink] = []
    task_type: str = "normal"  # normal | simple | defense | live_check
    group_id: Optional[int] = None
    is_team: bool = False


class TaskCreate(TaskBase):
    pass


class TaskUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    criteria: Optional[str] = None
    deadline: Optional[datetime] = None
    visibility: Optional[str] = None
    subject_id: Optional[int] = None
    direction_id: Optional[int] = None
    links: Optional[List[TaskLink]] = None
    task_type: Optional[str] = None
    group_id: Optional[int] = None
    is_team: Optional[bool] = None


class TaskOut(TaskBase):
    id: int
    author_id: int
    author_username: str
    criteria_approved: bool
    is_locked: bool
    d: Optional[int] = None
    k_hard: float
    subject_id: Optional[int] = None
    direction_id: Optional[int] = None
    subject_name: Optional[str] = None
    direction_name: Optional[str] = None
    is_approved: bool = False
    approvals_count: int = 0
    approvals_needed: int = 1
    task_file_name: Optional[str] = None
    criteria_file_name: Optional[str] = None
    description_file_name: Optional[str] = None
    links: List[TaskLink] = []
    group_id: Optional[int] = None
    group_name: Optional[str] = None
    parent_task_id: Optional[int] = None
    is_team: bool = False
    prompt_version_ids: Optional[dict] = None
    subtasks_count: int = 0
    subtasks_done: int = 0
    dependency_ids: List[int] = []
    blocked_by_ids: List[int] = []
    work_status: str = "ready"
    progress: int = 0
    can_submit: bool = False
    has_submitted_by_me: bool = False
    approved_by_me: bool = False
    approvers: List[str] = []
    submissions_count: int = 0
    created_at: datetime
    updated_at: datetime

    @field_validator('links', mode='before')
    @classmethod
    def _links_none_to_empty(cls, v):
        return v or []

    @field_validator("dependency_ids", mode="before")
    @classmethod
    def _dependency_ids_none_to_empty(cls, v):
        return v or []

    model_config = ConfigDict(from_attributes=True)


class TaskApprovalCreate(BaseModel):
    task_id: int
    agreed: bool = True


# ---------- Submissions ----------
class SubmissionCreate(BaseModel):
    task_id: int
    report_text: str
    git_link: Optional[str] = None


class SubmissionOut(BaseModel):
    id: int
    task_id: int
    task_title: Optional[str] = None
    user_id: int
    report_text: str
    git_link: Optional[str]
    status: str
    # От LLM
    d: Optional[int]
    s_comp: Optional[int]
    k_match: Optional[float]
    ai: Optional[int]
    # Считает сервер
    s_ddl: Optional[int]
    s_base: Optional[int]
    k_hard: Optional[float]
    final_score: Optional[int]
    justification: Optional[str]
    # Логи
    prompt_used: Optional[str]
    llm_response: Optional[str]
    prompt_version: Optional[int]
    llm_model: Optional[str]
    task_type: Optional[str] = None
    real_score: Optional[int] = None
    bonus_rating: int = 0
    defense_status: str = "none"
    defense_correct_count: Optional[int] = None
    defense_bonus: int = 0
    llm_score: Optional[int] = None
    live_credited: int = 0
    created_at: datetime
    checked_at: Optional[datetime]

    model_config = ConfigDict(from_attributes=True)


# ---------- Rating ----------
class RatingEntry(BaseModel):
    username: str
    user_id: Optional[int] = None
    rating: int
    place: int
    coins: int = 0
    submissions_count: int = 0
    best_score: int = 0
    streak: int = 0
    top_subject_name: Optional[str] = None
    top_subject_rating: int = 0


class RatingPeriod(str):
    week = "week"
    month = "month"
    season = "season"
    all = "all"


# ---------- Shop / Items ----------
class ItemOut(BaseModel):
    id: int
    code: str
    name: str
    description: Optional[str]
    type: str
    cost_coins: int

    model_config = ConfigDict(from_attributes=True)


class BoxItemOut(BaseModel):
    item_id: Optional[int] = None
    item_name: Optional[str] = None
    contained_box_id: Optional[int] = None
    contained_box_name: Optional[str] = None
    contained_box_level: Optional[int] = None
    coins_amount: Optional[int] = None
    currency_code: Optional[str] = None
    currency_amount: Optional[int] = None
    probability: float

    model_config = ConfigDict(from_attributes=True)


class BoxOut(BaseModel):
    id: int
    code: str
    name: str
    description: Optional[str]
    cost_coins: int
    level: int = 1
    items: List[BoxItemOut] = []

    model_config = ConfigDict(from_attributes=True)


class BuyItemRequest(BaseModel):
    item_id: int


class BuyBoxRequest(BaseModel):
    box_id: int


class OpenBoxRequest(BaseModel):
    box_id: int


class OpenUserBoxRequest(BaseModel):
    user_box_id: int


class UseItemRequest(BaseModel):
    target_type: Optional[str] = None
    target_id: Optional[int] = None


# ---------- Реальная валюта ----------
class BuyRealCurrencyRequest(BaseModel):
    currency: str  # chocolates | kozinaki | cocoa
    amount: int = 1


class RedemptionCreate(BaseModel):
    currency: str  # chocolates | kozinaki | cocoa
    amount: int = 1


class RedemptionOut(BaseModel):
    id: int
    user_id: int
    username: Optional[str] = None
    currency: str
    amount: int
    status: str
    needed_confirmations: int
    confirmations_count: int = 0
    confirmed_by_me: bool = False
    confirmers: List[str] = []
    created_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class UserItemOut(BaseModel):
    id: int
    item_id: int
    item_name: str
    item_code: Optional[str] = None
    item_type: str
    obtained_at: datetime
    used_at: Optional[datetime]
    is_active: bool

    model_config = ConfigDict(from_attributes=True)


class UserBoxOut(BaseModel):
    id: int
    box_id: int
    box_name: str
    box_level: int
    item_id: Optional[int] = None
    item_name: Optional[str] = None
    won_coins: Optional[int] = None
    won_currency_code: Optional[str] = None
    won_currency_amount: Optional[int] = None
    won_box_id: Optional[int] = None
    won_box_name: Optional[str] = None
    opened_at: Optional[datetime]
    is_opened: bool

    model_config = ConfigDict(from_attributes=True)


# ---------- Achievements ----------
class AchievementOut(BaseModel):
    id: int
    code: str
    name: str
    description: str
    icon: Optional[str]

    model_config = ConfigDict(from_attributes=True)


class UserAchievementOut(BaseModel):
    id: int
    achievement_id: int
    achievement_name: str
    achievement_description: str
    achievement_icon: Optional[str]
    earned_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------- Deadline ----------
class DeadlineExtensionRequest(BaseModel):
    task_id: int


# ---------- Profile ----------
class ProfileOut(BaseModel):
    user: UserOut
    achievements: List[UserAchievementOut]
    items: List[UserItemOut]
    recent_submissions: List[SubmissionOut]
    access_level: int = 3

    model_config = ConfigDict(from_attributes=True)


# ---------- Logs ----------
class LLMLogOut(BaseModel):
    id: int
    user_id: int
    username: str
    prompt: str
    response: Optional[str]
    prompt_version: int
    model: str
    score: Optional[int]
    kind: str = "submission_check"
    task_id: Optional[int] = None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------- Exchange ----------
class RatingExchangeRequest(BaseModel):
    rating_amount: int  # сколько рейтинга обменять на монеты (1 к 1)


# ---------- Invitation ----------
class InvitationCreate(BaseModel):
    expires_in_days: Optional[int] = 7  # срок действия в днях


class InvitationOut(BaseModel):
    id: int
    code: str
    created_by_id: int
    used_by_id: Optional[int]
    is_used: bool
    expires_at: Optional[datetime]
    created_at: datetime
    used_at: Optional[datetime]

    model_config = ConfigDict(from_attributes=True)


class InvitationListOut(BaseModel):
    id: int
    code: str
    is_used: bool
    expires_at: Optional[datetime]
    created_at: datetime
    used_by_username: Optional[str]

    model_config = ConfigDict(from_attributes=True)


# ---------- Subjects (предметные области) ----------
class SubjectCreate(BaseModel):
    name: str
    description: Optional[str] = None
    color: Optional[str] = "blue"


class SubjectOut(BaseModel):
    id: int
    name: str
    description: Optional[str]
    color: str
    created_by_id: int
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------- Направления ----------
class DirectionCreate(BaseModel):
    name: str
    description: Optional[str] = None


class DirectionOut(BaseModel):
    id: int
    name: str
    description: Optional[str]
    created_by_id: int
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


# ---------- Сезоны ----------
class SeasonCreate(BaseModel):
    name: Optional[str] = None


class SeasonSubjectCreate(BaseModel):
    subject_id: int


class SeasonOut(BaseModel):
    id: int
    name: str
    start_date: datetime
    end_date: datetime
    is_active: bool
    status: str = "active"
    votes_yes: int = 0
    votes_total: int = 0
    voted_by_me: bool = False
    my_choice: Optional[str] = None
    created_by_id: Optional[int] = None
    created_at: Optional[datetime] = None
    subjects: List[SubjectOut] = []
    subject_ids: List[int] = []
    tasks_count: int = 0

    model_config = ConfigDict(from_attributes=True)


# ---------- Простые задачи и защита ----------
class RealScoreRequest(BaseModel):
    score: int  # реальный балл 0-100 с внешнего теста


class DefenseAnswersRequest(BaseModel):
    answers: list  # по порядку вопросов: int (индекс теста) / str (открытый ответ) / null


class AvatarCosmeticRequest(BaseModel):
    user_item_id: int  # предмет-косметика из хранилища пользователя


# ---------- Уведомления и голосование за сезон ----------
class SeasonVoteRequest(BaseModel):
    choice: str = "yes"  # yes | no


class NotificationOut(BaseModel):
    id: int
    user_id: int
    type: str
    title: str
    body: Optional[str] = None
    link: Optional[str] = None
    is_read: bool = False
    created_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class AchievementProgressOut(BaseModel):
    id: int
    code: Optional[str] = None
    name: str
    description: str
    icon: Optional[str] = None
    current: int = 0
    target: int = 1
    percent: int = 0
    completed: bool = False
    earned_at: Optional[datetime] = None
    holders_count: int = 0
    holders: List[str] = []
    # Степени достижений (семейства с несколькими порогами)
    family: Optional[str] = None
    family_name: Optional[str] = None
    tier: Optional[int] = None
    tiers_total: int = 1
    next_target: Optional[int] = None


# ---------- Wave 4: друзья, группы, квесты, пари, живая проверка, промпты ----------
class FriendRequestCreate(BaseModel):
    to_user_id: int


class FriendAccessUpdate(BaseModel):
    friend_id: int
    level: int  # 1 рейтинг, 2 +профиль, 3 +личные задачи


class GroupCreate(BaseModel):
    name: str
    description: Optional[str] = None


class GroupMemberAdd(BaseModel):
    user_id: int


class WeeklyQuestOut(BaseModel):
    code: str
    title: str
    description: str
    icon: Optional[str] = None
    target: int
    current: int = 0
    percent: int = 0
    completed: bool = False
    reward_coins: int = 0
    claimed: bool = False


class BetCreate(BaseModel):
    opponent_id: int
    task_id: int
    bet_type: str  # race | quality | combo | challenge
    amount: int
    deadline: Optional[datetime] = None  # для challenge: «не сделает до»


class ReviewCreate(BaseModel):
    score: int  # 0-100
    text: str


class ReviewRate(BaseModel):
    useful: bool


class PromptVersionCreate(BaseModel):
    prompt_type: str
    text: str
    group_id: Optional[int] = None


class PromptVoteRequest(BaseModel):
    choice: str = "yes"  # yes | no


class SubtaskCreate(BaseModel):
    title: str
    description: str
    criteria: str = ""
    dependency_ids: List[int] = []


class SubtasksCreate(BaseModel):
    subtasks: List[SubtaskCreate] = []
