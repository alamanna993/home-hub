"""Two-step sign-in for the home network: a password, then a 6-digit code from an authenticator app (or a one-time
recovery code). Everything here works offline: the codes come from the phone's clock and a shared key."""
import base64
import hashlib
import io
import secrets
from datetime import datetime, timedelta

import pyotp
import segno
from cryptography.fernet import Fernet, InvalidToken

from database import settings as app_settings
from models import RecoveryCode, User

ISSUER = "HomeHub"
RECOVERY_CODES = 8
MFA_MINUTES = 5          # the password step is good for this long
MFA_TRIES = 5            # wrong codes allowed per password step
_tries: dict[str, int] = {}

_fernet = Fernet(base64.urlsafe_b64encode(hashlib.sha256(b"homehub-totp:" + app_settings.secret_key.encode()).digest()))


def _seal(secret: str) -> str:
    return _fernet.encrypt(secret.encode()).decode()


def _open(sealed: str | None) -> str | None:
    if not sealed:
        return None
    try:
        return _fernet.decrypt(sealed.encode()).decode()
    except InvalidToken:
        return None


def enabled(user: User) -> bool:
    return bool(user.totp_enabled_at and user.totp_secret)


def new_secret(user: User) -> str:
    """Start (or restart) setting up: a fresh key, not active until a code from it is confirmed."""
    secret = pyotp.random_base32()
    user.totp_secret = _seal(secret)
    user.totp_enabled_at = None
    return secret


def setup_details(user: User, secret: str) -> dict:
    uri = pyotp.TOTP(secret).provisioning_uri(name=user.username, issuer_name=ISSUER)
    buf = io.BytesIO()
    segno.make(uri, error="m").save(buf, kind="svg", scale=5, border=2, dark="#111", light="#fff")
    grouped = " ".join(secret[i:i + 4] for i in range(0, len(secret), 4))
    return {"otpauth_uri": uri, "secret": grouped, "qr_svg": buf.getvalue().decode()}


def check_code(user: User, code: str, *, pending: bool = False) -> bool:
    """A 6-digit code from the authenticator. One 30-second step either side is allowed for clock drift."""
    secret = _open(user.totp_secret)
    if not secret or (not pending and not enabled(user)):
        return False
    digits = "".join(ch for ch in (code or "") if ch.isdigit())
    return len(digits) == 6 and pyotp.TOTP(secret).verify(digits, valid_window=1)


def _code_hash(code: str) -> str:
    clean = "".join(ch for ch in (code or "").lower() if ch.isalnum())
    return hashlib.sha256(("homehub-recovery:" + clean).encode()).hexdigest()


def new_recovery_codes(db, user: User) -> list[str]:
    """Replace the person's recovery codes; the plain codes are shown once and never stored."""
    db.query(RecoveryCode).filter(RecoveryCode.user_id == user.id).delete()
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"   # no 0/o, 1/l/i
    codes = []
    for _ in range(RECOVERY_CODES):
        raw = "".join(secrets.choice(alphabet) for _ in range(8))
        codes.append(f"{raw[:4]}-{raw[4:]}")
        db.add(RecoveryCode(user_id=user.id, code_hash=_code_hash(raw)))
    return codes


def use_recovery_code(db, user: User, code: str) -> bool:
    if len("".join(ch for ch in (code or "") if ch.isalnum())) != 8:
        return False
    row = (db.query(RecoveryCode).filter(RecoveryCode.user_id == user.id, RecoveryCode.code_hash == _code_hash(code),
                                         RecoveryCode.used_at.is_(None)).first())
    if not row:
        return False
    row.used_at = datetime.utcnow()
    return True


def recovery_left(db, user: User) -> int:
    return db.query(RecoveryCode).filter(RecoveryCode.user_id == user.id, RecoveryCode.used_at.is_(None)).count()


def reset(db, user: User) -> None:
    """An admin reset (lost phone): they set it up again at their next home-network sign-in."""
    user.totp_secret = None
    user.totp_enabled_at = None
    db.query(RecoveryCode).filter(RecoveryCode.user_id == user.id).delete()


# ---------------------------------------------------------------------------
# The short-lived token between the password step and the code step
def step_token(user: User, kind: str) -> str:
    """kind: 'code' (they have 2FA) or 'setup' (they must set it up now)."""
    from auth import create_access_token
    jti = secrets.token_urlsafe(12)
    _tries[jti] = 0
    _forget_old()
    return create_access_token({"sub": user.username, "mfa": kind, "jti": jti, "pw": _pw_stamp(user)},
                               expires_delta=timedelta(minutes=MFA_MINUTES))


def _pw_stamp(user: User) -> str:
    """Ties the step to the current password: a password change in between voids it."""
    return hashlib.sha256((user.hashed_password or "").encode()).hexdigest()[:16]


def read_step(db, token: str, kind: str) -> tuple[User | None, str]:
    """(user, error). Counts a try; too many and the password step has to be done again."""
    from auth import decode_token
    payload = decode_token(token or "")
    if not payload or payload.get("mfa") != kind or payload.get("jti") not in _tries:
        return None, "That sign-in has expired. Enter your password again."
    _tries[payload["jti"]] += 1
    if _tries[payload["jti"]] > MFA_TRIES:
        _tries.pop(payload["jti"], None)
        return None, "Too many wrong codes. Enter your password again."
    user = db.query(User).filter(User.username == payload.get("sub")).first()
    if not user or payload.get("pw") != _pw_stamp(user):
        return None, "That sign-in has expired. Enter your password again."
    return user, ""


def finish_step(token: str) -> None:
    from auth import decode_token
    payload = decode_token(token or "") or {}
    _tries.pop(payload.get("jti"), None)


def _forget_old() -> None:
    if len(_tries) > 500:   # the tokens expire after minutes anyway; keep the table small
        for k in list(_tries)[:250]:
            _tries.pop(k, None)
