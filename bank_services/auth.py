import asyncio
import json
import logging
import os
import uuid
import hashlib
import hmac
import secrets

import aio_pika
from fastapi import Depends, Header, HTTPException, Request
from pydantic import BaseModel, EmailStr
from sqlalchemy import String
from sqlalchemy.orm import Mapped, Session, mapped_column

from bank_common.db import Base, configure_database, get_session
from bank_common.errors import install_validation_handler
from bank_common.http import create_app
from bank_common.security import issue_token


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20), default="CUSTOMER")


class RegisterBody(BaseModel):
    email: EmailStr
    password: str


class LoginBody(BaseModel):
    email: EmailStr
    password: str


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return salt.hex() + "$" + derived.hex()


def verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, digest_hex = stored.split("$", 1)
        digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex), n=2**14, r=8, p=1)
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


app = create_app("Bank Auth Service")
configure_database(app, "bank_services.auth")
install_validation_handler(app)
logger = logging.getLogger("bank")


@app.on_event("startup")
def provision_admin():
    email = os.environ.get("BOOTSTRAP_ADMIN_EMAIL")
    password = os.environ.get("BOOTSTRAP_ADMIN_PASSWORD")
    if not email and not password:
        return
    if not email or not password or len(password) < 16:
        raise RuntimeError("Set both BOOTSTRAP_ADMIN_EMAIL and a 16+ character BOOTSTRAP_ADMIN_PASSWORD")
    session = app.state.session_factory()
    try:
        user = session.query(User).filter_by(email=email.lower()).first()
        if user:
            if user.role != "ADMIN":
                raise RuntimeError("Bootstrap admin email already belongs to a non-admin account")
            return
        session.add(User(id=str(uuid.uuid4()), email=email.lower(),
                         password_hash=hash_password(password), role="ADMIN"))
        session.commit()
    finally:
        session.close()


@app.post("/auth/register", status_code=201)
def register(body: RegisterBody, db: Session = Depends(get_session)):
    if len(body.password) < 12:
        raise HTTPException(422, detail={"code": "weak_password", "message": "Password must be at least 12 characters"})
    if db.query(User).filter_by(email=body.email.lower()).first():
        raise HTTPException(409, detail={"code": "email_exists", "message": "Email is already registered"})
    user = User(id=str(uuid.uuid4()), email=body.email.lower(),
                password_hash=hash_password(body.password), role="CUSTOMER")
    db.add(user)
    db.commit()
    return {"id": user.id, "email": user.email, "role": user.role}


@app.post("/auth/login")
def login(body: LoginBody, request: Request, db: Session = Depends(get_session)):
    user = db.query(User).filter_by(email=body.email.lower()).first()
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, detail={"code": "invalid_credentials", "message": "Email or password is incorrect"})
    publish_login_event(user.id, request.state.correlation_id)
    return {"access_token": issue_token(user.id, user.role), "token_type": "bearer",
            "user": {"id": user.id, "email": user.email, "role": user.role}}


def publish_login_event(user_id: str, correlation_id: str) -> None:
    url = os.environ.get("RABBITMQ_URL")
    if not url:
        logger.error("login_event_not_published reason=missing_rabbitmq_url user_id=%s correlation_id=%s",
                     user_id, correlation_id)
        return

    async def send():
        connection = await aio_pika.connect_robust(url, timeout=3)
        async with connection:
            channel = await connection.channel()
            queue = await channel.declare_queue("login-completed", durable=True)
            event = {"event_id": str(uuid.uuid4()), "user_id": user_id, "correlation_id": correlation_id}
            await channel.default_exchange.publish(
                aio_pika.Message(body=json.dumps(event).encode(),
                                 delivery_mode=aio_pika.DeliveryMode.PERSISTENT), routing_key=queue.name)

    try:
        asyncio.run(send())
    except (aio_pika.exceptions.AMQPException, TimeoutError, OSError):
        logger.exception("login_event_publish_failed user_id=%s correlation_id=%s", user_id, correlation_id)


@app.get("/internal/users/{user_id}")
def internal_user(user_id: str, internal_token: str | None = Header(default=None, alias="X-Internal-Token"),
                  db: Session = Depends(get_session)):
    expected = os.environ.get("INTERNAL_SERVICE_TOKEN")
    if not expected or internal_token != expected:
        raise HTTPException(403, "Internal access denied")
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(404, "User not found")
    return {"id": user.id, "email": user.email, "role": user.role}
