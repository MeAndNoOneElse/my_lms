from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.auth import get_current_user
from app.crud import update_user_coins
from app import schemas, models

router = APIRouter(prefix="/exchange", tags=["exchange"])


@router.post("/rating-to-coins")
def exchange_rating_to_coins(
    request: schemas.RatingExchangeRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    # Курс 1 к 1
    if current_user.current_season_rating < request.rating_amount:
        raise HTTPException(status_code=400, detail="Недостаточно рейтинга")
    current_user.current_season_rating -= request.rating_amount
    try:
        from app.crud import create_notification
        create_notification(db, current_user.id, "rating_exchange", f"Обменено {request.rating_amount} рейтинга на монеты", "Монеты уже на балансе.", "/shop")
    except Exception:
        pass
    update_user_coins(db, current_user, request.rating_amount, type="rating_exchange", description="Обмен рейтинга на монеты")
    db.add(current_user)
    db.commit()
    db.refresh(current_user)
    return {"coins_added": request.rating_amount, "remaining_rating": current_user.current_season_rating}
