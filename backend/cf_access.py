"""Cloudflare Access: the Cloudflare sign-in is the HomeHub sign-in when the app is reached through the tunnel.

Requests through Cloudflare carry a signed JWT (the Cf-Access-Jwt-Assertion header, or the CF_Authorization
cookie). It is checked against the team's public keys, and its email picks the HomeHub login an admin linked to
it. Nobody on the home network can sign in by forging the header: the signature has to verify.

Everything that comes through the tunnel must carry a valid token (fails closed: if Access isn't configured,
nothing gets through the tunnel at all). Requests on the home network never touch Cloudflare and use a
password plus an authenticator code, so HomeHub keeps working when the internet is down.

Configuration (environment): CF_ACCESS_TEAM_DOMAIN (e.g. myteam.cloudflareaccess.com), CF_ACCESS_AUD (the
Access application's audience tag)."""
import ipaddress
import logging
import os

try:
    import jwt
    from jwt import PyJWKClient
except ImportError:   # without PyJWT, Access support stays off (and the tunnel stays shut)
    jwt = None
    PyJWKClient = None

logger = logging.getLogger("homehub-cf")


def _team_domain() -> str:
    raw = os.environ.get("CF_ACCESS_TEAM_DOMAIN", "").strip().rstrip("/")
    for scheme in ("https://", "http://"):
        if raw.startswith(scheme):
            raw = raw[len(scheme):]
    return raw


TEAM = _team_domain()
AUD = os.environ.get("CF_ACCESS_AUD", "").strip()
# Where Cloudflare publishes the team's signing keys (CF_ACCESS_CERTS_URL only exists so tests can use their own keys)
CERTS_URL = os.environ.get("CF_ACCESS_CERTS_URL", "").strip() or (f"https://{TEAM}/cdn-cgi/access/certs" if TEAM else "")
# Keys are kept for 12 hours (a token signed with a key we haven't seen fetches them again), and a slow Cloudflare
# gives up after 5 seconds rather than holding requests
_jwks = (PyJWKClient(CERTS_URL, cache_keys=True, lifespan=12 * 3600, timeout=5)
         if (TEAM and PyJWKClient) else None)

# Paths a Cloudflare request may reach without a token: the Android app's link file and the health check.
# (The manifest and icons are static files served by nginx, so they never reach here.)
OPEN_PATHS = ("/health", "/.well-known/assetlinks.json")

# Direct connections: the home network, Tailscale, and the server itself (Docker's bridge is how the host reaches
# its own containers). The tunnel container also sits on Docker's bridge, so a request is judged by its Cloudflare
# headers first: anything that came through Cloudflare is never "local".
_LOCAL_NETS = tuple(ipaddress.ip_network(n) for n in (
    "192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "127.0.0.0/8", "100.64.0.0/10", "::1/128", "fc00::/7"))
# Who may tell us the real client address: our own nginx container (Docker's bridge) or the host
_PROXY_NETS = tuple(ipaddress.ip_network(n) for n in ("172.16.0.0/12", "127.0.0.0/8", "::1/128"))


def enabled() -> bool:
    return bool(TEAM and AUD and _jwks)


def via_tunnel(request) -> bool:
    """Came through Cloudflare. Cloudflare always adds these, and a request can't take them off; someone on the
    home network adding them only makes their own request stricter."""
    h = request.headers
    return bool(h.get("cf-ray") or h.get("cf-connecting-ip") or h.get("cf-access-jwt-assertion"))


def client_ip(request) -> str:
    """The real address of whoever is asking. nginx passes it as X-Real-IP; that is believed only when the direct
    peer is nginx (or the host), never from anyone else, and never X-Forwarded-For (which a client can write)."""
    peer = request.client.host if request.client else ""
    if via_tunnel(request):
        return request.headers.get("cf-connecting-ip") or peer or "?"
    try:
        if any(ipaddress.ip_address(peer) in n for n in _PROXY_NETS):
            real = (request.headers.get("x-real-ip") or "").strip()
            if real:
                ipaddress.ip_address(real)   # must be an address
                return real
    except ValueError:
        pass
    return peer or "?"


def local_request(request) -> bool:
    """On the home network (or Tailscale, or the server itself), not through Cloudflare."""
    if via_tunnel(request):
        return False
    try:
        ip = ipaddress.ip_address(client_ip(request))
    except ValueError:
        return False
    return any(ip in n for n in _LOCAL_NETS)


def email_from_request(request) -> str | None:
    """The verified Cloudflare Access email, or None."""
    if not enabled() or not via_tunnel(request):
        return None
    token = request.headers.get("cf-access-jwt-assertion") or request.cookies.get("CF_Authorization")
    if not token:
        return None
    try:
        key = _jwks.get_signing_key_from_jwt(token).key
        claims = jwt.decode(token, key, algorithms=["RS256"], audience=AUD, issuer=f"https://{TEAM}")
    except Exception as e:  # noqa: BLE001 — any bad token is simply not a sign-in
        logger.info("Cloudflare Access token rejected: %s", e)
        return None
    return (claims.get("email") or "").strip().lower() or None


def logout_url() -> str:
    return f"https://{TEAM}/cdn-cgi/access/logout" if TEAM else ""
