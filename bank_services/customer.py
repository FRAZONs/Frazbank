import uuid

from fastapi import Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import String
from sqlalchemy.orm import Mapped, Session, mapped_column

from bank_common.db import Base, configure_database, get_session
from bank_common.errors import install_validation_handler
from bank_common.http import create_app
from bank_common.security import get_identity


class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), unique=True, index=True)
    full_name: Mapped[str] = mapped_column(String(160))
    phone: Mapped[str] = mapped_column(String(32))
    kyc_status: Mapped[str] = mapped_column(String(20), default="PENDING")


class ProfileBody(BaseModel):
    full_name: str = Field(min_length=2, max_length=160)
    phone: str = Field(min_length=7, max_length=32)


app = create_app("Bank Customer Service")
configure_database(app, "bank_services.customer")
install_validation_handler(app)


@app.post("/customers", status_code=201)
def create_profile(body: ProfileBody, identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    existing = db.query(Customer).filter_by(user_id=identity["user_id"]).first()
    if existing:
        raise HTTPException(409, "Customer profile already exists")
    customer = Customer(id=str(uuid.uuid4()), user_id=identity["user_id"],
                        full_name=body.full_name, phone=body.phone)
    db.add(customer)
    db.commit()
    return {"id": customer.id, "full_name": customer.full_name, "kyc_status": customer.kyc_status}


@app.get("/customers/me")
def get_profile(identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    customer = db.query(Customer).filter_by(user_id=identity["user_id"]).first()
    if not customer:
        raise HTTPException(404, "Customer profile not found")
    return {"id": customer.id, "full_name": customer.full_name, "phone": customer.phone,
            "kyc_status": customer.kyc_status}
