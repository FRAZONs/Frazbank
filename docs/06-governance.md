# Responsible AI and governance

## Risks and controls implemented

- Unsupported policy answers: Blob-backed retrieval, similarity threshold, safe not-found response, validated JSON, and metadata-derived citations.
- Customer privacy: PII masking before model calls; transaction tool checks authenticated ownership before model invocation; audit records avoid raw prompt content and include an explicit masking status.
- Prompt injection and out-of-scope requests: input pattern checks, narrow system prompts, constrained tool surface, and refusal responses.
- Abuse and cost: gateway per-user AI rate window and bounded output tokens.
- Traceability: audit records include timestamp, user ID, correlation ID, template name/version, deployment, token counts, sources, guardrail outcome, escalation flag, and masking status. Failed or rejected AI endpoint requests receive fallback audit records without storing request bodies.
- Human support: requests for a human are recorded with an escalation flag and a returned escalation message.
- Transaction explanation: ownership is checked using the JWT subject before the model call, the function call is required, model-supplied account IDs must match the caller-selected account, and the transaction service rechecks ownership before returning rows.
- Browser experience: the assistant can show a client-side sensitive-data warning, grounded sources/confidence and the AI disclaimer; it handles rate-limit responses with retry guidance and correlation IDs for service errors. The demo-only local mock is labelled and uses synthetic data. UI indicators are for clarity and are not security boundaries.

## Limitations

Pattern-based injection detection and PII masking are not complete detectors. Confidence is not calibrated. Gateway rate limits are process-local. Model/provider content filters remain enabled but are not a substitute for application checks. Audit logs should have production retention, access control, and tamper-evidence. Internal service token protection should be replaced with workload identity/mTLS. Human escalation currently records a request but does not connect to a staffed support queue. These controls are not sufficient for production banking or regulated decisions.

The browser's PII warning is heuristic and may produce false positives or miss sensitive input; actual masking is performed by the server before model calls. The browser does not enforce authorization, grounding, cross-customer data isolation, or the AI rate limit. Those controls are server-side. The client can only explain a returned 429 and display retry guidance; it cannot safely override or extend the server limit. Never rely on UI-only checks to protect customer data.

Do not upload real customer data. Verify sample audit output has no unmasked PII before presentation.

## Admin oversight (implemented)

- `GET /ai/audit` (ADMIN only, also in the web app as **AI audit**) shows every AI request's outcome, template version, token counts, sources, masking status and correlation ID, with summary counts and a cost estimate when model prices are configured. The audit table does not store question text, and the view shortens user IDs.
- `GET /system/health` (ADMIN only, **System** in the web app) reports each service's health through the gateway.
- `scripts/run_eval.py` replays the evaluation set and, with admin credentials, confirms from the audit trail that the PII question was masked server-side. These views support oversight; they do not replace the server-side controls.

