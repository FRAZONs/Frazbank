from tests.conftest import auth


def test_lookup_returns_only_masked_details(service_client):
    module, client = service_client("bank_services.account")
    with client:
        created = client.post("/accounts", json={"account_type": "SAVINGS"}, headers=auth("owner-1")).json()
        found = client.get("/accounts/lookup", params={"account_number": created["account_number"]},
                           headers=auth("someone-else"))
    assert found.status_code == 200
    body = found.json()
    assert body["id"] == created["id"]
    assert body["account_number_masked"].endswith(created["account_number"][-4:])
    assert created["account_number"] not in body["account_number_masked"]
    assert set(body) == {"id", "account_number_masked", "account_type"}


def test_lookup_requires_auth_and_valid_number(service_client):
    module, client = service_client("bank_services.account")
    with client:
        assert client.get("/accounts/lookup", params={"account_number": "123456789012"}).status_code == 401
        assert client.get("/accounts/lookup", params={"account_number": "12ab"},
                          headers=auth("u")).status_code == 422
        assert client.get("/accounts/lookup", params={"account_number": "123456789012"},
                          headers=auth("u")).status_code == 404


def test_lookup_is_not_shadowed_by_account_id_route(service_client):
    module, client = service_client("bank_services.account")
    paths = [route.path for route in module.app.routes]
    assert paths.index("/accounts/lookup") < paths.index("/accounts/{account_id}")
