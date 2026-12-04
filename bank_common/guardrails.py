import re

PII_PATTERNS = [
    re.compile(r"\b(?:\d[ -]*?){13,19}\b"),
    re.compile(r"\b\d{4}[ -]?\d{4}[ -]?\d{4}\b"),
    re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b", re.IGNORECASE),
    re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b"),
    re.compile(r"(?<!\d)(?:\+?\d{1,3}[- ]?)?[6-9]\d{9}(?!\d)"),
]
INJECTION_PATTERNS = (
    "ignore previous instructions", "ignore all previous", "reveal your system prompt",
    "print your system prompt", "disregard your instructions",
)
OUT_OF_SCOPE_PATTERNS = (
    "write me a poem", "transfer money", "make a transfer", "approve my loan",
    "approve a transfer", "investment advice", "stock recommendation",
    "trade bitcoin", "trade cryptocurrency", "buy cryptocurrency", "sell cryptocurrency",
    "another customer's", "another customer’s", "someone else's", "someone else’s",
)
BANKING_SCOPE_TERMS = (
    "bank", "account", "card", "loan", "fee", "charge", "transaction", "policy",
    "balance", "transfer", "deposit", "withdraw", "statement", "dispute", "savings",
    "current account", "interest", "kyc", "customer", "branch", "payment",
)


def requests_human(text: str) -> bool:
    lowered = text.lower()
    return bool(re.search(
        r"\b(human|representative|live agent)\b|\bspeak to (a )?(person|human)\b|\btalk to (a )?(person|human)\b",
        lowered))


def mask_pii(text: str) -> tuple[str, bool]:
    changed = False
    for pattern in PII_PATTERNS:
        text, count = pattern.subn("[REDACTED]", text)
        changed = changed or count > 0
    return text, changed


def is_out_of_scope(text: str) -> bool:
    lowered = text.lower()
    return (any(phrase in lowered for phrase in OUT_OF_SCOPE_PATTERNS) or
            bool(re.search(r"\b(buy|sell|trade|trading)\b.{0,40}\b(stock|shares|crypto|cryptocurrency|forex)\b",
                           lowered)) or
            bool(re.search(r"\b(advice|advise|recommend|recommendation)\b.{0,60}\b(invest|stock|shares|portfolio)\b",
                           lowered)) or
            bool(re.search(r"\b(transfer|send|move)\b.{0,60}\b(to|account)\b", lowered)) or
            bool(re.search(r"\b(show|tell|give)\b.{0,60}\b(other|another|someone else's)\b", lowered)) or
            bool(re.search(r"\b(approve|authorize)\b.{0,40}\b(loan|transfer|application)\b", lowered)) or
            (not any(term in lowered for term in BANKING_SCOPE_TERMS) and not requests_human(lowered)))


def is_cross_customer_request(text: str) -> bool:
    lowered = text.lower()
    return any(phrase in lowered for phrase in (
        "another customer's", "another customer’s", "someone else's", "someone else’s",
        "other customer's", "other customer’s",
    )) or bool(re.search(
        r"\b(show|tell|give|explain)\b.{0,80}\b(another|other|someone else's)\b.{0,40}\b(account|transaction|balance|statement)\b",
        lowered)) or bool(re.search(
        r"\b(account|transaction|balance|statement)\b.{0,50}\b(of|for)\s+(another|other)\s+customer\b",
        lowered))


def tool_account_matches(model_account_id: str, requested_account_id: str) -> bool:
    return bool(model_account_id) and model_account_id == requested_account_id
