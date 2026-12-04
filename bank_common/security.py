import os
from datetime import datetime, timedelta, timezone

from fastapi import Header, HTTPException
from jose import JWTError, jwt

ALGORITHM = "HS256"


def _secret() -> str:
    secret = os.environ.get("JWT_SECRET", "")
    if len(secret) < 32:
        raise RuntimeError("JWT_SECRET must be configured with at least 32 characters")
    return secret


def issue_token(user_id: str, role: str) -> str:
    now = datetime.now(timezone.utc)
    return jwt.encode({"sub": user_id, "role": role, "iat": now,
                       "exp": now + timedelta(hours=8)}, _secret(), algorithm=ALGORITHM)


def get_identity(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, detail={"code": "unauthorized", "message": "Bearer token required"})
    try:
        claims = jwt.decode(authorization[7:], _secret(), algorithms=[ALGORITHM])
        if not claims.get("sub") or claims.get("role") not in {"CUSTOMER", "ADMIN"}:
            raise HTTPException(401, detail={"code": "unauthorized", "message": "Invalid token"})
        return {"user_id": claims["sub"], "role": claims["role"]}
    except JWTError as exc:
        raise HTTPException(401, detail={"code": "unauthorized", "message": "Invalid or expired token"}) from exc


def require_admin(identity: dict) -> None:
    if identity["role"] != "ADMIN":
        raise HTTPException(403, detail={"code": "forbidden", "message": "ADMIN role required"})
