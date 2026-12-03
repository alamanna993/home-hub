"""Today's scripture for the dashboard, from the offline Bible (same passage Emerald gives for 'daily'), in each
person's own choice of version. Everything here reads the local SQLite copy: no internet needed."""
import datetime
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import bible
from auth import get_current_user
from database import get_db
from models import User

router = APIRouter(prefix="/bible", tags=["bible"])
logger = logging.getLogger("homehub")


@router.get("/daily")
def daily_verse(version: Optional[str] = None, user: User = Depends(get_current_user)):
    """{"available": false} on an install without the offline Bible, so the dashboard simply hides the card."""
    if not bible.available():
        return {"available": False}
    chosen = bible.normalize(version) or bible.normalize(user.bible_version) or bible.label(bible.DEFAULT)
    # Today's passage; if it can't be read (a gap in one version, a bad reference), the next one on the list,
    # so the card is never blank because of one passage
    today = datetime.date.today()
    for ahead in range(len(bible.DAILY)):
        ref = bible.daily_reference(today + datetime.timedelta(days=ahead))
        for code in dict.fromkeys((chosen, bible.label(bible.DEFAULT))):
            try:
                return {"available": True, "chosen": chosen, **bible.passage(ref, code)}
            except bible.BibleError as e:
                logger.warning("Verse of the day: %s (%s) couldn't be read: %s", ref, code, e)
    return {"available": False}


@router.get("/versions")
def versions(user: User = Depends(get_current_user)):
    if not bible.available():
        return {"available": False, "versions": [], "chosen": None}
    return {"available": True, "versions": bible.versions_list(),
            "chosen": bible.normalize(user.bible_version) or bible.label(bible.DEFAULT)}


class VersionIn(BaseModel):
    version: str


@router.put("/version")
def set_version(data: VersionIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """This person's Bible version: the verse of the day, and what Emerald quotes for them unless they ask otherwise."""
    if getattr(user, "via_key", False):
        raise HTTPException(status_code=400, detail="Choose a version from your own sign-in")
    code = bible.normalize(data.version)
    if not code:
        raise HTTPException(status_code=400, detail=f"{data.version} isn't one of the stored versions")
    row = db.get(User, user.id)
    row.bible_version = code
    db.commit()
    return {"chosen": code}
