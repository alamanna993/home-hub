"""The family reward shop: chores pay coins, kids spend them here, a grown-up says yes or no.

Coins are never a stored number. A balance is what the person's check-offs paid, plus their coin book
(holds for rewards they asked for, and coins a grown-up gave or took). So undoing a check-off takes its
coins back on its own, and saying no to a request gives the held coins back by removing the hold."""
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from models import ChoreCompletion, CoinEntry, FamilyMember, Reward, RewardRequest, User

router = APIRouter(prefix="/rewards", tags=["rewards"])

MAX_COST = 1000
MAX_REWARDS = 40


def grown_up(user: User = Depends(get_current_user)) -> User:
    """Saying yes, changing the shop and giving coins: a person's own sign-in, not the kitchen wall's shared one."""
    if getattr(user, "via_key", False) or (user.account_kind or "person") == "service":
        raise HTTPException(status_code=403, detail="A grown-up needs to do this from their own sign-in")
    return user


def balance(db: Session, m: FamilyMember) -> int:
    from_chores = (db.query(func.coalesce(func.sum(ChoreCompletion.coins), 0))
                   .filter(ChoreCompletion.completed_by == m.name).scalar())
    book = db.query(func.coalesce(func.sum(CoinEntry.amount), 0)).filter(CoinEntry.member_id == m.id).scalar()
    return int(from_chores or 0) + int(book or 0)


def _reward(r: Reward) -> dict:
    return {"id": r.id, "title": r.title, "icon": r.icon, "cost": r.cost}


def _request(q: RewardRequest, names: dict[int, str]) -> dict:
    return {"id": q.id, "member_id": q.member_id, "member": names.get(q.member_id), "reward_id": q.reward_id,
            "title": q.title, "icon": q.icon, "cost": q.cost, "status": q.status, "decided_by": q.decided_by,
            "created_at": q.created_at.isoformat() if q.created_at else None,
            "decided_at": q.decided_at.isoformat() if q.decided_at else None}


@router.get("/")
def shop(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Everything the wall and the parents' page need: the shop, each earner's coins, and the requests."""
    members = db.query(FamilyMember).order_by(FamilyMember.name).all()
    names = {m.id: m.name for m in members}
    waiting = (db.query(RewardRequest).filter(RewardRequest.status == "waiting")
               .order_by(RewardRequest.created_at).all())
    recent = (db.query(RewardRequest).filter(RewardRequest.status != "waiting")
              .order_by(RewardRequest.decided_at.desc()).limit(10).all())
    return {
        "rewards": [_reward(r) for r in db.query(Reward).order_by(Reward.cost, Reward.title).all()],
        "balances": [{"member_id": m.id, "name": m.name, "icon": m.icon, "photo_url": m.photo_url, "color": m.color,
                      "coins": balance(db, m)} for m in members if m.earns_coins],
        "waiting": [_request(q, names) for q in waiting],
        "recent": [_request(q, names) for q in recent],
        "can_decide": not getattr(user, "via_key", False) and (user.account_kind or "person") != "service",
    }


class RewardIn(BaseModel):
    title: Optional[str] = None
    icon: Optional[str] = None
    cost: Optional[int] = None


def _check(data: RewardIn, new: bool) -> dict:
    out = data.model_dump(exclude_unset=True)
    if "title" in out or new:
        out["title"] = (out.get("title") or "").strip()[:120]
        if not out["title"]:
            raise HTTPException(status_code=400, detail="Give the reward a name")
    if "cost" in out or new:
        if out.get("cost") is None or not 1 <= out["cost"] <= MAX_COST:
            raise HTTPException(status_code=400, detail=f"The cost is 1 to {MAX_COST} coins")
    if "icon" in out:
        out["icon"] = (out["icon"] or "").strip()[:50] or None
    return out


@router.post("/", status_code=201)
def add_reward(data: RewardIn, db: Session = Depends(get_db), _: User = Depends(grown_up)):
    if db.query(Reward).count() >= MAX_REWARDS:
        raise HTTPException(status_code=400, detail=f"The shop holds up to {MAX_REWARDS} rewards")
    r = Reward(**_check(data, True))
    db.add(r)
    db.commit()
    db.refresh(r)
    return _reward(r)


@router.patch("/{reward_id}")
def edit_reward(reward_id: int, data: RewardIn, db: Session = Depends(get_db), _: User = Depends(grown_up)):
    r = db.get(Reward, reward_id)
    if not r:
        raise HTTPException(status_code=404, detail="Reward not found")
    for k, v in _check(data, False).items():
        setattr(r, k, v)
    db.commit()
    return _reward(r)


@router.delete("/{reward_id}")
def remove_reward(reward_id: int, db: Session = Depends(get_db), _: User = Depends(grown_up)):
    """Requests already made keep their name and cost, so a waiting one can still be answered."""
    r = db.get(Reward, reward_id)
    if not r:
        raise HTTPException(status_code=404, detail="Reward not found")
    db.delete(r)
    db.commit()
    return {"ok": True}


class AskIn(BaseModel):
    member_id: int


@router.post("/{reward_id}/ask", status_code=201)
def ask(reward_id: int, data: AskIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """A kid asks for a reward (from the wall, no PIN). The coins are held right away, so nobody overspends."""
    r = db.get(Reward, reward_id)
    m = db.get(FamilyMember, data.member_id)
    if not r or not m:
        raise HTTPException(status_code=404, detail="Not found")
    if not m.earns_coins:
        raise HTTPException(status_code=400, detail=f"{m.name} doesn't collect coins")
    if db.query(RewardRequest).filter(RewardRequest.member_id == m.id, RewardRequest.reward_id == r.id,
                                      RewardRequest.status == "waiting").first():
        raise HTTPException(status_code=400, detail="Already asked. Waiting for a grown-up")
    have = balance(db, m)
    if have < r.cost:
        raise HTTPException(status_code=400, detail=f"{m.name} needs {r.cost - have} more coins")
    q = RewardRequest(member_id=m.id, reward_id=r.id, title=r.title, icon=r.icon, cost=r.cost)
    db.add(q)
    db.flush()
    db.add(CoinEntry(member_id=m.id, amount=-r.cost, reason=f"Asked for {r.title}", request_id=q.id,
                     created_by=user.username))
    db.commit()
    return _request(q, {m.id: m.name})


def _waiting(db: Session, request_id: int) -> RewardRequest:
    q = db.get(RewardRequest, request_id)
    if not q:
        raise HTTPException(status_code=404, detail="Request not found")
    if q.status != "waiting":
        raise HTTPException(status_code=400, detail="That one has already been answered")
    return q


def _give_back(db: Session, q: RewardRequest) -> None:
    for e in db.query(CoinEntry).filter(CoinEntry.request_id == q.id).all():
        db.delete(e)


class DecideIn(BaseModel):
    yes: bool


@router.post("/requests/{request_id}/decide")
def decide(request_id: int, data: DecideIn, db: Session = Depends(get_db), user: User = Depends(grown_up)):
    """Yes keeps the held coins. No gives them back."""
    q = _waiting(db, request_id)
    if not data.yes:
        _give_back(db, q)
    q.status = "yes" if data.yes else "no"
    me = db.get(FamilyMember, user.family_member_id) if user.family_member_id else None
    q.decided_by = me.name if me else user.username
    q.decided_at = datetime.utcnow()
    db.commit()
    m = db.get(FamilyMember, q.member_id)
    return _request(q, {q.member_id: m.name if m else None})


@router.post("/requests/{request_id}/cancel")
def cancel(request_id: int, db: Session = Depends(get_db)):
    """The kid changed their mind before anyone answered: the coins come back."""
    q = _waiting(db, request_id)
    _give_back(db, q)
    db.delete(q)
    db.commit()
    return {"ok": True}


class CoinsIn(BaseModel):
    member_id: int
    amount: int
    reason: Optional[str] = None


@router.post("/coins")
def give_coins(data: CoinsIn, db: Session = Depends(get_db), user: User = Depends(grown_up)):
    """A grown-up gives (or takes away) coins by hand: a bonus, a fix."""
    m = db.get(FamilyMember, data.member_id)
    if not m:
        raise HTTPException(status_code=404, detail="Person not found")
    if not data.amount or abs(data.amount) > MAX_COST:
        raise HTTPException(status_code=400, detail=f"Give or take 1 to {MAX_COST} coins")
    if balance(db, m) + data.amount < 0:
        raise HTTPException(status_code=400, detail=f"{m.name} only has {balance(db, m)} coins")
    reason = (data.reason or "").strip()[:200] or ("Bonus" if data.amount > 0 else "Taken away")
    db.add(CoinEntry(member_id=m.id, amount=data.amount, reason=reason, created_by=user.username))
    db.commit()
    return {"member_id": m.id, "coins": balance(db, m)}
