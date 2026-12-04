import uuid
from decimal import Decimal

from fastapi import Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import Numeric, String, UniqueConstraint
from sqlalchemy.orm import Mapped, Session, mapped_column

from bank_common.db import Base, configure_database, get_session
from bank_common.errors import install_validation_handler
from bank_common.http import create_app
from bank_common.security import get_identity


class Account(Base):
    __tablename__ = "accounts"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    owner_id: Mapped[str] = mapped_column(String(36), index=True)
    account_number: Mapped[str] = mapped_column(String(20), unique=True, index=True)
    account_type: Mapped[str] = mapped_column(String(20))
    balance: Mapped[Decimal] = mapped_column(Numeric(18, 2), default=Decimal("0"))


class TransferKey(Base):
    __tablename__ = "transfer_keys"
    __table_args__ = (UniqueConstraint("request_id", name="uq_transfer_request"),)
    request_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    result: Mapped[str] = mapped_column(String(1000))
    fingerprint: Mapped[str] = mapped_column(String(64))


class OpenAccountBody(BaseModel):
    account_type: str = Field(pattern="^(SAVINGS|CURRENT)$")


class MovementBody(BaseModel):
    account_id: str
    amount: Decimal = Field(gt=0, max_digits=16, decimal_places=2)


class TransferBody(BaseModel):
    from_account_id: str
    to_account_id: str
    amount: Decimal = Field(gt=0, max_digits=16, decimal_places=2)
    request_id: str = Field(alias="requestId", min_length=8, max_length=100)


app = create_app("Bank Account Service")
configure_database(app, "bank_services.account")
install_validation_handler(app)


def owned_account(db: Session, account_id: str, owner_id: str | None = None) -> Account:
    account = db.get(Account, account_id)
    if not account:
        raise HTTPException(404, "Account not found")
    if owner_id and account.owner_id != owner_id:
        raise HTTPException(403, "Account belongs to another customer")
    return account


@app.post("/accounts", status_code=201)
def open_account(body: OpenAccountBody, identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    account = Account(id=str(uuid.uuid4()), owner_id=identity["user_id"],
                      account_number=str(100000000000 + uuid.uuid4().int % 899999999999),
                      account_type=body.account_type, balance=Decimal("0"))
    db.add(account)
    db.commit()
    return {"id": account.id, "account_number": account.account_number,
            "account_type": account.account_type, "balance": str(account.balance)}


@app.get("/accounts")
def list_accounts(identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    accounts = db.query(Account).filter_by(owner_id=identity["user_id"]).all()
    return [{"id": a.id, "account_number": a.account_number, "account_type": a.account_type,
             "balance": str(a.balance)} for a in accounts]


@app.get("/accounts/lookup")
def lookup_account(account_number: str = Query(pattern=r"^\d{12}$"), identity: dict = Depends(get_identity),
                   db: Session = Depends(get_session)):
    """Payee verification for transfers. Exact 12-digit match only; reveals nothing but the id, a masked
    number and the account type (never balance or owner). Must stay above /accounts/{account_id}."""
    account = db.query(Account).filter_by(account_number=account_number).first()
    if not account:
        raise HTTPException(404, "Account not found")
    return {"id": account.id, "account_number_masked": "••••" + account.account_number[-4:],
            "account_type": account.account_type}


@app.get("/accounts/{account_id}")
def get_account(account_id: str, identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    account = owned_account(db, account_id, identity["user_id"])
    return {"id": account.id, "account_number": account.account_number,
            "account_type": account.account_type, "balance": str(account.balance)}


def apply_movement(db: Session, account_id: str, amount: Decimal, kind: str, owner_id: str | None):
    account = db.query(Account).filter_by(id=account_id).with_for_update().first()
    if not account:
        raise HTTPException(404, "Account not found")
    if owner_id and account.owner_id != owner_id:
        raise HTTPException(403, "Account belongs to another customer")
    if kind == "WITHDRAW" and account.balance < amount:
        raise HTTPException(422, "Insufficient funds")
    account.balance += amount if kind == "DEPOSIT" else -amount
    db.commit()
    return account.balance


@app.post("/internal/movement")
def internal_movement(body: MovementBody, kind: str,
                      internal_token: str | None = Header(default=None, alias="X-Internal-Token"),
                      db: Session = Depends(get_session)):
    import os
    if not os.environ.get("INTERNAL_SERVICE_TOKEN") or internal_token != os.environ["INTERNAL_SERVICE_TOKEN"]:
        raise HTTPException(403, "Internal access denied")
    return {"balance": str(apply_movement(db, body.account_id, body.amount, kind, None))}


@app.post("/internal/transfer")
def internal_transfer(body: TransferBody,
                      internal_token: str | None = Header(default=None, alias="X-Internal-Token"),
                      db: Session = Depends(get_session)):
    import os
    if not os.environ.get("INTERNAL_SERVICE_TOKEN") or internal_token != os.environ["INTERNAL_SERVICE_TOKEN"]:
        raise HTTPException(403, "Internal access denied")
    def replay(previous):
        fingerprint = __import__("hashlib").sha256(
            f"{body.from_account_id}:{body.to_account_id}:{format(body.amount, '.2f')}".encode()).hexdigest()
        if previous.fingerprint != fingerprint:
            raise HTTPException(409, "requestId was already used for a different transfer")
        return __import__("json").loads(previous.result)
    previous = db.get(TransferKey, body.request_id)
    if previous:
        return replay(previous)
    try:
        accounts = (db.query(Account).filter(Account.id.in_(
            [body.from_account_id, body.to_account_id])).order_by(Account.id).with_for_update().all())
        account_by_id = {account.id: account for account in accounts}
        source = account_by_id.get(body.from_account_id)
        target = account_by_id.get(body.to_account_id)
        if not source or not target:
            raise HTTPException(404, "Source or destination account not found")
        previous = db.get(TransferKey, body.request_id)
        if previous:
            return replay(previous)
        if source.id == target.id:
            raise HTTPException(422, "Source and destination accounts must differ")
        if source.balance < body.amount:
            raise HTTPException(422, "Insufficient funds")
        source.balance -= body.amount
        target.balance += body.amount
        result = {"from_balance": str(source.balance), "to_balance": str(target.balance)}
        fingerprint = __import__("hashlib").sha256(
            f"{body.from_account_id}:{body.to_account_id}:{format(body.amount, '.2f')}".encode()).hexdigest()
        db.add(TransferKey(request_id=body.request_id, result=__import__("json").dumps(result),
                          fingerprint=fingerprint))
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


@app.get("/internal/accounts/{account_id}")
def internal_account(account_id: str, owner_id: str | None = None,
                     internal_token: str | None = Header(default=None, alias="X-Internal-Token"),
                     db: Session = Depends(get_session)):
    import os
    if not os.environ.get("INTERNAL_SERVICE_TOKEN") or internal_token != os.environ["INTERNAL_SERVICE_TOKEN"]:
        raise HTTPException(403, "Internal access denied")
    account = owned_account(db, account_id, owner_id)
    return {"id": account.id, "owner_id": account.owner_id, "balance": str(account.balance)}


@app.get("/internal/accounts/{account_id}/transactions")
def internal_account_transactions(account_id: str, owner_id: str,
                                  internal_token: str | None = Header(default=None, alias="X-Internal-Token"),
                                  db: Session = Depends(get_session)):
    import os
    if not os.environ.get("INTERNAL_SERVICE_TOKEN") or internal_token != os.environ["INTERNAL_SERVICE_TOKEN"]:
        raise HTTPException(403, "Internal access denied")
    account = owned_account(db, account_id, owner_id)
    return {"id": account.id, "owner_id": account.owner_id, "balance": str(account.balance)}
