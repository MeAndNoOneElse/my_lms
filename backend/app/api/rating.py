from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from datetime import datetime, timedelta
from typing import Optional

from app.database import get_db
from app.auth import get_current_user
from app.crud import calculate_rating, get_active_season
from app import schemas, models

router = APIRouter(prefix="/rating", tags=["rating"])


@router.get("/", response_model=list[schemas.RatingEntry])
def get_rating(
    period: str = Query("season", description="week/month/season/all"),
    start_date: Optional[str] = Query(None, description="YYYY-MM-DD"),
    end_date: Optional[str] = Query(None, description="YYYY-MM-DD"),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    sd = datetime.fromisoformat(start_date) if start_date else None
    ed = datetime.fromisoformat(end_date) if end_date else None
    return calculate_rating(db, period=period, start_date=sd, end_date=ed)


@router.get("/season")
def get_current_season(db: Session = Depends(get_db)):
    season = get_active_season(db)
    if not season:
        return {"active": False}
    return {
        "active": True,
        "name": season.name,
        "start_date": season.start_date,
        "end_date": season.end_date,
    }
