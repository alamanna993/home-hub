"""Signing in.

Two ways in, depending on how HomeHub was reached:
- Through the Cloudflare tunnel (from the internet): the Cloudflare sign-in is the HomeHub sign-in. The email it carries
  picks the login an admin linked to it; no password here.
- On the home network (or Tailscale): a password, then a 6-digit code from an authenticator app. This needs no
  internet, so HomeHub still works when the internet is down. Someone without 2FA yet sets it up right then.
The bots use the internal API key and are not affected."""
import re
import time
from collections import defaultdict, deque
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session

import cf_access
import mfa
from auth import (
    active, cf_user, clear_session_cookie, decode_token, get_current_user, hash_password, note_pending_email,
    oauth2_scheme, require_admin, session_from_cookie, session_token, set_session_cookie, start_session, touch,
    unlinked, verify_password,
)
from database import get_db
from models import CfPendingEmail, LoginSession, Setting, User

router = APIRouter(prefix="/auth", tags=["auth"])
MIN_PASSWORD = 6


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


class UserCreate(BaseModel):
    username: str
    password: str
    role: str = "member"  # admin | member
    email: Optional[str] = None


# ---------------------------------------------------------------------------
# Sign-in throttle: by address and by login name (an address can be faked on the home network; a name can't hide)
# ---------------------------------------------------------------------------
MAX_FAILURES = 10
FAILURE_WINDOW = 15 * 60     # seconds
_failures: dict[str, deque] = defaultdict(deque)


def _client_ip(request: Request) -> str:
    return cf_access.client_ip(request)


def _recent_failures(key: str) -> deque:
    q = _failures[key]
    cutoff = time.time() - FAILURE_WINDOW
    while q and q[0] < cutoff:
        q.popleft()
    return q


def _throttled(request: Request, username: str) -> bool:
    return (len(_recent_failures("ip:" + _client_ip(request))) >= MAX_FAILURES
            or len(_recent_failures("user:" + (username or "").lower())) >= MAX_FAILURES)


def _failed(request: Request, username: str) -> None:
    now = time.time()
    _recent_failures("ip:" + _client_ip(request)).append(now)
    _recent_failures("user:" + (username or "").lower()).append(now)


def _cleared(request: Request, username: str) -> None:
    _recent_failures("ip:" + _client_ip(request)).clear()
    _recent_failures("user:" + (username or "").lower()).clear()


TOO_MANY = HTTPException(status_code=429, detail="Too many wrong tries. Wait a few minutes, then try again.")


def _require_2fa(db: Session) -> bool:
    row = db.query(Setting).filter(Setting.key == "require_local_2fa").first()
    return (row.value if row and row.value is not None else "true") != "false"


def _member_out(db: Session, user: User) -> dict | None:
    from models import FamilyMember
    m = db.get(FamilyMember, user.family_member_id) if user.family_member_id else None
    return {"id": m.id, "name": m.name, "icon": m.icon, "color": m.color, "photo_url": m.photo_url} if m else None


def _user_out(user: User, db: Session) -> dict:
    return {"username": user.username, "role": user.role or "admin", "email": user.email,
            "two_factor": mfa.enabled(user), "must_change_password": bool(user.must_change_password),
            "account_kind": user.account_kind or "person", "member": _member_out(db, user)}


def _signed_in(user: User, session: LoginSession) -> dict:
    return {"access_token": session_token(user, session), "token_type": "bearer",
            "username": user.username, "role": user.role or "admin",
            "must_change_password": bool(user.must_change_password)}


def _start(db: Session, request: Request, response: Response, user: User) -> dict:
    session, secret = start_session(db, user, request.headers.get("user-agent"))
    set_session_cookie(response, request, session, secret)
    return _signed_in(user, session)


# ---------------------------------------------------------------------------
@router.get("/mode")
def mode(request: Request, db: Session = Depends(get_db)):
    """How this device signs in: 'cloudflare' (and as whom) or 'local' (password + code)."""
    if cf_access.via_tunnel(request):
        user, email = cf_user(db, request)
        if email and not user:
            note_pending_email(db, email)
        return {"mode": "cloudflare", "email": email, "linked": bool(user), "username": user.username if user else None,
                "logout_url": cf_access.logout_url()}
    return {"mode": "local", "two_factor_required": _require_2fa(db)}


@router.post("/login")
def login(request: Request, response: Response, form: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    if cf_access.via_tunnel(request) or not cf_access.local_request(request):
        # Passwords are for the home network (and Tailscale); from the internet the Cloudflare sign-in is the way in
        raise HTTPException(status_code=403, detail="From the internet you sign in with Cloudflare, not a password.")
    if _throttled(request, form.username):
        raise TOO_MANY
    user = db.query(User).filter(User.username == form.username).first()
    if not user or not verify_password(form.password, user.hashed_password):
        _failed(request, form.username)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Incorrect username or password")
    if mfa.enabled(user):
        return {"mfa_required": True, "mfa_token": mfa.step_token(user, "code"), "username": user.username}
    if _require_2fa(db):
        return {"mfa_setup_required": True, "mfa_token": mfa.step_token(user, "setup"), "username": user.username}
    _cleared(request, form.username)
    return _start(db, request, response, user)


class CodeIn(BaseModel):
    mfa_token: str
    code: str


@router.post("/login/mfa")
def login_code(data: CodeIn, request: Request, response: Response, db: Session = Depends(get_db)):
    """The second step: a code from the authenticator app, or one of the recovery codes."""
    user, err = mfa.read_step(db, data.mfa_token, "code")
    if not user:
        raise HTTPException(status_code=401, detail=err)
    if _throttled(request, user.username):
        raise TOO_MANY
    ok = mfa.check_code(user, data.code) or mfa.use_recovery_code(db, user, data.code)
    if not ok:
        _failed(request, user.username)
        raise HTTPException(status_code=401, detail="That code isn't right. Codes change every 30 seconds.")
    db.commit()
    mfa.finish_step(data.mfa_token)
    _cleared(request, user.username)
    out = _start(db, request, response, user)
    out["recovery_codes_left"] = mfa.recovery_left(db, user)
    return out


class StepIn(BaseModel):
    mfa_token: str


@router.post("/mfa/setup/start")
def setup_start(data: StepIn, db: Session = Depends(get_db)):
    """First sign-in without 2FA: a new authenticator key, as a QR code and as text."""
    user, err = mfa.read_step(db, data.mfa_token, "setup")
    if not user:
        raise HTTPException(status_code=401, detail=err)
    secret = mfa.new_secret(user)
    db.commit()
    return mfa.setup_details(user, secret)


@router.post("/mfa/setup/confirm")
def setup_confirm(data: CodeIn, request: Request, response: Response, db: Session = Depends(get_db)):
    """A code from the new key proves the app is set up: 2FA goes on, recovery codes are shown once, signed in."""
    user, err = mfa.read_step(db, data.mfa_token, "setup")
    if not user:
        raise HTTPException(status_code=401, detail=err)
    if not mfa.check_code(user, data.code, pending=True):
        raise HTTPException(status_code=401, detail="That code isn't right. Check the app shows HomeHub, and try the newest code.")
    user.totp_enabled_at = datetime.utcnow()
    codes = mfa.new_recovery_codes(db, user)
    db.commit()
    mfa.finish_step(data.mfa_token)
    _cleared(request, user.username)
    out = _start(db, request, response, user)
    out["recovery_codes"] = codes
    return out


@router.post("/resume")
def resume(request: Request, response: Response, token: Optional[str] = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    """A fresh token for a device that is still signed in: from its session cookie, by upgrading a token from
    before device sessions existed, or (through Cloudflare) from the Cloudflare sign-in itself."""
    if cf_access.via_tunnel(request):
        user, email = cf_user(db, request)
        if not email:
            raise HTTPException(status_code=401, detail="Not signed in")
        if not user:
            note_pending_email(db, email)
            raise unlinked(email)
        session = session_from_cookie(db, request)
        if session and session.user_id == user.id:
            touch(db, session)
            return _signed_in(user, session)
        return _start(db, request, response, user)
    session = session_from_cookie(db, request)
    if session:
        user = db.query(User).filter(User.id == session.user_id).first()
        if user:
            touch(db, session)
            return _signed_in(user, session)
    payload = decode_token(token) if token else None
    if payload and payload.get("mfa"):
        raise HTTPException(status_code=401, detail="Not signed in")
    if payload and payload.get("sid") is None and payload.get("sub"):
        user = db.query(User).filter(User.username == payload["sub"]).first()
        if user:
            return _start(db, request, response, user)
    if payload and payload.get("sid") is not None:
        # The cookie is gone (cleared, or Safari dropped it) but the token's session may still be good
        session = db.query(LoginSession).filter(LoginSession.id == payload["sid"]).first()
        user = db.query(User).filter(User.username == payload.get("sub")).first()
        if user and active(session) and session.user_id == user.id:
            touch(db, session)
            return _signed_in(user, session)
    raise HTTPException(status_code=401, detail="Not signed in")


@router.post("/logout")
def logout(request: Request, response: Response, token: Optional[str] = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    """Sign this device out: its session stops working everywhere, and the cookie goes. Through Cloudflare the
    answer also carries Cloudflare's sign-out address, so the next visit asks to sign in again."""
    session = None
    payload = decode_token(token) if token else None
    if payload and payload.get("sid") is not None:
        session = db.query(LoginSession).filter(LoginSession.id == payload["sid"]).first()
    session = session or session_from_cookie(db, request)
    if session and session.revoked_at is None:
        session.revoked_at = datetime.utcnow()
        db.commit()
    clear_session_cookie(response)
    return {"ok": True, "logout_url": cf_access.logout_url() if cf_access.via_tunnel(request) else None}


@router.get("/me")
def me(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    out = _user_out(current_user, db)
    out["via_cloudflare"] = bool(getattr(current_user, "via_cloudflare", False))
    return out


@router.get("/sessions")
def list_sessions(db: Session = Depends(get_db), current: User = Depends(get_current_user)):
    """Signed-in devices: everyone's for an admin, your own otherwise."""
    q = (db.query(LoginSession, User).join(User, User.id == LoginSession.user_id)
         .filter(LoginSession.revoked_at.is_(None), LoginSession.expires_at > datetime.utcnow()))
    if (current.role or "admin") != "admin":
        q = q.filter(LoginSession.user_id == current.id)
    rows = q.order_by(LoginSession.last_used_at.desc()).all()
    return [{"id": s.id, "username": u.username, "device": s.device, "created_at": s.created_at.isoformat(),
             "last_used_at": s.last_used_at.isoformat(), "expires_at": s.expires_at.isoformat(),
             "current": s.id == getattr(current, "session_id", None)} for s, u in rows]


@router.delete("/sessions/{session_id}")
def revoke_session(session_id: int, db: Session = Depends(get_db), current: User = Depends(get_current_user)):
    s = db.query(LoginSession).filter(LoginSession.id == session_id).first()
    if not s or (s.user_id != current.id and (current.role or "admin") != "admin"):
        raise HTTPException(status_code=404, detail="That device isn't signed in")
    if s.revoked_at is None:
        s.revoked_at = datetime.utcnow()
        db.commit()
    return {"ok": True, "current": s.id == getattr(current, "session_id", None)}


# ---------------------------------------------------------------------------
# Logins (admin)
def _clean_email(raw: Optional[str]) -> Optional[str]:
    e = (raw or "").strip().lower()
    if not e:
        return None
    if "@" not in e or len(e) > 200 or " " in e:
        raise HTTPException(status_code=400, detail="That email doesn't look right")
    return e


def _email_free(db: Session, email: Optional[str], user_id: Optional[int]) -> None:
    if email and db.query(User).filter(func.lower(User.email) == email, User.id != (user_id or -1)).first():
        raise HTTPException(status_code=400, detail="That email is already linked to another login")


def _sign_out_everywhere(db: Session, user_id: int) -> None:
    (db.query(LoginSession).filter(LoginSession.user_id == user_id, LoginSession.revoked_at.is_(None))
       .update({"revoked_at": datetime.utcnow()}, synchronize_session=False))


@router.get("/users")
def list_users(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return [{"id": u.id, "username": u.username, "role": u.role or "admin", "email": u.email,
             "two_factor": mfa.enabled(u), "must_change_password": bool(u.must_change_password),
             "account_kind": u.account_kind or "person", "family_member_id": u.family_member_id,
             "bot_login": bool(bot and bot.id == u.id)}
            for bot in [__import__("auth").bot_login(db)] for u in db.query(User).order_by(User.username).all()]


@router.post("/users", status_code=201)
def create_user(data: UserCreate, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    if data.role not in ("admin", "member"):
        raise HTTPException(status_code=400, detail="Role must be admin or member")
    if not data.username.strip() or len(data.password) < MIN_PASSWORD:
        raise HTTPException(status_code=400, detail="Username required and password must be 6+ characters")
    if db.query(User).filter(User.username == data.username.strip()).first():
        raise HTTPException(status_code=400, detail="Username already exists")
    email = _clean_email(data.email)
    _email_free(db, email, None)
    user = User(username=data.username.strip(), hashed_password=hash_password(data.password), role=data.role, email=email)
    db.add(user)
    if email:
        db.query(CfPendingEmail).filter(CfPendingEmail.email == email).delete()
    db.commit()
    return {"id": user.id, "username": user.username, "role": user.role, "email": user.email}


class UserPatch(BaseModel):
    role: Optional[str] = None
    email: Optional[str] = None       # "" unlinks
    family_member_id: Optional[int] = None   # null unlinks (send it explicitly)
    account_kind: Optional[str] = None       # person | service
    username: Optional[str] = None           # the login name
    display_name: Optional[str] = None       # the name HomeHub shows (their chore-chart person)


@router.patch("/users/{user_id}")
def update_user(user_id: int, data: UserPatch, db: Session = Depends(get_db), current: User = Depends(require_admin)):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if data.role is not None:
        if data.role not in ("admin", "member"):
            raise HTTPException(status_code=400, detail="Role must be admin or member")
        admins = db.query(User).filter((User.role == "admin") | (User.role.is_(None))).count()
        if data.role == "member" and (user.role or "admin") == "admin" and admins <= 1:
            raise HTTPException(status_code=400, detail="There has to be at least one admin")
        from auth import is_bot_login
        if data.role == "member" and is_bot_login(db, user):
            raise HTTPException(status_code=400, detail=f"The '{user.username}' login stays an admin (the chat bots act as it)")
        user.role = data.role
    if data.email is not None:
        email = _clean_email(data.email)
        _email_free(db, email, user.id)
        user.email = email
        if email:
            db.query(CfPendingEmail).filter(CfPendingEmail.email == email).delete()
    if data.username is not None:
        rename_login(db, user, data.username)
    sent = data.model_dump(exclude_unset=True)
    if "family_member_id" in sent:
        link_member(db, user, data.family_member_id)
    if data.account_kind is not None:
        if data.account_kind not in ("person", "service"):
            raise HTTPException(status_code=400, detail="Account type is person or service")
        user.account_kind = data.account_kind
    if data.display_name is not None:
        set_display_name(db, user, data.display_name)
    db.commit()
    return {"id": user.id, "username": user.username, "role": user.role or "admin", "email": user.email,
            "account_kind": user.account_kind or "person", "family_member_id": user.family_member_id}


LOGIN_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$")


def rename_login(db: Session, user: User, new: str) -> None:
    """Change the name typed to sign in. Signed-in devices stay signed in (their session says who they are)."""
    new = (new or "").strip()
    if new == user.username:
        return
    if not LOGIN_NAME.match(new):
        raise HTTPException(status_code=400, detail="A login name is 2 to 40 letters or numbers (dots, dashes and underscores are fine; no spaces)")
    if db.query(User).filter(func.lower(User.username) == new.lower(), User.id != user.id).first():
        raise HTTPException(status_code=400, detail=f"There's already a login called {new}")
    from auth import is_bot_login, pin_bot_login
    from models import ChangeSet, ChatMessage
    if is_bot_login(db, user):
        pin_bot_login(db, user)          # the bots keep acting as this login under its new name
    old_src, new_src = f"dashboard:{user.username}", f"dashboard:{new}"
    # their web chat history and undo stay theirs (both are keyed by the login name)
    db.query(ChatMessage).filter(ChatMessage.source == old_src).update({"source": new_src}, synchronize_session=False)
    db.query(ChangeSet).filter(ChangeSet.source == old_src).update({"source": new_src}, synchronize_session=False)
    user.username = new


def set_display_name(db: Session, user: User, name: str) -> None:
    """The name HomeHub shows for this login: their person on the chore chart. Renames that person (chores and
    events follow); a login with no person yet gets one (or is linked to a free person already called that)."""
    from models import FamilyMember
    from routers.family import rename_member
    name = (name or "").strip()[:100]
    if not name:
        raise HTTPException(status_code=400, detail="Name cannot be empty")
    if (user.account_kind or "person") == "service":
        raise HTTPException(status_code=400, detail="A shared screen has no person to name")
    me = db.get(FamilyMember, user.family_member_id) if user.family_member_id else None
    if me:
        rename_member(db, me, name)
        return
    same = db.query(FamilyMember).filter(FamilyMember.name.ilike(name)).first()
    if same:
        link_member(db, user, same.id)       # refuses if someone else already is that person
        return
    m = FamilyMember(name=name)
    db.add(m)
    db.flush()
    user.family_member_id = m.id


def link_member(db: Session, user: User, member_id: Optional[int]) -> None:
    """Tie a login to a person on the chore chart (one login per person)."""
    from models import FamilyMember
    if member_id is None:
        user.family_member_id = None
        return
    if not db.get(FamilyMember, member_id):
        raise HTTPException(status_code=404, detail="That person isn't on the chore chart")
    other = db.query(User).filter(User.family_member_id == member_id, User.id != user.id).first()
    if other:
        raise HTTPException(status_code=400, detail=f"That person is already linked to the login '{other.username}'")
    user.family_member_id = member_id


class ResetPasswordIn(BaseModel):
    password: str
    must_change: bool = True


@router.post("/users/{user_id}/password")
def reset_password(user_id: int, data: ResetPasswordIn, db: Session = Depends(get_db), current: User = Depends(require_admin)):
    """Set a new password for someone (forgotten password): their devices are signed out, and by default they must
    pick their own at the next sign-in. Their 2FA stays as it is."""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if len(data.password) < MIN_PASSWORD:
        raise HTTPException(status_code=400, detail=f"Passwords need at least {MIN_PASSWORD} characters")
    user.hashed_password = hash_password(data.password)
    user.must_change_password = bool(data.must_change) and user.id != current.id
    _sign_out_everywhere(db, user.id)
    db.commit()
    _failures.pop("user:" + user.username.lower(), None)
    return {"ok": True}


@router.post("/users/{user_id}/reset-2fa")
def reset_two_factor(user_id: int, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """Lost phone: their authenticator key and recovery codes are cleared; they set it up again at their next
    home-network sign-in. Their devices are signed out."""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    mfa.reset(db, user)
    _sign_out_everywhere(db, user.id)
    db.commit()
    return {"ok": True}


@router.delete("/users/{user_id}")
def delete_user(user_id: int, db: Session = Depends(get_db), current: User = Depends(require_admin)):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if user.id == current.id:
        raise HTTPException(status_code=400, detail="You can't delete the account you're signed in with")
    from auth import is_bot_login
    if is_bot_login(db, user):
        raise HTTPException(status_code=400, detail=f"The '{user.username}' login can't be deleted: the chat bots act as it")
    admins = db.query(User).filter((User.role == "admin") | (User.role.is_(None))).count()
    if (user.role or "admin") == "admin" and admins <= 1:
        raise HTTPException(status_code=400, detail="Can't delete the last admin")
    db.query(LoginSession).filter(LoginSession.user_id == user.id).delete()   # their devices sign out too
    db.delete(user)
    db.commit()
    return {"ok": True}


# Cloudflare emails waiting for a login
@router.get("/cf-pending")
def cf_pending(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    return [{"email": p.email, "first_seen": p.first_seen.isoformat(), "last_seen": p.last_seen.isoformat(), "visits": p.visits}
            for p in db.query(CfPendingEmail).order_by(CfPendingEmail.last_seen.desc()).all()]


class LinkIn(BaseModel):
    email: str
    user_id: int


@router.post("/cf-pending/link")
def cf_link(data: LinkIn, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    email = _clean_email(data.email)
    user = db.query(User).filter(User.id == data.user_id).first()
    if not user or not email:
        raise HTTPException(status_code=404, detail="Not found")
    _email_free(db, email, user.id)
    user.email = email
    db.query(CfPendingEmail).filter(CfPendingEmail.email == email).delete()
    db.commit()
    return {"ok": True, "username": user.username, "email": email}


@router.delete("/cf-pending/{email}")
def cf_dismiss(email: str, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    db.query(CfPendingEmail).filter(CfPendingEmail.email == email.strip().lower()).delete()
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Your own password and 2FA
@router.post("/change-password")
def change_password(req: ChangePasswordRequest, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if not verify_password(req.current_password, current_user.hashed_password):
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    if len(req.new_password) < MIN_PASSWORD:
        raise HTTPException(status_code=400, detail=f"Passwords need at least {MIN_PASSWORD} characters")
    if req.new_password == req.current_password:
        raise HTTPException(status_code=400, detail="Pick a password different from the current one")
    current_user.hashed_password = hash_password(req.new_password)
    current_user.must_change_password = False
    # A new password signs out this person's other devices
    keep = getattr(current_user, "session_id", None)
    (db.query(LoginSession)
       .filter(LoginSession.user_id == current_user.id, LoginSession.revoked_at.is_(None), LoginSession.id != (keep or -1))
       .update({"revoked_at": datetime.utcnow()}, synchronize_session=False))
    db.commit()
    return {"ok": True}


@router.get("/security")
def my_security(current: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"two_factor": mfa.enabled(current), "recovery_codes_left": mfa.recovery_left(db, current) if mfa.enabled(current) else 0,
            "email": current.email, "required": _require_2fa(db)}


class PasswordIn(BaseModel):
    password: str


@router.post("/security/recovery-codes")
def my_new_codes(data: PasswordIn, current: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """New recovery codes (the old ones stop working). Needs the password, so a borrowed unlocked phone can't."""
    if not verify_password(data.password, current.hashed_password):
        raise HTTPException(status_code=400, detail="Password is incorrect")
    if not mfa.enabled(current):
        raise HTTPException(status_code=400, detail="Set up two-step sign-in first")
    codes = mfa.new_recovery_codes(db, current)
    db.commit()
    return {"recovery_codes": codes}


class RequireIn(BaseModel):
    required: bool


@router.put("/security/require")
def set_required(data: RequireIn, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """Admin: whether home-network sign-ins need the authenticator code (on by default)."""
    row = db.query(Setting).filter(Setting.key == "require_local_2fa").first()
    if row:
        row.value = "true" if data.required else "false"
    else:
        db.add(Setting(key="require_local_2fa", value="true" if data.required else "false"))
    db.commit()
    return {"required": data.required}
