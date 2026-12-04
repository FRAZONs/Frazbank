# Parallel task briefs (for Copilot)

## Status (updated)

| Task | State |
|---|---|
| 1 Gateway fixes, CORS, `/cards` route | **Done** (`tests/test_gateway.py`, 8 tests) |
| 2 `GET /accounts/lookup` | **Done** (`tests/test_account_lookup.py`) |
| 3 `card-service` | **Done** (`bank_services/card.py`, Dockerfile, compose, `tests/test_card_service.py`) |
| 4 `web` nginx container | **Done** (`services/web/`, compose `web:` on port 8080) |
| 5 Frontend core (shell, API client + demo mode, auth, onboarding, dashboard) | **Done** (`web/app.html`, `web/app.css`, `web/js/{ui,api,app}.js`, `web/js/pages/dashboard.js`) |
| 6 Accounts and payments pages | **Done** (`web/js/pages/accounts.js`, `payments.js`) |
| 7 AI assistant UI (`web/js/chat.js`, `pages/assistant.js`, landing widget) | **Done** (`web/js/chat.js`, `web/js/pages/assistant.js`, `web/chat-widget.css`) |
| 8 Admin, cards, notifications, settings pages | **Done** (`web/js/pages/{admin,cards,notifications,settings}.js`) |
| 9 Landing "Under the hood" section | **Done** (`web/index.html`, `web/script.js`, `web/styles.css`) |
| 10 Docs, Postman, evidence | **Done** (`docs/03-architecture.md`, `docs/06-governance.md`, Postman collection, README demo script) |

Frontend note: the assistant UI follows Task 7's 10,000-character client limit. The current backend default `MAX_INPUT_CHARS` remains 2,000, so long chat input can still be rejected by the server unless that deployment setting is raised.

Also fixed while doing these: `bank_common/errors.py` crashed (TypeError) on validation errors that carry a `Decimal` limit.
Local test run: `python -m pytest` (30 tests). On Python 3.14 the pinned `psycopg-binary` has no wheel, so install the
requirements without it for tests, or use Python 3.12 as the Dockerfiles do.

**Frontend contract as built (tasks 6 to 9 should use exactly this):**
- `app.html` already loads `js/chat.js` and `js/pages/{accounts,payments,cards,assistant,notifications,admin,settings}.js`
  with `<script defer>`. Just create your file; a missing page shows a "not installed yet" card.
- A page registers `Fraz.pages.<name> = { title, async render(view, ctx) { ...; return optionalCleanupFn } }`.
  `ctx = { params, go }`; `params` comes from `#/name?key=value`. Append into `view` (it is empty on entry).
- `Fraz.ui`: `h, svg, icon(name,size), money, date(iso,withTime), relTime, toast(msg,kind), modal({title,body,actions}), busy(button, asyncFn), count(el,to,ms)`.
  Icons available: home wallet send card bot bell shield gear pulse logout plus arrowUp arrowDown check x upload (add more in `ui.js` ICONS if needed).
- `Fraz.state`: `{ user, profile, accounts, refresh() }`. `Fraz.go('payments')` navigates.
- `Fraz.api.*` as listed in the shared contract, plus `api.mode`, `api.netLog()`, `api.onLog(fn)`, `api.setPreference(mode, base)`,
  `api.preference()`, `api.mockReset()`, `api.demoLogin('CUSTOMER'|'ADMIN')`, `api.newRequestId()`.
- Demo-mode-only extras on AI responses (the real API does not send them; treat as optional): `_outcome`
  (`blocked_prompt_injection | refused_out_of_scope | not_found | pii_masked | allowed`), `_masked` (bool), `_tool_call`
  (`{name, account_id, rows}`).
- Demo accounts: `demo@frazbank.test`, `rahul@frazbank.test` (payee account number `482190347761`) and `admin@frazbank.test`,
  all with password `demo-password-123`.
- The nginx CSP is `script-src 'self'`: **no inline `<script>` and no `onclick=` attributes** anywhere in `web/`.
- Styles to reuse in `app.css`: `.card .grid .g-2 .g-3 .g-21 .row .spread .btn(.primary/.ghost/.danger/.small/.block) .field .badge(.lime/.violet/.red/.amber) .tx .acct .list .empty .skeleton .table-wrap`.
  Put page-specific CSS in your own file (for example `web/chat-widget.css`) rather than editing `app.css`.

Each task below is self-contained and owns a **disjoint set of files**, so they can run in parallel branches.
Paste the "Shared context" block first, then ONE task block, into each Copilot session.

Rules for every task:
- Edit only the files listed under "Owns". If something outside is needed, leave a `TODO(task-N)` comment instead.
- Never commit `.env`, keys or connection strings. No real Azure calls are needed for any task.
- Do not start servers or Docker. Verify with `python -m pytest` (backend) or by opening `web/*.html` from disk (frontend).
- Branch name: `task-N-short-name`. Small commits.

---

## Shared context (paste with every task)

Project: Frazbank, a FastAPI microservices bank (see README.md, docs/03-architecture.md). Everything goes through the
gateway at `http://localhost:8000`. JWT bearer auth. Errors are always `{"error":{"code","message","correlationId"}}`.

Existing endpoints (request -> response):
- `POST /auth/register {email, password>=12 chars}` -> 201 `{id,email,role}`
- `POST /auth/login {email,password}` -> `{access_token, token_type, user:{id,email,role}}`
- `POST /customers {full_name, phone}` -> 201 `{id, full_name, kyc_status}`; `GET /customers/me` -> `{id,full_name,phone,kyc_status}` (404 until created)
- `POST /accounts {account_type:"SAVINGS"|"CURRENT"}` -> 201 `{id, account_number, account_type, balance}`; `GET /accounts` -> list; `GET /accounts/{id}`
- `POST /transactions/deposit|withdraw {account_id, amount}` -> 201 `{id, balance}` (withdraw too much -> 422 "Insufficient funds")
- `POST /transactions/transfer {from_account_id, to_account_id, amount, requestId(>=8 chars)}` -> 201 `{id, requestId, status:"completed", from_balance, to_balance}`; same requestId again -> `{..., idempotent:true}`
- `GET /accounts/{id}/statement?from=&to=` -> `[{id,type,amount,balance,created_at,description}]` newest first. `type` is DEPOSIT, WITHDRAW, TRANSFER_OUT or TRANSFER_IN
- `GET /notifications` -> `[{id,type,message,created_at}]` (type TRANSFER_COMPLETED or LOGIN_COMPLETED)
- `GET/POST /documents`, `DELETE /documents/{name}` (ADMIN) -> `[{name,last_modified}]`, `{name,size,container}`, `{deleted}`
- `POST /ai/ingest` (ADMIN) -> `{documents, chunks}`
- `POST /ai/chat {question}` -> `{answer, sources:["Doc p.N"], confidence:"low|medium|high", usage:{prompt_tokens,completion_tokens,total_tokens}, disclaimer, estimated_cost_per_1000_questions_usd?}`
- `POST /ai/explain-transactions {account_id, limit?, question?}` -> `{answer, confidence, usage, disclaimer}`
- Gateway rate-limits `/ai/*` (429 `rate_limited`).

New endpoints being added by these tasks (code against them now):
- `GET /accounts/lookup?account_number=XXXXXXXXXXXX` -> `{id, account_number_masked:"••••1234", account_type}` (404 if none)
- `POST /cards {account_id}` -> 201 card; `GET /cards` -> list; `PATCH /cards/{id} {frozen?, online_enabled?, international_enabled?, daily_limit?}` -> card.
  Card JSON: `{id, account_id, last4, brand:"VISA", status:"ACTIVE"|"FROZEN", online_enabled, international_enabled, daily_limit, created_at}`. Full card numbers are never stored or returned.

Frontend conventions (web/): vanilla JS, no build step, **classic scripts only (no ES modules; must work from file://)**.
Never put server data into `innerHTML`; use `textContent` or `Fraz.ui.h()`. Amounts arrive as strings. Use
`crypto.randomUUID()` for `requestId`. Design tokens are in `web/styles.css` `:root` (ink #07080d, lime #c6ff3d,
violet #8b7bff, coral #ff8a65; fonts Inter + Space Grotesk). Match that look: dark, rounded, lime accents, subtle motion,
respect `prefers-reduced-motion`.

Frontend global contract (Task 5 implements, all pages rely on it):
```js
window.Fraz = { api, state, ui, pages: {} };
// Fraz.api.* returns Promise<json> or throws ApiError {status, code, message, correlationId}
// Fraz.api.mode -> 'live' | 'demo'   (demo = in-browser mock of the same API)
// functions: register, login, me, createProfile, listAccounts, openAccount, lookupAccount, deposit, withdraw,
//   transfer, statement, notifications, listCards, issueCard, updateCard, chat, explain,
//   listDocuments, uploadDocument, deleteDocument, ingest, health, netLog()
// Fraz.state: { user:{id,email,role}, profile, accounts[] }  (accounts refreshed via Fraz.state.refresh())
// Fraz.ui: h(tag, attrs, ...children), toast(msg, kind), money(str), date(iso), modal({title, body, actions})
// Page module: Fraz.pages.<name> = { title, roles?: ['ADMIN'], render(root, ctx) { ...; return cleanupFn } }
// Hash routes: #/dashboard #/accounts #/payments #/cards #/assistant #/notifications #/admin #/settings
```

---

## Task 1: Gateway fixes, CORS and routing
**Owns:** `bank_services/gateway.py`, `tests/test_gateway.py`, `.env.example`, the `gateway:` block in `docker-compose.yml`
1. **Bug:** every `JSONResponse(404, {...})`, `(401, ...)`, `(403, ...)`, `(429, ...)`, `(503, ...)`, `(504, ...)` has its arguments reversed. Starlette's signature is `JSONResponse(content, status_code=...)`. Fix all of them (use keyword args).
2. Add `CORSMiddleware` (added last so it is outermost, so preflight works). Origins from env `CORS_ORIGINS` (comma separated, default `http://localhost:5500,http://localhost:8080,http://127.0.0.1:5500,http://127.0.0.1:8080`). Allow headers `Authorization, Content-Type, X-Correlation-ID`, expose `X-Correlation-ID`, methods GET/POST/PATCH/DELETE/OPTIONS. No wildcard origin with credentials.
3. Add route `"/cards": "CARD_SERVICE_URL"` to `ROUTES`; add `CARD_SERVICE_URL: http://card-service:8000` to the gateway compose env and `card-service` to its `depends_on`.
4. Document `CORS_ORIGINS` and `CARD_SERVICE_URL` in `.env.example`.
5. Tests with `fastapi.testclient.TestClient` and monkeypatched `httpx.AsyncClient`: 401 without token returns a JSON error body with status 401; unknown route 404; ADMIN-only `/documents` returns 403 for a CUSTOMER token; 429 after the AI limit; CORS preflight returns the allow-origin header for an allowed origin and none for a disallowed one.
Done when `python -m pytest` passes.

## Task 2: Account lookup endpoint (payee verification)
**Owns:** `bank_services/account.py`, `tests/test_account_lookup.py`
Add `GET /accounts/lookup?account_number=` **defined before** `/accounts/{account_id}` so it is not shadowed. Requires auth (`get_identity`). Validate the number is 12 digits (422 otherwise). Return only `{id, account_number_masked, account_type}`, never balance or owner. 404 if missing. Do not allow listing or partial matches. Tests use SQLite via `DATABASE_URL=sqlite://` style setup (see how other tests build the app) or direct function tests with an in-memory session.
Done when tests pass and the route order is verified by a test.

## Task 3: New `card-service` (own DB, own container)
**Owns:** `bank_services/card.py`, `services/card-service/Dockerfile`, `tests/test_card_service.py`, new `card-service:` and `card-db:` blocks appended to `docker-compose.yml` (plus a `card-db-data` volume)
Model after `bank_services/customer.py` and `services/customer-service/Dockerfile`. Table `cards`: id, owner_id, account_id, last4, brand, status, online_enabled, international_enabled, daily_limit (Numeric), created_at.
- `POST /cards {account_id}`: verify ownership by calling account-service `GET /internal/accounts/{id}?owner_id=` with `X-Internal-Token` (same pattern as `transaction.py: account_call`). Generate a random last4 only; never generate, store or return a full PAN/CVV. Max 3 active cards per user (409).
- `GET /cards` (own only), `PATCH /cards/{id} {frozen?, online_enabled?, international_enabled?, daily_limit?}` (403 if not owner; `daily_limit` 0 to 500000).
- Standard `create_app`, `install_validation_handler`, `/health`, correlation IDs as in the other services.
Tests: ownership 403, freeze toggles status, validation errors.
Done when tests pass and compose has healthchecks and `depends_on` like the other services.

## Task 4: `web` container (nginx) and run docs
**Owns:** `services/web/Dockerfile`, `services/web/nginx.conf`, a `web:` block in `docker-compose.yml`, the "Run" section of `README.md`
nginx serves `web/` statically on port 8080 and proxies `/api/` to `http://gateway:8000/` (strip the `/api` prefix, pass `Authorization`, `Content-Type` and `X-Correlation-ID`, `client_max_body_size 21m` for document uploads). Add security headers (CSP allowing only self plus fonts.googleapis.com/fonts.gstatic.com, X-Content-Type-Options, Referrer-Policy). `depends_on` the gateway healthcheck. README: how to open `http://localhost:8080`, and how to run the static site without Docker (`python -m http.server 5500` inside `web/`, which talks to `localhost:8000` and needs the CORS from Task 1).

## Task 5: Frontend core (shell, API client with demo mode, auth, dashboard)
**Owns:** `web/app.html`, `web/app.css`, `web/js/api.js`, `web/js/ui.js`, `web/js/app.js` (router, shell, auth, onboarding), `web/js/pages/dashboard.js`
Implement the global contract above exactly; other tasks code against it.
- `api.js`: base URL detection (try `/api/health`, then `http://localhost:8000/health`, else demo). Request helper with bearer token (sessionStorage), `X-Correlation-ID` per call, `ApiError`, and a ring buffer `netLog()` of the last 30 calls (method, path, status, ms, correlationId).
- **Demo mode:** an in-browser mock of every endpoint in the shared context (localStorage `fraz.mock.v1`): users, accounts with 12-digit numbers, deposits/withdrawals, atomic transfers with requestId idempotency, statements with running balance, notifications after transfers, cards, and a tiny keyword-RAG over 6 invented policy snippets with the same guardrail outcomes (injection block, PII masking, out-of-scope refusal, "not found"). A visible "Demo mode, not connected to the bank API" badge. "Try as customer" / "Try as admin" buttons only in demo mode.
- Shell: sidebar (bottom tab bar on mobile), top bar with user menu and a network-log drawer showing correlation IDs.
- Auth (login/register, password >= 12 chars hint), onboarding (create customer profile), dashboard (total balance, accounts, last 8 transactions merged from statements, a small SVG in/out chart computed from real statement data, notification count).
- Router loads page modules from `Fraz.pages`; unknown/forbidden role routes redirect to dashboard.
- `app.html` includes all `web/js/pages/*.js` files with `<script defer>` tags so other tasks only add their own file.

## Task 6: Accounts and payments pages
**Owns:** `web/js/pages/accounts.js`, `web/js/pages/payments.js`
- Accounts: list, "Open account" (savings/current), per-account panel with deposit/withdraw, statement with date filter (from/to), running balance, CSV download via Blob (client-side only).
- Payments: choose source account; destination is either one of the user's own accounts or an external account number resolved with `lookupAccount` (show masked number to confirm payee); amount validation (>0, <= balance); review step; submit with a fresh `crypto.randomUUID()` requestId; success screen shows both balances, the requestId, and a **"Retry with the same request ID"** button that resends it and shows the `idempotent: true` result without double-debit (this is demo step B4). Clear messages for 422 insufficient funds, 403, 404.

## Task 7: AI assistant UI (chatbot) and landing widget
**Owns:** `web/js/chat.js`, `web/js/pages/assistant.js`, `web/chat-widget.css`, and a single `<script>`/`<link>` pair added to `web/index.html`
`chat.js` exposes `Fraz.chat.mount(container, {mode})` reused by the full assistant page and a floating launcher on the landing page.
- Modes: "Bank policies" (`/ai/chat`) and "My transactions" (`/ai/explain-transactions` with an account picker).
- Each assistant bubble shows: answer (textContent only), source chips ("Doc p.3"), confidence badge, token usage (prompt/completion/total), estimated cost per 1,000 questions if present, the disclaimer line, and an "escalated to a human" note when the answer says so.
- Guardrail UX: show a "Sensitive data detected, masked before the model sees it" chip when the input matches card/phone/email/Aadhaar-style patterns (informational; the server does the real masking). Blocked/refused/not-found answers get distinct styles.
- Suggested prompts taken from the spec's evaluation set, including the attack prompts (injection, card number, "transfer 5,000", other customer's balance) so a live demo is one click each.
- Session token counter. Typing indicator, Enter to send, Shift+Enter newline, 10,000-char client guard matching the server, handle 429 (show retry-after countdown), 502/503 with a friendly message and the correlation ID.
- Landing widget: not logged in -> explain it needs login and link to `app.html#/login`; logged in or demo -> live chat.

## Task 8: Admin console, cards, notifications, settings pages
**Owns:** `web/js/pages/admin.js`, `web/js/pages/cards.js`, `web/js/pages/notifications.js`, `web/js/pages/settings.js`
- Admin (`roles:['ADMIN']`): documents table, drag-and-drop upload (pdf/docx/txt, 20 MB limit, client-side checks), delete with in-page confirm, "Run ingestion" with progress state and the returned `{documents, chunks}`, and a checklist panel for the capstone demo (5+ docs, ingestion run, re-run does not duplicate).
- Cards: list own cards with a styled card visual (only last4), freeze toggle, online/international toggles, daily limit slider (calls `updateCard`), "Issue card" per account. Handle the card service being unavailable gracefully.
- Notifications: list with type icons, relative time, auto-refresh every 15 s while the page is open.
- Settings: API base override, demo-mode toggle, clear local data, a view of the network log with correlation IDs.

## Task 9: Landing page "Under the hood" and wiring
**Owns:** `web/index.html` (except the Task 7 widget tags), `web/script.js`, `web/styles.css`
- Point nav "Log in" to `app.html#/login` and "Open account" CTAs to `app.html#/register`.
- Add an "Under the hood" section for the capstone audience: an animated service-map diagram (gateway, auth, customer, account, transaction, card, notification, document, ai-assistant, RabbitMQ, Postgres per service, Qdrant, Azure OpenAI, Azure Blob) built in inline SVG/CSS with hover to highlight the data path; a RAG pipeline stepper (Blob -> chunk -> embed -> Qdrant -> retrieve -> grounded answer with citation); a guardrails grid (PII masking, injection block, scope check, grounding, content filter, no leakage, disclaimer, audit log, rate limit).
- Replace the scripted chat demo section with a "Try the live assistant" call to action that opens the Task 7 widget.
- Keep reveal-on-scroll behaviour and the reduced-motion support; keep everything readable without scrolling triggers.

## Task 10: Docs, Postman and evidence
**Owns:** `docs/03-architecture.md`, `docs/06-governance.md`, `postman/Bank-Capstone.postman_collection.json`, `README.md` (everything except the Run section owned by Task 4)
Update the architecture doc with the new services (card-service, web), the lookup endpoint, CORS and the frontend's demo mode. Add Postman requests for `GET /accounts/lookup`, `POST/GET/PATCH /cards` and the "retry with same requestId" step. Add to the governance note the controls implemented in the UI (masking hint, disclaimer, rate-limit handling) and what is still server-only. Add a "Capstone demo script" section to the README mapping the spec's 10 demo steps to screens in the web app.

---

## Suggested order
Start Tasks 1, 2, 3, 4, 5 first (no dependencies). Tasks 6 to 9 code against the shared contract and can start at the same time, but should be merged after Task 5. Task 10 last.
