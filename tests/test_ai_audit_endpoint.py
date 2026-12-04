import json
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from tests.conftest import auth

pytest.importorskip("qdrant_client")
pytest.importorskip("tiktoken")


def seed(module, rows):
    session = module.app.state.session_factory()
    try:
        base = datetime.now(timezone.utc)
        for i, (outcome, prompt, completion, masking) in enumerate(rows):
            session.add(module.AuditLog(
                id=str(uuid.uuid4()), timestamp=base - timedelta(minutes=i), user_id="abcdef0123456789-user",
                correlation_id=f"corr-{i}", template_name="policy-answer", template_version="rag-v1",
                deployment="test-deploy", prompt_tokens=prompt, completion_tokens=completion,
                total_tokens=prompt + completion, retrieved_sources=json.dumps(["fees.txt (page 1)"] if completion else []),
                guardrail_outcome=outcome, escalation="false", masking_status=masking))
        session.commit()
    finally:
        session.close()


@pytest.fixture()
def ai(service_client, monkeypatch):
    module, client = service_client("bank_services.ai_assistant")
    monkeypatch.delenv("AZURE_CHAT_INPUT_PRICE_PER_1M", raising=False)
    monkeypatch.delenv("AZURE_CHAT_OUTPUT_PRICE_PER_1M", raising=False)
    with client:
        seed(module, [("allowed", 400, 100, "not_required"), ("pii_masked", 300, 60, "masked"),
                      ("blocked_prompt_injection", 0, 0, "not_checked"), ("not_found", 12, 0, "not_required"),
                      ("refused_out_of_scope", 0, 0, "not_checked")])
        yield module, client


def test_audit_requires_admin(ai):
    _, client = ai
    assert client.get("/ai/audit").status_code == 401
    assert client.get("/ai/audit", headers=auth("c1", "CUSTOMER")).status_code == 403


def test_audit_returns_summary_and_masked_records(ai):
    _, client = ai
    body = client.get("/ai/audit", headers=auth("admin-1", "ADMIN")).json()
    assert body["summary"]["requests"] == 5
    assert body["summary"]["answered"] == 2 and body["summary"]["blocked"] == 1
    assert body["summary"]["pii_masked"] == 1
    assert body["summary"]["estimated_usd_per_1000"] is None  # prices not configured
    first = body["records"][0]
    assert first["user_id"] == "abcdef01"  # shortened
    assert {"correlation_id", "template_version", "total_tokens", "guardrail_outcome", "masking_status", "group"} <= set(first)
    assert "question" not in first and "prompt" not in first


def test_audit_filter_and_limit(ai):
    _, client = ai
    headers = auth("admin-1", "ADMIN")
    blocked = client.get("/ai/audit", params={"group": "blocked"}, headers=headers).json()
    assert [r["guardrail_outcome"] for r in blocked["records"]] == ["blocked_prompt_injection"]
    assert blocked["summary"]["requests"] == 5  # tiles describe everything, not the filtered page
    assert len(client.get("/ai/audit", params={"limit": 2}, headers=headers).json()["records"]) == 2


def test_audit_cost_uses_configured_prices(ai, monkeypatch):
    _, client = ai
    monkeypatch.setenv("AZURE_CHAT_INPUT_PRICE_PER_1M", "2")
    monkeypatch.setenv("AZURE_CHAT_OUTPUT_PRICE_PER_1M", "8")
    summary = client.get("/ai/audit", headers=auth("admin-1", "ADMIN")).json()["summary"]
    assert summary["model_calls"] == 2 and summary["estimated_usd_per_1000"] is not None


def test_gpt5_chat_uses_supported_completion_parameters(ai, monkeypatch):
    module, _ = ai
    captured = {}
    monkeypatch.setenv("AZURE_OPENAI_CHAT_MODEL", "gpt-5-nano")
    monkeypatch.setattr(module, "azure_call", lambda operation, payload: captured.update(
        operation=operation, payload=payload) or {})
    tools = [{"type": "function", "function": {"name": "get_recent_transactions"}}]

    module.invoke_chat([{"role": "user", "content": "question"}], tools, force_tool=True)

    assert captured["operation"] == "chat/completions"
    assert captured["payload"]["max_completion_tokens"] == 500
    assert "temperature" not in captured["payload"]
    assert "top_p" not in captured["payload"]
    assert "max_tokens" not in captured["payload"]
    assert captured["payload"]["tool_choice"]["function"]["name"] == "get_recent_transactions"


def test_non_gpt5_chat_keeps_legacy_sampling_parameters(ai, monkeypatch):
    module, _ = ai
    captured = {}
    monkeypatch.setenv("AZURE_OPENAI_CHAT_MODEL", "gpt-4o")
    monkeypatch.setattr(module, "azure_call", lambda operation, payload: captured.update(
        operation=operation, payload=payload) or {})

    module.invoke_chat([{"role": "user", "content": "question"}])

    assert captured["payload"]["temperature"] == 0.2
    assert captured["payload"]["top_p"] == 1.0
    assert captured["payload"]["max_tokens"] == 500
    assert "max_completion_tokens" not in captured["payload"]


def test_azure_v1_call_uses_resource_route_and_deployment_model(ai, monkeypatch):
    module, _ = ai
    captured = {}
    monkeypatch.setenv("AZURE_OPENAI_ENDPOINT", "https://resource.openai.azure.com")
    monkeypatch.setenv("AZURE_OPENAI_API_KEY", "test-key")
    monkeypatch.setenv("AZURE_OPENAI_API_VERSION", "v1")
    monkeypatch.setenv("AZURE_OPENAI_CHAT_DEPLOYMENT", "nano-deployment")

    def fake_post(url, **kwargs):
        captured.update(url=url, **kwargs)
        return SimpleNamespace(
            status_code=200,
            text="{}",
            is_error=False,
            json=lambda: {"choices": [], "usage": {}},
        )

    monkeypatch.setattr(module.httpx, "post", fake_post)
    module.azure_call("chat/completions", {"messages": []})

    assert captured["url"] == "https://resource.openai.azure.com/openai/v1/chat/completions"
    assert captured["json"]["model"] == "nano-deployment"
