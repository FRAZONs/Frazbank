import pytest
from fastapi import HTTPException

from tests.conftest import auth


@pytest.fixture()
def cards(service_client, monkeypatch):
    module, client = service_client("bank_services.card")
    owners = {"acct-owned-1": "owner-1"}

    def fake_verify(account_id, owner_id, correlation_id):
        if account_id not in owners:
            raise HTTPException(404, "Account not found")
        if owners[account_id] != owner_id:
            raise HTTPException(403, "Account belongs to another customer")

    monkeypatch.setattr(module, "verify_account_owner", fake_verify)
    with client:
        yield client


def issue(client, user="owner-1"):
    return client.post("/cards", json={"account_id": "acct-owned-1"}, headers=auth(user))


def test_issue_card_returns_only_last4(cards):
    response = issue(cards)
    assert response.status_code == 201
    body = response.json()
    assert len(body["last4"]) == 4 and body["last4"].isdigit()
    assert body["status"] == "ACTIVE"
    assert not {"pan", "number", "cvv", "card_number"} & set(body)


def test_cannot_issue_card_on_someone_elses_account(cards):
    assert issue(cards, "intruder").status_code == 403


def test_unknown_account_is_404(cards):
    response = cards.post("/cards", json={"account_id": "acct-missing-9"}, headers=auth("owner-1"))
    assert response.status_code == 404


def test_card_limit_per_customer(cards):
    for _ in range(3):
        assert issue(cards).status_code == 201
    assert issue(cards).status_code == 409


def test_list_shows_only_own_cards(cards):
    issue(cards)
    assert len(cards.get("/cards", headers=auth("owner-1")).json()) == 1
    assert cards.get("/cards", headers=auth("other")).json() == []


def test_freeze_and_toggle_controls(cards):
    card = issue(cards).json()
    headers = auth("owner-1")
    frozen = cards.patch(f"/cards/{card['id']}", json={"frozen": True}, headers=headers).json()
    assert frozen["status"] == "FROZEN"
    updated = cards.patch(f"/cards/{card['id']}", json={
        "frozen": False, "online_enabled": False, "international_enabled": True, "daily_limit": "25000"},
        headers=headers).json()
    assert updated["status"] == "ACTIVE"
    assert updated["online_enabled"] is False and updated["international_enabled"] is True
    assert updated["daily_limit"] == "25000.00"


def test_other_customer_cannot_modify_card(cards):
    card = issue(cards).json()
    assert cards.patch(f"/cards/{card['id']}", json={"frozen": True}, headers=auth("intruder")).status_code == 403


def test_daily_limit_validation(cards):
    card = issue(cards).json()
    headers = auth("owner-1")
    assert cards.patch(f"/cards/{card['id']}", json={"daily_limit": "999999"}, headers=headers).status_code == 422
    assert cards.patch(f"/cards/{card['id']}", json={"daily_limit": "-1"}, headers=headers).status_code == 422
