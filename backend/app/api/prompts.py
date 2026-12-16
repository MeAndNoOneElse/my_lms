from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from typing import Optional

from app.database import get_db
from app.auth import get_current_user
from app import schemas, models
from app.crud import (
    PROMPT_TYPES, sync_prompt_versions, prompt_electorate_ids,
    prompt_vote_counts, is_prompt_approved, is_group_member, create_notification,
)

router = APIRouter(prefix="/prompts", tags=["prompts"])


def _out(db, pv):
    yes, no = prompt_vote_counts(db, pv)
    electorate = prompt_electorate_ids(db, pv)
    voters = {v.user_id for v in db.query(models.PromptVote).filter(models.PromptVote.prompt_version_id == pv.id).all()}
    return {
        "id": pv.id, "prompt_type": pv.prompt_type, "group_id": pv.group_id,
        "version_number": pv.version_number, "text": pv.text,
        "created_by_id": pv.created_by_id,
        "created_at": pv.created_at.isoformat() if pv.created_at else None,
        "votes_yes": yes, "votes_no": no, "electorate": len(electorate),
        "approved": is_prompt_approved(db, pv),
        "_voters": voters,
    }


@router.get("/")
def list_prompts(prompt_type: Optional[str] = None, group_id: Optional[int] = None,
                 db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    sync_prompt_versions(db)
    db.commit()
    if group_id and not is_group_member(db, group_id, current_user.id):
        raise HTTPException(status_code=403, detail="Промпты группы видят только её участники")
    q = db.query(models.PromptVersion).filter(models.PromptVersion.group_id == group_id)  # noqa: E711
    if prompt_type:
        if prompt_type not in PROMPT_TYPES:
            raise HTTPException(status_code=400, detail="Неизвестный тип промпта")
        q = q.filter(models.PromptVersion.prompt_type == prompt_type)
    rows = q.order_by(models.PromptVersion.prompt_type.asc(), models.PromptVersion.version_number.desc()).all()
    out = []
    for pv in rows:
        item = _out(db, pv)
        my_vote = db.query(models.PromptVote).filter(
            models.PromptVote.prompt_version_id == pv.id, models.PromptVote.user_id == current_user.id,
        ).first()
        item["my_vote"] = my_vote.choice if my_vote else None
        item.pop("_voters", None)
        out.append(item)
    return out


@router.get("/available")
def available_prompts(prompt_type: str, group_id: Optional[int] = None,
                      db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Одобренные версии для выбора в форме задачи."""
    sync_prompt_versions(db)
    db.commit()
    if prompt_type not in PROMPT_TYPES:
        raise HTTPException(status_code=400, detail="Неизвестный тип промпта")
    scopes = []
    if group_id:
        if not is_group_member(db, group_id, current_user.id):
            raise HTTPException(status_code=403, detail="Вы не участник этой группы")
        scopes.append(group_id)
    scopes.append(None)
    seen = set()
    out = []
    for scope in scopes:
        rows = db.query(models.PromptVersion).filter(
            models.PromptVersion.prompt_type == prompt_type, models.PromptVersion.group_id == scope,  # noqa: E711
        ).order_by(models.PromptVersion.version_number.desc()).all()
        for pv in rows:
            if pv.id in seen:
                continue
            if is_prompt_approved(db, pv):
                seen.add(pv.id)
                out.append({"id": pv.id, "version_number": pv.version_number, "group_id": pv.group_id, "text": pv.text[:120]})
    return out


@router.post("/", status_code=201)
def create_prompt_version(req: schemas.PromptVersionCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    sync_prompt_versions(db)
    db.commit()
    if req.prompt_type not in PROMPT_TYPES:
        raise HTTPException(status_code=400, detail="Неизвестный тип промпта")
    if not (req.text or "").strip():
        raise HTTPException(status_code=400, detail="Текст промпта пустой")
    if req.group_id and not is_group_member(db, req.group_id, current_user.id):
        raise HTTPException(status_code=403, detail="Версии для группы может создавать только её участник")
    last = (
        db.query(models.PromptVersion)
        .filter(models.PromptVersion.prompt_type == req.prompt_type, models.PromptVersion.group_id == req.group_id)  # noqa: E711
        .order_by(models.PromptVersion.version_number.desc())
        .first()
    )
    next_no = (last.version_number + 1) if last else 1
    pv = models.PromptVersion(
        prompt_type=req.prompt_type, group_id=req.group_id, version_number=next_no,
        text=req.text.strip(), created_by_id=current_user.id,
    )
    db.add(pv)
    db.commit()
    db.refresh(pv)
    # Уведомляем электорат (группу или всех остальных)
    electorate = prompt_electorate_ids(db, pv)
    for uid in electorate:
        if uid != current_user.id:
            create_notification(db, uid, "prompt_new_version", f"Новая версия промпта ({req.prompt_type} v{next_no})",
                                "Проголосуйте за на вкладке промптов: одобренная большинством версия станет умолчанием.", "/prompts")
    db.commit()
    item = _out(db, pv)
    item.pop("_voters", None)
    item["my_vote"] = None
    return item


@router.post("/{prompt_version_id}/vote")
def vote_prompt(prompt_version_id: int, req: schemas.PromptVoteRequest, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    pv = db.query(models.PromptVersion).filter(models.PromptVersion.id == prompt_version_id).first()
    if not pv:
        raise HTTPException(status_code=404, detail="Версия промпта не найдена")
    if req.choice not in ("yes", "no"):
        raise HTTPException(status_code=400, detail="Голос должен быть yes или no")
    electorate = prompt_electorate_ids(db, pv)
    if current_user.id not in electorate:
        raise HTTPException(status_code=403, detail="Голосовать могут только участники контура этой версии (группа или все пользователи для глобальной)")
    vote = db.query(models.PromptVote).filter(
        models.PromptVote.prompt_version_id == pv.id, models.PromptVote.user_id == current_user.id,
    ).first()
    if vote:
        vote.choice = req.choice
    else:
        vote = models.PromptVote(prompt_version_id=pv.id, user_id=current_user.id, choice=req.choice)
        db.add(vote)
    db.commit()
    was_approved = is_prompt_approved(db, pv)
    if was_approved and pv.created_by_id and pv.created_by_id != current_user.id:
        create_notification(db, pv.created_by_id, "prompt_approved", f"Промпт одобрен большинством ({pv.prompt_type} v{pv.version_number})",
                            "Новая версия принята и может использоваться как умолчание.", "/prompts")
        db.commit()
    item = _out(db, pv)
    item.pop("_voters", None)
    item["my_vote"] = req.choice
    return item
