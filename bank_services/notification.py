import asyncio
import json
import logging
import os
import uuid
from datetime import datetime, timezone

import aio_pika
from sqlalchemy import DateTime, String, Text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Mapped, Session, mapped_column

from bank_common.db import Base, configure_database, get_session
from bank_common.http import create_app
from bank_common.security import get_identity
from fastapi import Depends, Header


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), index=True)
    event_id: Mapped[str] = mapped_column(String(36), unique=True)
    event_type: Mapped[str] = mapped_column(String(64))
    message: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


app = create_app("Bank Notification Service")
configure_database(app, "bank_services.notification")


async def consume_queue(queue, event_type: str):
    async with queue.iterator() as iterator:
        async for message in iterator:
            async with message.process():
                event = json.loads(message.body)
                event_id = event.get("transaction_id") or event["event_id"]
                logging.getLogger("bank").info("notification_event_received event_id=%s event_type=%s correlation_id=%s",
                    event_id, event_type, event.get("correlation_id", ""))
                session = app.state.session_factory()
                try:
                    if not session.query(Notification).filter_by(event_id=event_id).first():
                        if event_type == "TRANSFER_COMPLETED":
                            message_text = f"Transfer of {event['amount']} completed for account {event['account_id']}"
                        else:
                            message_text = "Successful login recorded"
                        session.add(Notification(id=str(uuid.uuid4()), event_id=event_id,
                            user_id=event["user_id"], event_type=event_type, message=message_text))
                        session.commit()
                except SQLAlchemyError:
                    session.rollback()
                    logging.getLogger("bank").exception("notification_persist_failed event_id=%s", event_id)
                    raise
                finally:
                    session.close()


async def consume_events():
    url = os.environ.get("RABBITMQ_URL")
    if not url:
        raise RuntimeError("RABBITMQ_URL is required")
    connection = await aio_pika.connect_robust(url)
    channel = await connection.channel()
    transfer_queue = await channel.declare_queue("transfer-completed", durable=True)
    login_queue = await channel.declare_queue("login-completed", durable=True)
    await asyncio.gather(consume_queue(transfer_queue, "TRANSFER_COMPLETED"),
                         consume_queue(login_queue, "LOGIN_COMPLETED"))


@app.on_event("startup")
async def start_consumer():
    app.state.consumer_task = asyncio.create_task(consume_events())


@app.on_event("shutdown")
async def stop_consumer():
    task = getattr(app.state, "consumer_task", None)
    if task:
        task.cancel()


@app.get("/internal/notifications")
def notifications(user_id: str, internal_token: str | None = Header(default=None, alias="X-Internal-Token"),
                  db: Session = Depends(get_session)):
    if not os.environ.get("INTERNAL_SERVICE_TOKEN") or internal_token != os.environ["INTERNAL_SERVICE_TOKEN"]:
        from fastapi import HTTPException
        raise HTTPException(403, "Internal access denied")
    return [{"id": n.id, "type": n.event_type, "message": n.message,
             "created_at": n.created_at.isoformat()} for n in
            db.query(Notification).filter_by(user_id=user_id).order_by(Notification.created_at.desc()).all()]


@app.get("/notifications")
def my_notifications(identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    rows = (db.query(Notification).filter_by(user_id=identity["user_id"])
            .order_by(Notification.created_at.desc()).all())
    return [{"id": n.id, "type": n.event_type, "message": n.message,
             "created_at": n.created_at.isoformat()} for n in rows]
