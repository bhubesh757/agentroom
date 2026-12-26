"""Passwords (scrypt), session JWTs, relay WebSocket tokens and Fernet encryption of stored secrets."""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import time

import jwt
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

SESSION_TTL_S = 12 * 3600
WS_TOKEN_TTL_S = 5 * 60
_SCRYPT_N, _SCRYPT_R, _SCRYPT_P = 2 ** 14, 8, 1


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P, dklen=32)
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${b64(salt)}${b64(digest)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt, digest = stored.split("$")
        if algo != "scrypt":
            return False
        expected = base64.b64decode(digest)
        got = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p),
                             dklen=len(expected))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(got, expected)


def _derive(secret_key: str, info: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=b"agentroom-v1", info=info).derive(secret_key.encode())


class Crypto:
    """Holds keys derived from AGENTROOM_SECRET_KEY. Never exposes them."""

    def __init__(self, secret_key: str, relay_jwt_secret: str = ""):
        self._jwt_key = _derive(secret_key, b"session-jwt")
        self._fernet = Fernet(base64.urlsafe_b64encode(_derive(secret_key, b"fernet")))
        self._relay_key = relay_jwt_secret

    def __repr__(self) -> str:  # never leak keys in logs/tracebacks
        return "Crypto(<redacted>)"

    # sessions
    def issue_session(self, user_id: str, tenant_id: str, ttl_s: int = SESSION_TTL_S) -> str:
        now = int(time.time())
        claims = {"sub": user_id, "tenant_id": tenant_id, "typ": "session", "iat": now, "exp": now + ttl_s}
        return jwt.encode(claims, self._jwt_key, algorithm="HS256")

    def read_session(self, token: str) -> dict | None:
        try:
            claims = jwt.decode(token, self._jwt_key, algorithms=["HS256"], options={"require": ["exp", "sub"]})
        except jwt.PyJWTError:
            return None
        return claims if claims.get("typ") == "session" else None

    # relay
    @property
    def relay_configured(self) -> bool:
        return bool(self._relay_key)

    def issue_ws_token(self, user_id: str, tenant_id: str) -> str:
        if not self._relay_key:
            raise RuntimeError("RELAY_JWT_SECRET not set")
        now = int(time.time())
        return jwt.encode({"sub": user_id, "tenant_id": tenant_id, "exp": now + WS_TOKEN_TTL_S},
                          self._relay_key, algorithm="HS256")

    # secrets at rest
    def encrypt(self, plaintext: str) -> str:
        return self._fernet.encrypt(plaintext.encode()).decode()

    def decrypt(self, ciphertext: str) -> str | None:
        try:
            return self._fernet.decrypt(ciphertext.encode()).decode()
        except InvalidToken:
            return None


_SECRET_HINTS = ("token", "password", "secret", "api_key", "apikey", "authorization")


def redact(obj):
    """Mask values whose key looks secret (for previews in events)."""
    if isinstance(obj, dict):
        return {k: ("***" if any(h in str(k).lower() for h in _SECRET_HINTS) else redact(v)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact(v) for v in obj]
    return obj
