# Architecture and data ownership

The API gateway is the only published API port. The optional `web` nginx container serves the static frontend on port 8080 and proxies `/api/` to the gateway. The gateway routes REST requests, validates bearer JWTs, applies a per-user AI request window, forwards correlation IDs, and enforces the document ADMIN boundary. It allows configured browser origins through `CORS_ORIGINS`; each service independently validates JWTs where user identity is required.

| Service | Owned data | Responsibility |
|---|---|---|
| auth-service | `auth-db` | Registration, password verification, JWT issuance |
| customer-service | `customer-db` | Customer profile and KYC status |
| account-service | `account-db` | Account ownership, account type, balances, idempotent transfer keys |
| transaction-service | `transaction-db` | Deposit, withdrawal, transfer and statement records |
| card-service | `card-db` | Customer-owned card controls; stores only a generated last-four display value, never a PAN or CVV |
| notification-service | `notification-db` | Asynchronously consumed transfer notifications |
| ai-assistant-service | `ai-db`, Qdrant collection | AI audit records, vectorized policy chunks |
| document-service | Azure Blob Storage only | ADMIN document operations |
| web | Static files in the image | Browser app and landing page; no application database |

PostgreSQL instances are separated by service in Compose. No service queries another service's database. Qdrant is the local vector store; Azure Blob Storage is the sole bank-document store. REST calls use explicit timeouts and a shared internal service token for internal-only operations.

## Browser application

The vanilla JavaScript app is served at `/app.html` by nginx, or can be opened locally at `web/app.html` without Docker. The API client probes `/api/health` and `http://localhost:8000/health`; when neither is available it switches to an explicitly labelled browser-only demo backed by local storage. Demo data is synthetic and does not leave the browser. The demo mode implements sample banking, cards, notifications, and keyword policy responses, but does not connect to Azure or represent production banking. Live app requests use bearer authentication and the gateway.

The customer UI covers accounts, payments, statements, cards, AI assistance, notifications, and settings. ADMIN routes expose the document console. `GET /accounts/lookup?account_number=<12 digits>` is an authenticated payee-verification route and returns only the account ID, masked number, and type; it does not reveal the balance or owner.

## Transfer flow

The transaction service asks account-service to apply a transfer in one account database transaction, using the request ID for idempotency. Once account-service returns success, transaction-service records outgoing/incoming activity and publishes a durable RabbitMQ event. Successful logins also publish events. Notification-service consumes both independently and deduplicates persisted events. Since account balances and transaction records are in separate databases, the demo does not claim distributed atomicity; use a transactional outbox/saga plus reconciliation in production.

## AI flow

ADMIN uploads are stored in Azure Blob Storage. Ingestion reads Blob content, extracts text and page metadata, chunks with overlap, calls Azure OpenAI embeddings, and upserts vectors in Qdrant. Chat masks common PII, blocks obvious injection and unsupported actions, embeds the question, retrieves top-k chunks, and applies the threshold. No qualifying evidence means a fixed not-found response and no chat completion call. Otherwise a versioned prompt is sent to Azure OpenAI and a JSON response is validated. The response includes citations assembled from retrieved metadata.

Transaction explanation derives the user ID from the authenticated JWT, validates requested-account ownership through transaction-service/account-service before calling Azure OpenAI, and forces the `get_recent_transactions` function tool. The service rejects a model-requested account ID that differs from the caller's account, then returns only owner-filtered records to the model. A cross-customer request receives 403 without sending the question to the model.

The browser assistant presents the policy and personal-transaction modes, citation/confidence/usage details, a client-side PII warning, and distinct refusal, not-found, and rate-limit states. Those visual hints are not security controls: server-side validation, masking, grounding, ownership checks, and rate limiting remain authoritative.

Each AI API request receives an audit record, including rejected or failed requests. Audit fields include timestamp, authenticated user ID (or `anonymous` for invalid/missing identity), correlation ID, template name/version, deployment, usage counts, retrieved source metadata, guardrail outcome, escalation state, and PII masking state. Raw prompt text and unmasked PII are never written to audit records.

## Failure handling and security boundaries

Services return JSON errors with correlation IDs. Internal calls time out. JWT roles and customer ownership are checked server-side. The internal service token is a local prototype boundary, not a replacement for mTLS or workload identity. Do not expose internal routes publicly.
