"""Assistants (John, Honey) logging to the private diary of the person who linked them.

Two locks: the bots' internal key (which alone is refused by the diary) AND a per-person token that only exists
because that person asked for a code in their own signed-in HomeHub and gave it to their assistant. The token
reaches exactly one person's diary, through the same tools Emerald uses; nothing else in HomeHub."""
import hashlib
import re
import secrets
import time
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from models import AssistantLink, DiaryProfile, FamilyMember, User


def bot_only(user: User = Depends(get_current_user)) -> User:
    if not getattr(user, "via_key", False):
        raise HTTPException(status_code=403, detail="For the assistants' own use")
    return user


router = APIRouter(prefix="/assistant-diary", tags=["assistant-diary"], dependencies=[Depends(bot_only)])


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _name(db: Session, user: User) -> str:
    fm = db.get(FamilyMember, user.family_member_id) if user.family_member_id else None
    return fm.name if fm else user.username


def _link(db: Session, token: Optional[str]) -> AssistantLink:
    if not token or len(token) < 20:
        raise HTTPException(status_code=401, detail="Not linked to anyone's diary")
    link = db.query(AssistantLink).filter(AssistantLink.token_hash == _hash(token)).first()
    if not link:
        raise HTTPException(status_code=401, detail="That link was removed - ask for a new code in HomeHub")
    return link


class LinkIn(BaseModel):
    code: str
    assistant: str


@router.post("/link")
def link(body: LinkIn, db: Session = Depends(get_db)):
    import diary_chat
    code = (body.code or "").strip()
    assistant = re.sub(r"[^A-Za-z0-9 ._-]", "", body.assistant or "")[:40].strip() or "Assistant"
    hit = diary_chat._CODES.pop(code, None) if re.fullmatch(r"\d{6}", code) else None
    if not hit or hit[1] < time.time():
        raise HTTPException(status_code=400, detail="That code didn't work. Get a new one in HomeHub: Food diary > "
                                                    "Goals and settings > Your assistant (codes last 15 minutes).")
    user = db.get(User, hit[0])
    if not user or not db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first():
        raise HTTPException(status_code=400, detail="Set up the food diary in HomeHub first")
    # one link per person and assistant: linking again replaces the old token
    db.query(AssistantLink).filter(AssistantLink.user_id == user.id, AssistantLink.assistant == assistant).delete()
    token = secrets.token_urlsafe(32)
    db.add(AssistantLink(user_id=user.id, assistant=assistant, token_hash=_hash(token)))
    db.commit()
    return {"ok": True, "token": token, "person": _name(db, user)}


@router.get("/whoami")
def whoami(x_assistant_token: Optional[str] = Header(None), db: Session = Depends(get_db)):
    link = _link(db, x_assistant_token)
    user = db.get(User, link.user_id)
    return {"ok": True, "person": _name(db, user), "assistant": link.assistant}


class ToolIn(BaseModel):
    tool: str
    args: dict = {}


@router.post("/tool")
async def tool(body: ToolIn, x_assistant_token: Optional[str] = Header(None), db: Session = Depends(get_db)):
    import diary_chat
    link = _link(db, x_assistant_token)
    if body.tool not in diary_chat.DIARY_NAMES:
        raise HTTPException(status_code=400, detail=f"Unknown tool {body.tool}")
    diary_chat.bind(link.user_id)
    try:
        out = await diary_chat.run(body.tool, body.args or {}, db)
    finally:
        diary_chat.bind(None)
    link.last_used_at = datetime.utcnow()
    db.commit()
    return {"ok": True, "result": out}
