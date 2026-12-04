import httpx
import pytest
from fastapi.testclient import TestClient

SECRET = "test-secret-value-that-is-at-least-32-characters"


@pytest.fixture()
def gateway(monkeypatch):
    monkeypatch.setenv("JWT_SECRET", SECRET)
    monkeypatch.setenv("AI_RATE_LIMIT_PER_MINUTE", "2")
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:5500")
    for name in ("AUTH", "CUSTOMER", "ACCOUNT", "TRANSACTION", "NOTIFICATION", "DOCUMENT", "AI", "CARD"):
        monkeypatch.setenv(f"{name}_SERVICE_URL", f"http://{name.lower()}:8000")
    import importlib
    import bank_services.gateway as module
    module = importlib.reload(module)  # re-read CORS_ORIGINS
    module.WINDOWS.clear()
    calls = []

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def request(self, method, url, **kwargs):
            calls.append((method, url))
            return httpx.Response(200, json={"ok": True})

        async def get(self, url, **kwargs):
            if "card:8000" in url:
                raise httpx.ConnectError("refused")
            if "notification:8000" in url:
                return httpx.Response(503, json={})
            return httpx.Response(200, json={"status": "ok"})

    monkeypatch.setattr(module.httpx, "AsyncClient", FakeClient)
    return TestClient(module.app), calls


def token(role="CUSTOMER", user="u-1"):
    from bank_common.security import issue_token
    return {"Authorization": f"Bearer {issue_token(user, role)}"}


def test_missing_token_returns_json_401(gateway):
    client, _ = gateway
    response = client.get("/accounts")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthorized"


def test_invalid_token_returns_401(gateway):
    client, _ = gateway
    response = client.get("/accounts", headers={"Authorization": "Bearer nope"})
    assert response.status_code == 401


def test_unknown_route_returns_json_404(gateway):
    client, _ = gateway
    response = client.get("/nothing-here")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_documents_require_admin(gateway):
    client, calls = gateway
    assert client.get("/documents", headers=token("CUSTOMER")).status_code == 403
    assert calls == []
    assert client.get("/documents", headers=token("ADMIN")).status_code == 200


def test_cards_route_is_proxied(gateway):
    client, calls = gateway
    assert client.get("/cards", headers=token()).status_code == 200
    assert calls[-1] == ("GET", "http://card:8000/cards")


def test_statement_goes_to_transaction_service(gateway):
    client, calls = gateway
    client.get("/accounts/abc/statement", headers=token())
    assert calls[-1][1].startswith("http://transaction:8000/accounts/abc/statement")


def test_ai_rate_limit_returns_429(gateway):
    client, _ = gateway
    headers = token()
    assert client.post("/ai/chat", headers=headers, json={}).status_code == 200
    assert client.post("/ai/chat", headers=headers, json={}).status_code == 200
    limited = client.post("/ai/chat", headers=headers, json={})
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "rate_limited"


def test_cors_preflight_allows_configured_origin_only(gateway):
    client, _ = gateway
    asked = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization"}
    ok = client.options("/accounts", headers={"Origin": "http://localhost:5500", **asked})
    assert ok.status_code == 200
    assert ok.headers["access-control-allow-origin"] == "http://localhost:5500"
    bad = client.options("/accounts", headers={"Origin": "http://evil.example", **asked})
    assert "access-control-allow-origin" not in bad.headers


def test_system_health_requires_admin(gateway):
    client, _ = gateway
    assert client.get("/system/health").status_code == 401
    assert client.get("/system/health", headers=token("CUSTOMER")).status_code == 403


def test_system_health_reports_each_service(gateway):
    client, _ = gateway
    body = client.get("/system/health", headers=token("ADMIN")).json()
    by_name = {s["name"]: s for s in body["services"]}
    assert set(by_name) == {"api-gateway", "auth", "customer", "account", "transaction", "notification",
                            "document", "card", "ai-assistant"}
    assert by_name["auth"]["status"] == "ok" and by_name["auth"]["latency_ms"] is not None
    assert by_name["card"]["status"] == "down" and by_name["card"]["detail"] == "unreachable"
    assert by_name["notification"]["status"] == "down" and by_name["notification"]["detail"] == "HTTP 503"
    assert body["overall"] == "degraded"


def test_system_health_marks_missing_config(gateway, monkeypatch):
    client, _ = gateway
    monkeypatch.delenv("CARD_SERVICE_URL")
    by_name = {s["name"]: s for s in client.get("/system/health", headers=token("ADMIN")).json()["services"]}
    assert by_name["card"]["status"] == "unconfigured"
