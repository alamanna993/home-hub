import hashlib
import re
import secrets
from datetime import datetime, timedelta
from typing import Optional
from jose import JWTError, jwt
from passlib.context import CryptContext
from fastapi import Depends, Header, HTTPException, Request, Response, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import func
from sqlalchemy.orm import Session
from database import get_db, settings as app_settings
from models import LoginSession, User


BOT_LOGIN_KEY = "bot_login_id"


def bot_login(db: Session) -> Optional[User]:
    """The login the chat bots act as (they send the internal key). Stored by id so it can be renamed; before that
    it is the login called 'admin', else the first admin."""
    from models import Setting
    row = db.get(Setting, BOT_LOGIN_KEY)
    if row and (row.value or "").isdigit():
        user = db.get(User, int(row.value))
        if user:
            return user
    return (db.query(User).filter(User.username == "admin").first()
            or db.query(User).filter((User.role == "admin") | (User.role.is_(None))).order_by(User.id).first())


def is_bot_login(db: Session, user: User) -> bool:
    bot = bot_login(db)
    return bool(bot and bot.id == user.id)


def pin_bot_login(db: Session, user: User) -> None:
    """Remember the bot login by id (before it is renamed)."""
    from models import Setting
    row = db.get(Setting, BOT_LOGIN_KEY)
    if row is None:
        db.add(Setting(key=BOT_LOGIN_KEY, value=str(user.id),
                       description="The login the chat bots act as (internal API key)"))
    else:
        row.value = str(user.id)

SECRET_KEY = app_settings.secret_key
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7  # 7 days: tokens issued before device sessions existed
# A signed-in device stays signed in until it goes this long without being used
SESSION_DAYS = 180
SLIDE_AFTER = timedelta(days=1)    # move the expiry forward at most once a day per device
SESSION_COOKIE = "hh_session"
# Shared secret for internal services (bots) that can't do the login flow
INTERNAL_API_KEY = app_settings.internal_api_key or app_settings.secret_key

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login", auto_error=False)


def hash_password(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(plain: str, hashed: str) -> bool:
    return pwd_context.verify(plain, hashed)


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None, expires_at: Optional[datetime] = None) -> str:
    to_encode = data.copy()
    to_encode["exp"] = expires_at or (datetime.utcnow() + (expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)))
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


# ---------------------------------------------------------------------------
# Device sessions
# ---------------------------------------------------------------------------
def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def device_label(user_agent: str | None) -> str:
    """'iPhone · Safari', 'Windows · Edge' — enough to tell the family's devices apart."""
    ua = user_agent or ""
    device = ("iPad" if "iPad" in ua else "iPhone" if "iPhone" in ua else "Android" if "Android" in ua
              else "Mac" if "Macintosh" in ua else "Windows" if "Windows" in ua else "Linux" if "Linux" in ua else "")
    browser = ("Edge" if "Edg/" in ua else "Firefox" if re.search(r"Firefox|FxiOS", ua) else "Chrome" if re.search(r"Chrome|CriOS", ua)
               else "Safari" if "Safari" in ua else "")
    return " · ".join(x for x in (device, browser) if x) or "Unknown device"


def start_session(db: Session, user: User, user_agent: str | None) -> tuple[LoginSession, str]:
    secret = secrets.token_urlsafe(32)
    now = datetime.utcnow()
    row = LoginSession(user_id=user.id, secret_hash=_hash(secret), device=device_label(user_agent),
                       created_at=now, last_used_at=now, expires_at=now + timedelta(days=SESSION_DAYS))
    db.add(row)
    db.commit()
    db.refresh(row)
    return row, secret


def session_token(user: User, session: LoginSession) -> str:
    return create_access_token({"sub": user.username, "sid": session.id}, expires_at=session.expires_at)


def active(session: LoginSession | None) -> bool:
    return session is not None and session.revoked_at is None and session.expires_at > datetime.utcnow()


def touch(db: Session, session: LoginSession) -> None:
    """Sliding expiry: a device that keeps being used stays signed in."""
    now = datetime.utcnow()
    if now - (session.last_used_at or session.created_at) >= SLIDE_AFTER:
        session.last_used_at = now
        session.expires_at = now + timedelta(days=SESSION_DAYS)
        db.commit()


def set_session_cookie(response: Response, request: Request, session: LoginSession, secret: str) -> None:
    response.set_cookie(
        SESSION_COOKIE, f"{session.id}.{secret}", max_age=SESSION_DAYS * 86400, httponly=True, samesite="strict",
        secure=request.headers.get("x-forwarded-proto", request.url.scheme) == "https", path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE, path="/")


def session_from_cookie(db: Session, request: Request) -> LoginSession | None:
    raw = request.cookies.get(SESSION_COOKIE) or ""
    sid, _, secret = raw.partition(".")
    if not sid.isdigit() or not secret:
        return None
    row = db.query(LoginSession).filter(LoginSession.id == int(sid)).first()
    if not active(row) or not secrets.compare_digest(row.secret_hash, _hash(secret)):
        return None
    return row


def decode_token(token: str) -> dict | None:
    try:
        return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except JWTError:
        return None


# ---------------------------------------------------------------------------
# Who is signed in through Cloudflare
def note_pending_email(db: Session, email: str) -> None:
    from models import CfPendingEmail
    row = db.query(CfPendingEmail).filter(CfPendingEmail.email == email).first()
    now = datetime.utcnow()
    if row:
        row.last_seen, row.visits = now, (row.visits or 0) + 1
    else:
        db.add(CfPendingEmail(email=email, first_seen=now, last_seen=now))
    db.commit()


def cf_user(db: Session, request: Request) -> tuple[User | None, str | None]:
    """(the linked login, the Cloudflare email). (None, email) when nobody is linked to that email yet."""
    import cf_access
    email = cf_access.email_from_request(request)
    if not email:
        return None, None
    user = db.query(User).filter(func.lower(User.email) == email).first()
    return user, email


def unlinked(email: str) -> HTTPException:
    return HTTPException(status_code=403, detail={"code": "cf_unlinked", "email": email,
                         "message": "Your Cloudflare email isn't linked to a HomeHub login yet. Ask an admin to link it."})


# Paths someone with a temporary password (set by an admin) can still use before choosing their own
_MUST_CHANGE_OK = ("/auth/change-password", "/auth/me", "/auth/logout", "/auth/resume", "/auth/mode")


def get_current_user(
    request: Request,
    token: Optional[str] = Depends(oauth2_scheme),
    x_api_key: Optional[str] = Header(None),
    db: Session = Depends(get_db),
) -> User:
    credentials_exc = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired session",
        headers={"WWW-Authenticate": "Bearer"},
    )
    import cf_access
    if x_api_key and x_api_key == INTERNAL_API_KEY and not cf_access.via_tunnel(request):
        user = bot_login(db)
        if user:
            user.via_key = True   # not a column: a bot, acting as admin, not a person at a screen
            return user
        raise credentials_exc
    if cf_access.via_tunnel(request):
        # Through Cloudflare the Cloudflare sign-in decides who this is; a token from somewhere else can't override it
        user, email = cf_user(db, request)
        if not email:
            raise credentials_exc
        if not user:
            note_pending_email(db, email)
            raise unlinked(email)
        payload = decode_token(token) if token else None
        sid = payload.get("sid") if payload else None
        session = db.query(LoginSession).filter(LoginSession.id == sid).first() if sid is not None else None
        if session is not None and active(session) and session.user_id == user.id:
            touch(db, session)
        else:
            sid = None
        user.session_id = sid
        user.via_key = False
        user.via_cloudflare = True
        return user
    if not token:
        raise credentials_exc
    payload = decode_token(token)
    username = payload.get("sub") if payload else None
    if not username or payload.get("mfa"):   # a half-finished 2FA sign-in is not a sign-in
        raise credentials_exc
    user = db.query(User).filter(User.username == username).first()
    sid = payload.get("sid")
    if not user and sid is not None:
        # The login was renamed since this token was made: the device's own session still says who it is
        session = db.query(LoginSession).filter(LoginSession.id == sid).first()
        user = db.get(User, session.user_id) if active(session) else None
    if not user:
        raise credentials_exc
    if sid is not None:   # tokens from before device sessions have no sid and simply run out after 7 days
        session = db.query(LoginSession).filter(LoginSession.id == sid).first()
        if not active(session) or session.user_id != user.id:
            raise credentials_exc
        touch(db, session)
    if user.must_change_password and request.url.path not in _MUST_CHANGE_OK:
        raise HTTPException(status_code=403, detail={"code": "must_change_password",
                            "message": "Choose a new password first."})
    user.session_id = sid   # not a column: which device this request came from
    user.via_key = False
    user.via_cloudflare = False
    return user


def require_admin(user: User = Depends(get_current_user)) -> User:
    if (user.role or "admin") != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    return user
