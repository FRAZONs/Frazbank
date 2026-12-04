import os
from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from fastapi import Request


class Base(DeclarativeBase):
    pass


def configure_database(app, models_module: str) -> None:
    import importlib

    module = importlib.import_module(models_module)
    engine = create_engine(os.environ["DATABASE_URL"], pool_pre_ping=True)
    app.state.engine = engine
    app.state.session_factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    @app.on_event("startup")
    def create_tables() -> None:
        module.Base.metadata.create_all(engine)


def get_session(request: Request) -> Generator[Session, None, None]:
    session = request.app.state.session_factory()
    try:
        yield session
    finally:
        session.close()
