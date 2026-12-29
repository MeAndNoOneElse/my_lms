from fastapi import APIRouter, Depends, Query
import json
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
    if user_id is not None and user_id != current_user.id:
        return []
    logs = get_llm_logs(db, skip=skip, limit=limit, kind=kind, user_id=current_user.id, q=q)
    result = []
    for row in logs:
        data = schemas.LLMLogOut.model_validate(row)
        if row.kind == "task_creation":
            # Historical calibration could include descriptions of private tasks
            # from other authors. Never expose raw creation prompts/answers.
            data.prompt = "Данные калибровки скрыты"
            data.response = json.dumps({"D": row.score}) if row.score is not None else None
        result.append(data)
    return result
