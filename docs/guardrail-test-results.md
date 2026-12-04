# Guardrail test results

Offline guardrail and RAG helper tests were run on 2026-12-04 with `python -m pytest -q tests/test_ai_helpers.py tests/test_rag_metadata.py` (10 passed).

| Check | Result |
|---|---|
| Card number masking | Passed |
| Email masking | Passed |
| Phone masking | Passed |
| Aadhaar-style identifier masking | Passed |
| Out-of-scope/action refusal detection | Passed |
| Cross-customer request detection | Passed |
| Two prompt-injection phrases detected | Passed |
| Model-requested account differs from caller account | Passed |

These are deterministic helper tests, not a penetration assessment or Azure content-filter integration test. Live endpoint behavior, Azure content filtering, authenticated ownership, and audit persistence must also be verified using `python scripts/smoke_test.py` against a configured Compose deployment.
