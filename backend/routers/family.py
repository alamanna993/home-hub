from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional
from datetime import date
from database import get_db
from models import FamilyMember, Chore

router = APIRouter(prefix="/family", tags=["family"])


class MemberCreate(BaseModel):
    name: str
    icon: Optional[str] = None
    color: Optional[str] = None
    photo_url: Optional[str] = None
    birthday: Optional[date] = None
    earns_coins: Optional[bool] = None


class MemberUpdate(BaseModel):
    name: Optional[str] = None
    icon: Optional[str] = None
    color: Optional[str] = None
    photo_url: Optional[str] = None   # send "" to remove the photo
    birthday: Optional[date] = None   # send null to remove it
    earns_coins: Optional[bool] = None


def member_to_dict(m: FamilyMember) -> dict:
    return {"id": m.id, "name": m.name, "icon": m.icon, "color": m.color, "photo_url": m.photo_url,
            "birthday": m.birthday.isoformat() if m.birthday else None, "earns_coins": bool(m.earns_coins)}


@router.get("/")
def list_members(db: Session = Depends(get_db)):
    return [member_to_dict(m) for m in db.query(FamilyMember).order_by(FamilyMember.name).all()]


@router.post("/", status_code=201)
def create_member(data: MemberCreate, db: Session = Depends(get_db)):
    name = data.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Name is required")
    if db.query(FamilyMember).filter(FamilyMember.name.ilike(name)).first():
        raise HTTPException(status_code=400, detail="That family member already exists")
    member = FamilyMember(name=name, icon=data.icon, color=data.color, photo_url=data.photo_url, birthday=data.birthday,
                          earns_coins=bool(data.earns_coins))
    db.add(member)
    db.commit()
    db.refresh(member)
    return member_to_dict(member)


@router.patch("/{member_id}")
def update_member(member_id: int, data: MemberUpdate, db: Session = Depends(get_db)):
    member = db.query(FamilyMember).filter(FamilyMember.id == member_id).first()
    if not member:
        raise HTTPException(status_code=404, detail="Family member not found")
    updates = data.model_dump(exclude_unset=True)
    if "name" in updates and not (updates["name"] or "").strip():
        raise HTTPException(status_code=400, detail="Name cannot be empty")
    new_name = updates.pop("name", None)
    if updates.get("birthday") and updates["birthday"] > date.today():
        raise HTTPException(status_code=400, detail="That birthday is in the future")
    for field, value in updates.items():
        value = value.strip() if isinstance(value, str) else value
        setattr(member, field, (value or None) if field == "photo_url" else value)
    # Renaming a person carries their chores, check-offs (and coins), turns and calendar "Who" with them
    if new_name is not None:
        rename_member(db, member, new_name)
    db.commit()
    db.refresh(member)
    return member_to_dict(member)


@router.delete("/{member_id}")
def delete_member(member_id: int, db: Session = Depends(get_db)):
    member = db.query(FamilyMember).filter(FamilyMember.id == member_id).first()
    if not member:
        raise HTTPException(status_code=404, detail="Family member not found")
    db.delete(member)
    db.commit()
    return {"ok": True}


def rename_member(db: Session, member: FamilyMember, new_name: str) -> None:
    """Rename a person and carry everything that names them along: chores (and stand-ins), check-offs, and the
    "Who" on calendar events. The caller commits."""
    from models import CalendarEvent, ChoreCompletion
    new_name = (new_name or "").strip()[:100]
    if not new_name:
        raise HTTPException(status_code=400, detail="Name cannot be empty")
    clash = db.query(FamilyMember).filter(FamilyMember.name.ilike(new_name), FamilyMember.id != member.id).first()
    if clash:
        raise HTTPException(status_code=400, detail=f"Someone in the family is already called {clash.name}")
    old = member.name
    member.name = new_name
    if old == new_name:
        return
    # row by row (not bulk updates), so Emerald's Undo sees every change
    for c in db.query(Chore).filter((Chore.assigned_to == old) | (Chore.override_assigned_to == old)).all():
        if c.assigned_to == old:
            c.assigned_to = new_name
        if c.override_assigned_to == old:
            c.override_assigned_to = new_name
    for done in db.query(ChoreCompletion).filter(ChoreCompletion.completed_by == old).all():
        done.completed_by = new_name
    for ev in db.query(CalendarEvent).filter(CalendarEvent.people.isnot(None)).all():
        if ev.people and old in ev.people:
            ev.people = [new_name if p == old else p for p in ev.people]
    for c in db.query(Chore).filter(Chore.rotation.isnot(None)).all():
        if c.rotation and old in c.rotation:
            c.rotation = [new_name if p == old else p for p in c.rotation]
