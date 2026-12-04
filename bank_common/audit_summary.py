"""Pure helpers for the admin AI-audit view. No framework or database imports so they are easy to test.

Audit rows are plain dicts (see ai-assistant AuditLog). Nothing here adds personal data: user ids are
shortened and the question text is never stored in the audit table in the first place.
"""

ANSWERED = {"allowed", "pii_masked"}
BLOCKED = {"blocked_prompt_injection"}
REFUSED = {"refused_out_of_scope", "cross_customer_access_denied"}
NOT_FOUND = {"not_found"}
NON_QUESTION = {"ingestion_completed"}


def outcome_group(outcome: str) -> str:
    """Bucket a guardrail outcome for filtering and the summary tiles."""
    if outcome in ANSWERED:
        return "answered"
    if outcome in BLOCKED:
        return "blocked"
    if outcome in REFUSED:
        return "refused"
    if outcome in NOT_FOUND:
        return "not_found"
    if outcome in NON_QUESTION:
        return "ingestion"
    return "error"


def short_user(user_id: str) -> str:
    """Admins see enough to tell users apart, not a full identifier."""
    return (user_id or "")[:8]


def public_record(row: dict) -> dict:
    out = dict(row)
    out["user_id"] = short_user(row.get("user_id", ""))
    out["group"] = outcome_group(row.get("guardrail_outcome", ""))
    return out


def cost_per_1000(avg_prompt: float, avg_completion: float, input_price_per_1m, output_price_per_1m):
    """Approximate USD per 1,000 questions, or None when prices are not configured.

    The audit table stores one prompt-token figure per request that includes embedding tokens, so this
    prices every prompt token at the chat input rate. Treat it as an upper-bound estimate."""
    if input_price_per_1m in (None, "") or output_price_per_1m in (None, ""):
        return None
    try:
        per_question = (avg_prompt * float(input_price_per_1m) + avg_completion * float(output_price_per_1m)) / 1_000_000
    except (TypeError, ValueError):
        return None
    return round(per_question * 1000, 6)


def summarize(rows: list[dict], input_price_per_1m=None, output_price_per_1m=None) -> dict:
    questions = [r for r in rows if outcome_group(r.get("guardrail_outcome", "")) != "ingestion"]
    groups = {"answered": 0, "blocked": 0, "refused": 0, "not_found": 0, "error": 0}
    for row in questions:
        groups[outcome_group(row.get("guardrail_outcome", ""))] += 1
    # Only requests that actually reached the model count towards the per-question token average.
    model_calls = [r for r in questions if r.get("completion_tokens", 0) > 0]
    prompt = sum(r.get("prompt_tokens", 0) for r in questions)
    completion = sum(r.get("completion_tokens", 0) for r in questions)
    total = sum(r.get("total_tokens", 0) for r in questions)
    count = len(model_calls)
    avg_prompt = sum(r.get("prompt_tokens", 0) for r in model_calls) / count if count else 0
    avg_completion = sum(r.get("completion_tokens", 0) for r in model_calls) / count if count else 0
    return {
        "requests": len(questions),
        "answered": groups["answered"], "blocked": groups["blocked"], "refused": groups["refused"],
        "not_found": groups["not_found"], "errors": groups["error"],
        "pii_masked": sum(1 for r in questions if r.get("masking_status") == "masked"),
        "escalations": sum(1 for r in questions if str(r.get("escalation", "")).lower() == "true"),
        "model_calls": count,
        "prompt_tokens": prompt, "completion_tokens": completion, "total_tokens": total,
        "avg_prompt_tokens": round(avg_prompt, 1), "avg_completion_tokens": round(avg_completion, 1),
        "estimated_usd_per_1000": cost_per_1000(avg_prompt, avg_completion, input_price_per_1m, output_price_per_1m),
        "cost_note": "Approximate: prompt tokens include embeddings and are priced at the chat input rate.",
    }
