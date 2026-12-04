import os
import secrets
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import httpx
from fastapi import Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import Boolean, DateTime, Numeric, String
from sqlalchemy.orm import Mapped, Session, mapped_column

from bank_common.db import Base, configure_database, get_session
from bank_common.errors import install_validation_handler
from bank_common.http import create_app
from bank_common.security import get_identity

MAX_ACTIVE_CARDS = 3
MAX_DAILY_LIMIT = Decimal("500000")
DEFAULT_DAILY_LIMIT = Decimal("100000")


class Card(Base):
    """Only the last four digits are kept. A full card number or CVV is never generated, stored or returned."""
    __tablename__ = "cards"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(36), index=True)
    account_id: Mapped[str] = mapped_column(String(36), index=True)
    last4: Mapped[str] = mapped_column(String(4))
    brand: Mapped[str] = mapped_column(String(20), default="VISA")
    status: Mapped[str] = mapped_column(String(10), default="ACTIVE")
    online_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    international_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    daily_limit: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=DEFAULT_DAILY_LIMIT)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True),
                                                 default=lambda: datetime.now(timezone.utc))


class IssueBody(BaseModel):
    account_id: str = Field(min_length=8, max_length=36)


class UpdateBody(BaseModel):
    frozen: bool | None = None
    online_enabled: bool | None = None
    international_enabled: bool | None = None
    daily_limit: Decimal | None = Field(default=None, ge=0, le=MAX_DAILY_LIMIT, max_digits=12, decimal_places=2)


app = create_app("Bank Card Service")
configure_database(app, "bank_services.card")
install_validation_handler(app)


def verify_account_owner(account_id: str, owner_id: str, correlation_id: str | None) -> None:
    """Ask account-service whether this customer owns the account (raises 403/404/502/503/504)."""
    base = os.environ.get("ACCOUNT_SERVICE_URL", "http://account-service:8000").rstrip("/")
    headers = {"X-Internal-Token": os.environ.get("INTERNAL_SERVICE_TOKEN", "")}
    if correlation_id:
        headers["X-Correlation-ID"] = correlation_id
    try:
        response = httpx.get(f"{base}/internal/accounts/{account_id}", params={"owner_id": owner_id},
                             headers=headers, timeout=5.0)
    except httpx.TimeoutException as exc:
        raise HTTPException(504, "Account service timed out") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(503, "Account service unavailable") from exc
    if response.status_code == 404:
        raise HTTPException(404, "Account not found")
    if response.status_code == 403:
        raise HTTPException(403, "Account belongs to another customer")
    if response.is_error:
        raise HTTPException(502, "Account service rejected the ownership check")


def serialize(card: Card) -> dict:
    return {"id": card.id, "account_id": card.account_id, "last4": card.last4, "brand": card.brand,
            "status": card.status, "online_enabled": card.online_enabled,
            "international_enabled": card.international_enabled,
            "daily_limit": f"{card.daily_limit:.2f}", "created_at": card.created_at.isoformat()}


def owned_card(db: Session, card_id: str, owner_id: str) -> Card:
    card = db.get(Card, card_id)
    if not card:
        raise HTTPException(404, "Card not found")
    if card.owner_id != owner_id:
        raise HTTPException(403, "Card belongs to another customer")
    return card


@app.post("/cards", status_code=201)
def issue_card(body: IssueBody, request: Request, identity: dict = Depends(get_identity),
               db: Session = Depends(get_session)):
    verify_account_owner(body.account_id, identity["user_id"], request.state.correlation_id)
    held = db.query(Card).filter_by(owner_id=identity["user_id"]).count()
    if held >= MAX_ACTIVE_CARDS:
        raise HTTPException(409, f"You can hold at most {MAX_ACTIVE_CARDS} cards")
    card = Card(id=str(uuid.uuid4()), owner_id=identity["user_id"], account_id=body.account_id,
                last4=f"{secrets.randbelow(10000):04d}")
    db.add(card)
    db.commit()
    return serialize(card)


@app.get("/cards")
def list_cards(identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    rows = db.query(Card).filter_by(owner_id=identity["user_id"]).order_by(Card.created_at.desc()).all()
    return [serialize(card) for card in rows]


@app.patch("/cards/{card_id}")
def update_card(card_id: str, body: UpdateBody, identity: dict = Depends(get_identity),
                db: Session = Depends(get_session)):
    card = owned_card(db, card_id, identity["user_id"])
    if body.frozen is not None:
        card.status = "FROZEN" if body.frozen else "ACTIVE"
    if body.online_enabled is not None:
        card.online_enabled = body.online_enabled
    if body.international_enabled is not None:
        card.international_enabled = body.international_enabled
    if body.daily_limit is not None:
        card.daily_limit = body.daily_limit
    db.commit()
    return serialize(card)
