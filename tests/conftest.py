import importlib
import sys

import pytest
from fastapi.testclient import TestClient

SECRET = "test-secret-value-that-is-at-least-32-characters"


@pytest.fixture()
def service_client(monkeypatch, tmp_path):
    """Build a service app against a throwaway SQLite file. Usage: service_client("bank_services.account")."""
    def build(module_name: str):
        monkeypatch.setenv("JWT_SECRET", SECRET)
        monkeypatch.setenv("INTERNAL_SERVICE_TOKEN", "internal-test-token")
        monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'svc.db'}")
        from bank_common.db import Base
        Base.metadata.clear()  # services share one Base here; in production each runs in its own process
        sys.modules.pop(module_name, None)
        module = importlib.import_module(module_name)
        return module, TestClient(module.app)
    return build


def auth(user_id: str, role: str = "CUSTOMER") -> dict:
    from bank_common.security import issue_token
    monkey_secret = SECRET
    import os
    os.environ.setdefault("JWT_SECRET", monkey_secret)
    return {"Authorization": f"Bearer {issue_token(user_id, role)}"}
