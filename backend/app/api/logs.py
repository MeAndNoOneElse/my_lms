from fastapi import APIRouter, Depends, Query
from typing import Optional
from sqlalchemy.orm import Session
from typing import List

from app.database import get_db
from app.auth import get_current_user
from app.crud import get_llm_logs
from app import schemas, models

router = APIRouter(prefix="/logs", tags=["logs"])


@router.get("/", response_model=List[schemas.LLMLogOut])
def list_logs(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=500),
    kind: Optional[str] = Query(None),
    user_id: Optional[int] = Query(None),
    q: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    # Логи видны всем участникам (прозрачность); фильтры: тип запроса, пользователь, поиск по промпту/ответу
    return get_llm_logs(db, skip=skip, limit=limit, kind=kind, user_id=user_id, q=q)
