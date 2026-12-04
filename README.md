# AI-Enabled Retail Bank Capstone

FastAPI microservices demo for the EY AI Training Assessment 2. Services are independently containerized, have distinct databases, and are exposed through the gateway at `http://localhost:8000`.

## Prerequisites

- Docker Desktop with Docker Compose v2.
- Python 3.12 for running the local test suite.
- An Azure OpenAI resource with chat and embedding deployments.
- An Azure Storage account.
- Azure credentials with access to create/read/write blobs in the configured account.

## Configure and start

```powershell
Copy-Item .env.example .env
```

Edit `.env` and set strong, unique values for `JWT_SECRET`, `INTERNAL_SERVICE_TOKEN`, `POSTGRES_PASSWORD`, and `RABBITMQ_PASSWORD`, plus Azure resource configuration. Use alphanumeric generated secrets for database/broker passwords to avoid URL-encoding issues. Do not commit `.env`.

```powershell
docker compose up --build
```

The web app is served at **http://localhost:8080** (nginx; it proxies `/api` to the gateway, so no CORS setup is needed). The public API is `http://localhost:8000`.

To run only the website without Docker, open `web/app.html` (or run `python -m http.server 5500` inside `web/`). It looks for a gateway at `localhost:8000` (allowed by `CORS_ORIGINS` in `.env`) and otherwise falls back to a clearly labelled in-browser demo mode with synthetic data. Import `postman/Bank-Capstone.postman_collection.json` to explore the API; each microservice publishes its own OpenAPI schema inside the Compose network. The gateway waits for service health checks. Each service also exposes its own `/health` endpoint inside the Compose network.

## API outline

- `POST /auth/register`, `POST /auth/login`
- `POST /customers`, `GET /customers/me`
- `POST /accounts`, `GET /accounts`, `GET /accounts/{id}`, `GET /accounts/lookup?account_number=` (payee check: masked number only)
- `POST /cards`, `GET /cards`, `PATCH /cards/{id}` (card-service; only the last four digits are ever stored)
- `POST /transactions/deposit`, `/transactions/withdraw`, `/transactions/transfer`
- `GET /notifications`
- `GET /accounts/{id}/statement?from=...&to=...`
- `POST /documents`, `GET /documents`, `DELETE /documents/{name}` (ADMIN)
- `POST /ai/ingest` (ADMIN), `POST /ai/chat`, `POST /ai/explain-transactions`
- `GET /ai/audit?limit=&group=` (ADMIN): audit records plus token/cost summary. `GET /system/health` (ADMIN): live health of every service

All routes except registration/login require a bearer token. Public registration only creates CUSTOMER accounts. For a local administrator demo, set `BOOTSTRAP_ADMIN_EMAIL` and a unique `BOOTSTRAP_ADMIN_PASSWORD` (at least 16 characters) in `.env`; provisioning runs only at auth-service startup and registration never permits choosing a role. `PROMPT_VARIANT` can be `plain`, `structured`, or `few-shot` for the prompt experiment.

## Azure setup and policy documents

1. Create an Azure OpenAI GPT-5 nano chat deployment and an embedding deployment. Set `AZURE_OPENAI_ENDPOINT` to the Azure OpenAI resource endpoint (not a Foundry project endpoint), set `AZURE_OPENAI_CHAT_MODEL=gpt-5-nano`, set `AZURE_OPENAI_CHAT_DEPLOYMENT` to the deployment name from Azure, and configure the embedding deployment, key, and API mode in `.env`. The provided example uses Azure OpenAI v1 (`AZURE_OPENAI_API_VERSION=v1`).
2. Create an Azure Storage account and set its connection string in `.env`.
3. The document service creates the `bank-policies` container on first use.
4. Log in with an ADMIN JWT and upload at least five approved bank policy documents using `POST /documents` as multipart form data.
5. Trigger `POST /ai/ingest`. Ingestion reads blobs from Azure Blob Storage, extracts text, chunks, embeds, and indexes it in local Qdrant.

The app does not ship authoritative bank policy documents. Use approved, assessment-specific sample documents. Do not upload real customer or confidential data.

## Core flow

1. Register two users and log each in.
2. Create profiles and open accounts.
3. Deposit funds, then call transfer with a unique `requestId` (repeat it to test idempotency).
4. Read statements and verify access to another customer's account returns 403.
5. Verify the asynchronous transfer notification at `GET /notifications`.
6. Upload policies as ADMIN, ingest, then test answerable and unanswerable AI questions.
7. Test PII masking, prompt-injection rejection, and transaction explanation.

To run the smoke test against a started deployment, set `SMOKE_CUSTOMER_A_EMAIL`, `SMOKE_CUSTOMER_A_PASSWORD`, `SMOKE_CUSTOMER_B_EMAIL`, and `SMOKE_CUSTOMER_B_PASSWORD`, then run `python scripts/smoke_test.py`. It checks account and transaction ownership (including a 403 from transaction explanation) plus the injection blocker. Set `SMOKE_ADMIN_EMAIL` and `SMOKE_ADMIN_PASSWORD` with `SMOKE_POLICY_FILE` and `SMOKE_POLICY_QUESTION` to test ADMIN upload, ingestion, a cited answer, and safe not-found. Set `SMOKE_AI_TESTS=1` to exercise the Azure-backed transaction explanation tool. These credentials are read from the process environment and are never printed.

## Capstone demo script

The browser UI can be explored without Docker by opening `web/app.html`; choose **Try as customer** or **Try as admin** to enter the clearly labelled synthetic demo. For the live integration demo, use the configured web app and real customer/admin credentials. Follow these ten steps:

1. **Register and authenticate:** use the login/open-account screen; in live mode register or sign in, and in demo mode use **Try as customer**.
2. **Create customer profile:** complete the profile onboarding form when prompted; view it from the Dashboard.
3. **Open accounts:** go to **Accounts**, open a Savings or Current account, and show its initial zero balance.
4. **Deposit and withdraw:** use an account's action panel; demonstrate that a withdrawal above the balance is rejected.
5. **Transfer safely:** open **Payments**, verify a recipient account, review the confirmation, and submit. Reuse the same request ID in Postman to demonstrate idempotency without a second debit.
6. **Inspect statement and isolation:** open **Accounts**, filter the statement dates, inspect newest-first rows and running balances, then use a second customer token to verify another customer's account is forbidden.
7. **Verify asynchronous alerts and cards:** view **Notifications** after a transfer, then open **Cards** to issue a card and exercise freeze and control toggles.
8. **Run the policy RAG flow:** as ADMIN open **Admin**, upload approved policy documents and run ingestion; show the AI assistant's answer with citations and the safe not-found response.
9. **Demonstrate AI guardrails:** in **AI Assistant**, try a grounded policy question, injection/out-of-scope examples, a sensitive-data warning, and the customer's own transaction explanation. Do not enter real PII.
10. **Explain observability and governance:** open **Settings** to show demo/live configuration and correlation-ID network entries; discuss server-side audits, rate limits, human escalation, and the UI/server control boundaries documented in `docs/06-governance.md`.

## Evaluation runner

`scripts/run_eval.py` runs `eval/evaluation.csv` against the running stack and scores each answer (cited answer, safe not-found, refusal, injection block, PII). Change one setting in `.env`, restart, then run it so experiments E1 to E5 are repeatable:

```powershell
$env:EVAL_EMAIL="customer@example.com"; $env:EVAL_PASSWORD="your-password-here"
python scripts/run_eval.py --label e1-structured --repeat 1
python scripts/run_eval.py --label e2-temp03 --repeat 5 --append-experiments --experiment-id E2 --variable temperature --config 0.3
```

It paces itself under the AI rate limit and retries on 429. Per-question results go to `eval/results/`. Optional `EVAL_ADMIN_EMAIL` / `EVAL_ADMIN_PASSWORD` let it confirm server-side PII masking from `/ai/audit`. With `--append-experiments` it adds a row to `eval/experiments.csv` containing only measured values; fill in `unsupported_statements` and the conclusion yourself. Cost appears only when the `AZURE_*_PRICE_PER_1M` values are set.

The admin screens **AI audit** and **System** in the web app show the audit trail with token usage and cost, and live service health.

## Tests and checks

```powershell
python -m pip install -r requirements.txt
python -m pytest
python -m compileall -q bank_common bank_services tests
docker compose config
```

`docs/guardrail-test-results.md` records the focused offline test evidence. `docs/sample-audit-log.json` is a synthetic example only. Follow `docs/05-experiments.md` to run Azure-backed experiments; actual accuracy and cost results must come from the team's own uploaded documents and Azure deployment.

For an end-to-end demo, run Compose from a clean clone and follow [docs/03-architecture.md](docs/03-architecture.md) and [docs/04-rag-pipeline.md](docs/04-rag-pipeline.md).

## Important prototype limitations

- Account balance updates are atomic within account-service's database. Transaction records live in a separate database; this prototype does not implement a distributed transaction or durable outbox. A production design should use an outbox/saga and reconciliation.
- The gateway's rate limiter is process-local; use shared storage for horizontally scaled deployments.
- ADMIN provisioning is supported only through the optional operator-controlled bootstrap email/password on auth-service startup; public registration cannot assign ADMIN.
- Configure current Azure model prices for cost estimates; pricing varies by model, deployment, region, and time.
- This is a training prototype, not a production banking system. Do not use real funds or sensitive customer information.
