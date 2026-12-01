"""Today's scripture for the dashboard, from the offline Bible (same passage Emerald gives for 'daily')."""
from typing import Optional

from fastapi import APIRouter

import bible

router = APIRouter(prefix="/bible", tags=["bible"])


@router.get("/daily")
def daily_verse(version: Optional[str] = None):
    """{"available": false} on an install without the offline Bible, so the dashboard simply hides the card."""
    if not bible.available():
        return {"available": False}
    try:
        return {"available": True, **bible.passage(bible.daily_reference(), version)}
    except bible.BibleError:
        return {"available": False}
