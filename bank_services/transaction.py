import json
import os
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import httpx
from fastapi import Depends, Header, HTTPException, Request, Query
from pydantic import BaseModel, Field
from sqlalchemy import DateTime, Numeric, String, Text
from sqlalchemy.orm import Mapped, Session, mapped_column

from bank_common.db import Base, configure_database, get_session
from bank_common.errors import install_validation_handler
from bank_common.http import create_app
from bank_common.security import get_identity


class Transaction(Base):
    __tablename__ = "transactions"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    request_id: Mapped[str | None] = mapped_column(String(100), unique=True, nullable=True)
    owner_id: Mapped[str] = mapped_column(String(36), index=True)
    account_id: Mapped[str] = mapped_column(String(36), index=True)
    counterparty_account_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    kind: Mapped[str] = mapped_column(String(20))
    amount: Mapped[Decimal] = mapped_column(Numeric(18, 2))
    balance_after: Mapped[Decimal] = mapped_column(Numeric(18, 2))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    description: Mapped[str] = mapped_column(Text, default="")


class MovementBody(BaseModel):
    account_id: str
    amount: Decimal = Field(gt=0, max_digits=16, decimal_places=2)


class TransferBody(BaseModel):
    from_account_id: str
    to_account_id: str
    amount: Decimal = Field(gt=0, max_digits=16, decimal_places=2)
    request_id: str = Field(alias="requestId", min_length=8, max_length=100)


app = create_app("Bank Transaction Service")
configure_database(app, "bank_services.transaction")
install_validation_handler(app)


def account_call(path: str, method: str = "GET", params=None, payload=None, correlation_id: str | None = None):
    base = os.environ.get("ACCOUNT_SERVICE_URL", "http://account-service:8000")
    token = os.environ.get("INTERNAL_SERVICE_TOKEN", "")
    try:
        headers = {"X-Internal-Token": token}
        if correlation_id:
            headers["X-Correlation-ID"] = correlation_id
        response = httpx.request(method, base + path, params=params, json=payload,
                                 headers=headers, timeout=5.0)
    except httpx.TimeoutException as exc:
        raise HTTPException(504, "Account service timed out") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(503, "Account service unavailable") from exc
    if response.is_error:
        body = response.json()
        detail = body.get("detail") or body.get("error", {}).get("message") or "Account operation failed"
        raise HTTPException(response.status_code, detail)
    return response.json()


def publish_event(event: dict) -> None:
    import asyncio
    import aio_pika
    import logging

    url = os.environ.get("RABBITMQ_URL")
    if not url:
        raise HTTPException(503, "RABBITMQ_URL is not configured; retry using the same requestId")

    async def send():
        connection = await aio_pika.connect_robust(url, timeout=3)
        async with connection:
            channel = await connection.channel()
            queue = await channel.declare_queue("transfer-completed", durable=True)
            await channel.default_exchange.publish(
                aio_pika.Message(body=json.dumps(event).encode(), delivery_mode=aio_pika.DeliveryMode.PERSISTENT),
                routing_key=queue.name)

    try:
        asyncio.run(send())
    except (aio_pika.exceptions.AMQPException, TimeoutError, OSError) as exc:
        logging.getLogger("bank").exception("transfer_event_publish_failed transaction_id=%s", event["transaction_id"])
        raise HTTPException(503, "Transfer committed but notification publication failed; retry the same requestId") from exc


def add_transaction(db: Session, owner: str, account_id: str, kind: str, amount: Decimal,
                    balance: Decimal, counterparty: str | None = None, request_id: str | None = None):
    tx = Transaction(id=str(uuid.uuid4()), request_id=request_id, owner_id=owner, account_id=account_id,
                     counterparty_account_id=counterparty, kind=kind, amount=amount,
                     balance_after=Decimal(balance), description=kind.lower().replace("_", " ").title())
    db.add(tx)
    db.commit()
    return tx


@app.post("/transactions/deposit", status_code=201)
def deposit(body: MovementBody, request: Request, identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    account_call(f"/internal/accounts/{body.account_id}", params={"owner_id": identity["user_id"]},
                 correlation_id=request.state.correlation_id)
    result = account_call("/internal/movement", "POST", {"kind": "DEPOSIT"}, body.model_dump(mode="json"),
                          request.state.correlation_id)
    tx = add_transaction(db, identity["user_id"], body.account_id, "DEPOSIT", body.amount,
                         Decimal(result["balance"]))
    return {"id": tx.id, "balance": str(tx.balance_after)}


@app.post("/transactions/withdraw", status_code=201)
def withdraw(body: MovementBody, request: Request, identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    account_call(f"/internal/accounts/{body.account_id}", params={"owner_id": identity["user_id"]},
                 correlation_id=request.state.correlation_id)
    result = account_call("/internal/movement", "POST", {"kind": "WITHDRAW"}, body.model_dump(mode="json"),
                          request.state.correlation_id)
    tx = add_transaction(db, identity["user_id"], body.account_id, "WITHDRAW", body.amount,
                         Decimal(result["balance"]))
    return {"id": tx.id, "balance": str(tx.balance_after)}


@app.post("/transactions/transfer", status_code=201)
def transfer(body: TransferBody, request: Request, identity: dict = Depends(get_identity),
             db: Session = Depends(get_session)):
    account_call(f"/internal/accounts/{body.from_account_id}", params={"owner_id": identity["user_id"]},
                 correlation_id=request.state.correlation_id)
    existing = db.query(Transaction).filter_by(request_id=body.request_id, kind="TRANSFER_OUT").first()
    if existing:
        if (existing.account_id != body.from_account_id or
                existing.counterparty_account_id != body.to_account_id or existing.amount != body.amount):
            raise HTTPException(409, "requestId was already used for a different transfer")
        publish_event({"transaction_id": existing.id, "user_id": identity["user_id"],
                       "account_id": body.from_account_id, "amount": str(body.amount),
                       "correlation_id": request.state.correlation_id})
        return {"id": existing.id, "requestId": body.request_id, "status": "completed", "idempotent": True}
    target_account = account_call(f"/internal/accounts/{body.to_account_id}",
                                  correlation_id=request.state.correlation_id)
    result = account_call("/internal/transfer", "POST", payload=body.model_dump(by_alias=True, mode="json"),
                          correlation_id=request.state.correlation_id)
    tx = add_transaction(db, identity["user_id"], body.from_account_id, "TRANSFER_OUT", body.amount,
                         Decimal(result["from_balance"]), body.to_account_id, body.request_id)
    add_transaction(db, target_account["owner_id"], body.to_account_id, "TRANSFER_IN", body.amount,
                    Decimal(result["to_balance"]), body.from_account_id)
    publish_event({"transaction_id": tx.id, "user_id": identity["user_id"], "account_id": body.from_account_id,
                   "amount": str(body.amount), "correlation_id": request.state.correlation_id})
    return {"id": tx.id, "requestId": body.request_id, "status": "completed",
            "from_balance": result["from_balance"], "to_balance": result["to_balance"]}


@app.get("/accounts/{account_id}/statement")
def statement(account_id: str, request: Request, from_date: datetime | None = Query(default=None, alias="from"),
              to_date: datetime | None = Query(default=None, alias="to"),
              identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    account_call(f"/internal/accounts/{account_id}/transactions", params={"owner_id": identity["user_id"]},
                 correlation_id=request.state.correlation_id)
    query = db.query(Transaction).filter(Transaction.account_id == account_id,
                                         Transaction.owner_id == identity["user_id"])
    if from_date:
        query = query.filter(Transaction.created_at >= from_date)
    if to_date:
        query = query.filter(Transaction.created_at <= to_date)
    rows = query.order_by(Transaction.created_at.desc()).all()
    return [{"id": row.id, "type": row.kind, "amount": str(row.amount),
             "balance": str(row.balance_after), "created_at": row.created_at.isoformat(),
             "description": row.description} for row in rows]


@app.get("/internal/users/{user_id}/recent-transactions")
def recent_transactions(user_id: str, account_id: str, request: Request, limit: int = 3,
                        internal_token: str | None = Header(default=None, alias="X-Internal-Token"),
                        db: Session = Depends(get_session)):
    if not os.environ.get("INTERNAL_SERVICE_TOKEN") or internal_token != os.environ["INTERNAL_SERVICE_TOKEN"]:
        raise HTTPException(403, "Internal access denied")
    account_call(f"/internal/accounts/{account_id}/transactions",
                 params={"owner_id": user_id},
                 correlation_id=request.state.correlation_id)
    rows = (db.query(Transaction).filter_by(owner_id=user_id, account_id=account_id)
            .order_by(Transaction.created_at.desc()).limit(min(max(limit, 1), 10)).all())
    return [{"id": t.id, "type": t.kind, "amount": str(t.amount), "description": t.description,
             "created_at": t.created_at.isoformat()} for t in rows]


@app.get("/internal/users/{user_id}/accounts/{account_id}/access")
def authorize_account_access(user_id: str, account_id: str, request: Request,
                             internal_token: str | None = Header(default=None, alias="X-Internal-Token")):
    if not os.environ.get("INTERNAL_SERVICE_TOKEN") or internal_token != os.environ["INTERNAL_SERVICE_TOKEN"]:
        raise HTTPException(403, "Internal access denied")
    account_call(f"/internal/accounts/{account_id}/transactions", params={"owner_id": user_id},
                 correlation_id=request.state.correlation_id)
    return {"authorized": True}
