from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.auth import get_current_user
from app.crud import get_achievements, get_user_achievements, check_achievements, get_achievement_progress
from app import schemas, models

router = APIRouter(prefix="/achievements", tags=["achievements"])


@router.get("/", response_model=list[schemas.AchievementOut])
def list_achievements(db: Session = Depends(get_db)):
    return get_achievements(db)


@router.get("/mine", response_model=list[schemas.UserAchievementOut])
def my_achievements(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    return get_user_achievements(db, current_user.id)


@router.get("/progress", response_model=list[schemas.AchievementProgressOut])
def my_achievement_progress(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Прогресс по каждому достижению: текущее значение, цель, процент, кто получил."""
    return get_achievement_progress(db, current_user)


@router.post("/check")
def check_my_achievements(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    check_achievements(db, current_user)
    return {"message": "Проверка достижений выполнена"}
