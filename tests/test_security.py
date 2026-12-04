from bank_common.security import issue_token


def test_issued_jwt_contains_expected_identity(monkeypatch):
    from jose import jwt

    monkeypatch.setenv("JWT_SECRET", "test-secret-value-that-is-at-least-32-characters")
    token = issue_token("customer-1", "CUSTOMER")
    claims = jwt.decode(token, "test-secret-value-that-is-at-least-32-characters", algorithms=["HS256"])
    assert claims["sub"] == "customer-1"
    assert claims["role"] == "CUSTOMER"
