from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, joinedload
from typing import List, Optional
from datetime import datetime, timedelta

from app.database import get_db
from app.auth import get_current_user
from app.crud import create_notification, notify_all_except, user_can_view_task
from app import schemas, models

router = APIRouter(prefix="/seasons", tags=["seasons"])


def _season_out(db: Session, season, current_user_id: int) -> dict:
    links = (
        db.query(models.SeasonSubject)
        .options(joinedload(models.SeasonSubject.subject))
        .filter(models.SeasonSubject.season_id == season.id)
        .all()
    )
    subjects = [
        {
            "id": link.subject.id,
            "name": link.subject.name,
            "description": link.subject.description,
            "code": link.subject.code,
            "color": link.subject.color,
            "created_by_id": link.subject.created_by_id,
            "created_at": link.subject.created_at,
        }
        for link in links if link.subject
    ]
    subject_ids = [link.subject_id for link in links]
    tasks_count = 0
    if subject_ids:
        tasks_count = db.query(models.Task).filter(models.Task.subject_id.in_(subject_ids)).count()
    votes = db.query(models.SeasonVote).filter(models.SeasonVote.season_id == season.id).all()
    votes_yes = sum(1 for v in votes if v.choice == "yes")
    votes_total = season.votes_total or db.query(models.User).count() or 0
    return {
        "id": season.id,
        "name": season.name,
        "start_date": season.start_date,
        "end_date": season.end_date,
        "is_active": season.is_active,
        "status": season.status or ("active" if season.is_active else "pending"),
        "created_by_id": season.created_by_id,
        "votes_yes": votes_yes,
        "votes_total": votes_total,
        "voted_by_me": any(v.user_id == current_user_id for v in votes),
        "my_choice": next((v.choice for v in votes if v.user_id == current_user_id), None),
        "created_at": season.created_at,
        "subjects": subjects,
        "subject_ids": subject_ids,
        "tasks_count": tasks_count,
    }


def _activate(db: Session, season):
    """Активация сезона (единогласное одобрение): предыдущий завершается, рейтинг с нуля."""
    now = datetime.utcnow()
    others = db.query(models.Season).filter(models.Season.id != season.id, models.Season.is_active == True).all()  # noqa: E712
    for other in others:
        other.is_active = False
        other.status = "completed"
        other.end_date = now  # окно предыдущего сезона заканчивается в момент старта нового
        db.add(other)
    season.is_active = True
    season.status = "active"
    season.start_date = now
    season.end_date = now + timedelta(days=120)
    db.add(season)
    db.query(models.User).update({models.User.current_season_rating: 0})
    db.flush()
    for u in db.query(models.User).all():
        create_notification(
            db, u.id, "season_started",
            f"Новый сезон начался: {season.name}",
            "Сезон активирован голосованием всех участников. Рейтинг нового сезона с нуля.",
            "/seasons",
        )


@router.get("/", response_model=List[schemas.SeasonOut])
def list_seasons(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    seasons = db.query(models.Season).order_by(models.Season.id.desc()).all()
    return [_season_out(db, s, current_user.id) for s in seasons]


@router.get("/active", response_model=schemas.SeasonOut)
def get_active_season(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    season = db.query(models.Season).filter(models.Season.is_active == True).first()  # noqa: E712
    if not season:
        raise HTTPException(status_code=404, detail="Активного сезона нет")
    return _season_out(db, season, current_user.id)


@router.get("/hall-of-fame")
def hall_of_fame(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Зал славы: завершённые сезоны, топ-3 участников и лучшая сдача сезона."""
    from sqlalchemy import func, desc as _desc
    finished = (
        db.query(models.Season)
        .filter(models.Season.status == "completed")
        .order_by(models.Season.end_date.desc())
        .all()
    )
    out = []
    for season in finished:
        totals = (
            db.query(models.Submission.user_id, func.coalesce(func.sum(models.Submission.final_score), 0).label("total"))
            .filter(
                models.Submission.status == models.SubmissionStatus.DONE,
                models.Submission.checked_at >= season.start_date,
                models.Submission.checked_at <= season.end_date,
            )
            .group_by(models.Submission.user_id)
            .order_by(_desc("total"))
            .limit(3)
            .all()
        )
        podium = []
        for i, (uid, total) in enumerate(totals, 1):
            u = db.query(models.User).filter(models.User.id == uid).first()
            podium.append({"place": i, "user_id": uid, "username": u.username if u else None, "rating": int(total or 0)})
        best = (
            db.query(models.Submission)
            .filter(
                models.Submission.status == models.SubmissionStatus.DONE,
                models.Submission.checked_at >= season.start_date,
                models.Submission.checked_at <= season.end_date,
            )
            .order_by(models.Submission.final_score.desc())
            .first()
        )
        author = db.query(models.User).filter(models.User.id == best.user_id).first() if best else None
        task = db.query(models.Task).filter(models.Task.id == best.task_id).first() if best else None
        out.append({
            "id": season.id, "name": season.name,
            "start_date": season.start_date.isoformat() if season.start_date else None,
            "end_date": season.end_date.isoformat() if season.end_date else None,
            "podium": podium,
            "best_submission": (
                {"submission_id": best.id, "username": author.username if author else None,
                 "task_title": (task.title if task and user_can_view_task(db, task, current_user.id) else None), "final_score": best.final_score}
                if best else None
            ),
        })
    return out


@router.post("/", response_model=schemas.SeasonOut, status_code=status.HTTP_201_CREATED)
def propose_new_season(
    payload: Optional[schemas.SeasonCreate] = None,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Предложить новый сезон. Он активируется, когда проголосуют «за» все пользователи."""
    now = datetime.utcnow()
    name = (payload.name if payload else None) or f"Сезон {db.query(models.Season).count() + 1}"
    total_users = db.query(models.User).count() or 1
    season = models.Season(
        name=name,
        start_date=now,
        end_date=now + timedelta(days=120),
        is_active=False,
        status="pending",
        created_by_id=current_user.id,
        votes_total=total_users,
    )
    db.add(season)
    db.flush()
    db.add(models.SeasonVote(season_id=season.id, user_id=current_user.id, choice="yes"))
    db.flush()
    notify_all_except(
        db, current_user.id, "season_proposed",
        f"Предложен новый сезон: {name}",
        "Проголосуйте за начало нового сезона на странице «Сезоны».",
        "/seasons",
    )
    if total_users <= 1:
        _activate(db, season)
    db.commit()
    db.refresh(season)
    return _season_out(db, season, current_user.id)


@router.post("/{season_id}/vote", response_model=schemas.SeasonOut)
def vote_for_season(
    season_id: int,
    payload: schemas.SeasonVoteRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    season = db.query(models.Season).filter(models.Season.id == season_id).first()
    if not season:
        raise HTTPException(status_code=404, detail="Сезон не найден")
    if season.status != "pending":
        raise HTTPException(status_code=400, detail="Голосование по этому сезону уже завершено")
    if payload.choice not in ("yes", "no"):
        raise HTTPException(status_code=400, detail="Голос должен быть yes или no")
    vote = (
        db.query(models.SeasonVote)
        .filter(models.SeasonVote.season_id == season_id, models.SeasonVote.user_id == current_user.id)
        .first()
    )
    if vote:
        vote.choice = payload.choice
    else:
        vote = models.SeasonVote(season_id=season_id, user_id=current_user.id, choice=payload.choice)
        db.add(vote)
    db.flush()

    if season.created_by_id and season.created_by_id != current_user.id:
        create_notification(
            db, season.created_by_id, "season_vote",
            f"Голос за сезон «{season.name}»: {payload.choice}",
            None,
            "/seasons",
        )

    yes_count = (
        db.query(models.SeasonVote)
        .filter(models.SeasonVote.season_id == season_id, models.SeasonVote.choice == "yes")
        .count()
    )
    total = season.votes_total or db.query(models.User).count()
    if total and yes_count >= total:
        _activate(db, season)
    db.commit()
    db.refresh(season)
    return _season_out(db, season, current_user.id)


@router.delete("/{season_id}", response_model=schemas.SeasonOut)
def cancel_season_proposal(
    season_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    season = db.query(models.Season).filter(models.Season.id == season_id).first()
    if not season:
        raise HTTPException(status_code=404, detail="Сезон не найден")
    if season.status != "pending":
        raise HTTPException(status_code=400, detail="Можно отменить только ожидающий голосования сезон")
    if season.created_by_id != current_user.id:
        raise HTTPException(status_code=403, detail="Отменить может только автор предложения")
    season.status = "rejected"
    db.add(season)
    db.commit()
    db.refresh(season)
    return _season_out(db, season, current_user.id)


@router.get("/{season_id}", response_model=schemas.SeasonOut)
def get_season(season_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    season = db.query(models.Season).filter(models.Season.id == season_id).first()
    if not season:
        raise HTTPException(status_code=404, detail="Сезон не найден")
    return _season_out(db, season, current_user.id)


@router.post("/{season_id}/subjects", response_model=schemas.SeasonOut)
def add_subject_to_season(
    season_id: int,
    payload: schemas.SeasonSubjectCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    season = db.query(models.Season).filter(models.Season.id == season_id).first()
    if not season:
        raise HTTPException(status_code=404, detail="Сезон не найден")
    subject = db.query(models.Subject).filter(models.Subject.id == payload.subject_id).first()
    if not subject:
        raise HTTPException(status_code=404, detail="Предмет не найден")
    existing = (
        db.query(models.SeasonSubject)
        .filter(models.SeasonSubject.season_id == season_id, models.SeasonSubject.subject_id == payload.subject_id)
        .first()
    )
    if not existing:
        db.add(models.SeasonSubject(season_id=season_id, subject_id=payload.subject_id))
        db.commit()
    return _season_out(db, season, current_user.id)


@router.delete("/{season_id}/subjects/{subject_id}", response_model=schemas.SeasonOut)
def remove_subject_from_season(
    season_id: int,
    subject_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    season = db.query(models.Season).filter(models.Season.id == season_id).first()
    if not season:
        raise HTTPException(status_code=404, detail="Сезон не найден")
    db.query(models.SeasonSubject).filter(
        models.SeasonSubject.season_id == season_id,
        models.SeasonSubject.subject_id == subject_id,
    ).delete()
    db.commit()
    return _season_out(db, season, current_user.id)
