from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session, joinedload
from pathlib import Path
import time

from app.database import get_db
from app.auth import get_current_user
from app.crud import (
    get_user, get_user_submissions, get_user_achievements,
    get_user_items, get_user_boxes,
)
from app import schemas, models
from app.config import settings

router = APIRouter(prefix="/profile", tags=["profile"])

_AVATAR_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
_AVATAR_MEDIA = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}


def _profile_payload(db: Session, user, viewer_id=None):
    # Уровни доступа друга: 1 — только рейтинг (профиль пустой), 2 — +профиль, 3 — +личные задачи (см. friends)
    from app.crud import friend_access_level
    level = 3
    if viewer_id is not None and viewer_id != user.id:
        level = friend_access_level(db, user.id, viewer_id)
    if level < 2:
        # Уровень 1: только рейтинг — никаких балансов, стрика, аватара и кто пригласил
        limited_user = {
            "id": user.id, "username": user.username, "avatar": None,
            "coins": 0, "chocolates": 0, "kozinaki": 0, "cocoa": 0,
            "current_season_rating": user.current_season_rating or 0,
            "streak": 0, "last_submission_date": None, "streak_frozen_until": None,
            "is_active": True, "is_invited": False, "invited_by_id": None,
            "created_at": user.created_at,
        }
        return {"user": limited_user, "achievements": [], "items": [], "recent_submissions": [], "access_level": level}
    achievements = get_user_achievements(db, user.id)
    items = get_user_items(db, user.id)
    submissions = get_user_submissions(db, user.id, limit=10)
    if viewer_id is not None and viewer_id != user.id and level < 3:
        # Уровень 2: сдачи только по задачам, которые видны зрителю (личные задачи автора скрыты)
        from app.crud import user_can_view_task
        visible_subs = []
        for sub in submissions:
            t = db.query(models.Task).filter(models.Task.id == sub.task_id).first()
            if t and user_can_view_task(db, t, viewer_id):
                visible_subs.append(sub)
        submissions = visible_subs
    return {
        "user": user,
        "achievements": achievements,
        "items": items,
        "recent_submissions": submissions,
        "access_level": level,
    }


@router.get("/avatar/{user_id}")
def get_avatar_file(user_id: int, db: Session = Depends(get_db)):
    """Публичная отдача загруженной аватарки (тег <img> не умеет Authorization)."""
    user = get_user(db, user_id)
    if not user or not user.avatar:
        raise HTTPException(status_code=404, detail="Аватар не установлен")
    if user.avatar.startswith("cosmetic:"):
        raise HTTPException(status_code=404, detail="Аватар косметический, файла нет")
    rel = user.avatar[len("file:"):] if user.avatar.startswith("file:") else user.avatar
    base = Path(settings.FILE_STORAGE_PATH)
    path = (base / rel) if not Path(rel).is_absolute() else Path(rel)
    if not path.exists() or not path.is_file():
        raise HTTPException(status_code=404, detail="Файл аватара не найден")
    return FileResponse(path=str(path), media_type=_AVATAR_MEDIA.get(path.suffix.lower(), "application/octet-stream"))


@router.post("/me/avatar", response_model=schemas.UserOut)
async def upload_my_avatar(
    avatar_file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Загрузить своё фото как аватар профиля."""
    filename = avatar_file.filename or "avatar.png"
    suffix = Path(filename).suffix.lower()
    if suffix not in _AVATAR_EXTS:
        raise HTTPException(status_code=400, detail="Аватар должен быть картинкой: png, jpg, jpeg, gif или webp")
    content = await avatar_file.read()
    if len(content) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Файл аватара больше 5 МБ")
    if not content:
        raise HTTPException(status_code=400, detail="Пустой файл аватара")
    safe_name = "".join(ch if ch.isalnum() or ch in "._-" else "_" for ch in Path(filename).name) or "avatar.png"
    rel_dir = Path("avatars") / f"user_{current_user.id}"
    dir_path = Path(settings.FILE_STORAGE_PATH) / rel_dir
    dir_path.mkdir(parents=True, exist_ok=True)
    stored_name = f"{int(time.time() * 1000)}_{safe_name}"
    (dir_path / stored_name).write_bytes(content)
    current_user.avatar = f"file:{rel_dir.as_posix()}/{stored_name}"
    db.add(current_user)
    db.commit()
    db.refresh(current_user)
    return current_user


@router.post("/me/avatar/cosmetic", response_model=schemas.UserOut)
def apply_cosmetic_avatar(
    request: schemas.AvatarCosmeticRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Применить косметический предмет из хранилища как аватар."""
    ui = (
        db.query(models.UserItem)
        .options(joinedload(models.UserItem.item))
        .filter(models.UserItem.id == request.user_item_id, models.UserItem.user_id == current_user.id)
        .first()
    )
    if not ui or not ui.item:
        raise HTTPException(status_code=404, detail="Предмет не найден в вашем хранилище")
    if ui.item.type != models.ItemType.COSMETIC:
        raise HTTPException(status_code=400, detail="Как аватар можно применить только косметический предмет")
    if not ui.is_active:
        raise HTTPException(status_code=400, detail="Предмет уже использован и недоступен")
    current_user.avatar = f"cosmetic:{ui.item.code}"
    db.add(current_user)
    db.commit()
    db.refresh(current_user)
    return current_user


@router.delete("/me/avatar", response_model=schemas.UserOut)
def reset_my_avatar(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    current_user.avatar = None
    db.add(current_user)
    db.commit()
    db.refresh(current_user)
    return current_user


@router.get("/me", response_model=schemas.ProfileOut)
def get_my_profile(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    return _profile_payload(db, current_user, current_user.id)


@router.get("/{user_id}", response_model=schemas.ProfileOut)
def get_profile(
    user_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    user = get_user(db, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")
    return _profile_payload(db, user, current_user.id)


@router.get("/me/analytics")
def my_analytics(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Личная аналитика: предметы, типы задач, динамика, слабые темы (для страницы профиля)."""
    subs = db.query(models.Submission).filter(
        models.Submission.user_id == current_user.id,
        models.Submission.status == models.SubmissionStatus.DONE,
    ).all()
    by_subject = {}
    by_type = {}
    total = 0
    for s in subs:
        score = s.final_score or 0
        total += score
        t = db.query(models.Task).filter(models.Task.id == s.task_id).first()
        type_name = (t.task_type if t else "normal") or "normal"
        by_type[type_name] = by_type.get(type_name, 0) + score
        subj_name = None
        if t and t.subject_id:
            subj = db.query(models.Subject).filter(models.Subject.id == t.subject_id).first()
            subj_name = subj.name if subj else None
        if subj_name:
            row = by_subject.setdefault(subj_name, {"rating": 0, "count": 0})
            row["rating"] += score
            row["count"] += 1
    subjects = sorted(
        [{"name": k, "rating": v["rating"], "count": v["count"], "avg": round(v["rating"] / v["count"], 1) if v["count"] else 0} for k, v in by_subject.items()],
        key=lambda x: x["rating"], reverse=True,
    )
    weak = sorted(subjects, key=lambda x: x["avg"])[:2] if subjects else []
    return {
        "total_submissions": len(subs),
        "total_rating_sum": total,
        "avg_score": round(total / len(subs), 1) if subs else 0,
        "best_score": max([s.final_score or 0 for s in subs], default=0),
        "by_subject": subjects,
        "by_type": by_type,
        "weak_subjects": weak,
        "streak": current_user.streak or 0,
        "reviews_given": db.query(models.Review).filter(models.Review.reviewer_id == current_user.id).count(),
    }
