from bank_common.audit_summary import cost_per_1000, outcome_group, public_record, short_user, summarize


def row(outcome, prompt=0, completion=0, masking="not_required", escalation="false", user="1234567890abcdef"):
    return {"guardrail_outcome": outcome, "prompt_tokens": prompt, "completion_tokens": completion,
            "total_tokens": prompt + completion, "masking_status": masking, "escalation": escalation,
            "user_id": user}


def test_outcomes_are_grouped():
    assert outcome_group("allowed") == "answered"
    assert outcome_group("pii_masked") == "answered"
    assert outcome_group("blocked_prompt_injection") == "blocked"
    assert outcome_group("refused_out_of_scope") == "refused"
    assert outcome_group("cross_customer_access_denied") == "refused"
    assert outcome_group("not_found") == "not_found"
    assert outcome_group("ingestion_completed") == "ingestion"
    assert outcome_group("content_filtered") == "error"


def test_public_record_shortens_user_and_adds_group():
    record = public_record(row("allowed"))
    assert record["user_id"] == short_user("1234567890abcdef") == "12345678"
    assert record["group"] == "answered"


def test_summary_counts_and_tokens():
    rows = [row("allowed", 400, 100), row("pii_masked", 300, 50, masking="masked"), row("blocked_prompt_injection"),
            row("not_found", 12), row("refused_out_of_scope", escalation="true"),
            row("ingestion_completed", 900, 0)]
    s = summarize(rows)
    assert (s["requests"], s["answered"], s["blocked"], s["not_found"], s["refused"]) == (5, 2, 1, 1, 1)
    assert s["pii_masked"] == 1 and s["escalations"] == 1
    assert s["prompt_tokens"] == 400 + 300 + 12 and s["completion_tokens"] == 150
    assert s["model_calls"] == 2
    assert s["avg_prompt_tokens"] == 350.0 and s["avg_completion_tokens"] == 75.0


def test_ingestion_rows_do_not_count_as_questions():
    s = summarize([row("ingestion_completed", 5000, 0)])
    assert s["requests"] == 0 and s["total_tokens"] == 0


def test_cost_needs_prices_and_is_none_otherwise():
    assert summarize([row("allowed", 1000, 200)])["estimated_usd_per_1000"] is None
    # 1000 prompt tokens at $2/1M plus 200 completion at $8/1M = $0.0036 per question -> $3.6 per 1,000
    assert cost_per_1000(1000, 200, "2", "8") == 3.6
    assert summarize([row("allowed", 1000, 200)], "2", "8")["estimated_usd_per_1000"] == 3.6
    assert cost_per_1000(1000, 200, "abc", "8") is None


def test_empty_summary_is_safe():
    s = summarize([])
    assert s["requests"] == 0 and s["avg_prompt_tokens"] == 0 and s["estimated_usd_per_1000"] is None
