import asyncio
import os
import logging
import time
from collections import defaultdict, deque

import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from jose import JWTError, jwt

from bank_common.http import install_http_middleware

app = FastAPI(title="Bank API Gateway", version="1.0.0")
install_http_middleware(app)
DEFAULT_CORS_ORIGINS = ("http://localhost:5500,http://localhost:8080,"
                        "http://127.0.0.1:5500,http://127.0.0.1:8080")
# Added after the correlation-ID middleware so it is outermost and answers preflight requests itself.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.environ.get("CORS_ORIGINS", DEFAULT_CORS_ORIGINS).split(",") if o.strip()],
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Correlation-ID"],
    expose_headers=["X-Correlation-ID"],
)
logger = logging.getLogger("bank.gateway")
WINDOWS = defaultdict(deque)
ROUTES = {
    "/auth": "AUTH_SERVICE_URL",
    "/customers": "CUSTOMER_SERVICE_URL",
    "/accounts": "ACCOUNT_SERVICE_URL",
    "/transactions": "TRANSACTION_SERVICE_URL",
    "/notifications": "NOTIFICATION_SERVICE_URL",
    "/cards": "CARD_SERVICE_URL",
    "/documents": "DOCUMENT_SERVICE_URL",
    "/ai": "AI_SERVICE_URL",
}


@app.get("/health")
def health():
    return {"status": "ok"}


SERVICES = {
    "auth": "AUTH_SERVICE_URL", "customer": "CUSTOMER_SERVICE_URL", "account": "ACCOUNT_SERVICE_URL",
    "transaction": "TRANSACTION_SERVICE_URL", "notification": "NOTIFICATION_SERVICE_URL",
    "document": "DOCUMENT_SERVICE_URL", "card": "CARD_SERVICE_URL", "ai-assistant": "AI_SERVICE_URL",
}


async def probe_service(client: httpx.AsyncClient, name: str, env: str) -> dict:
    target = os.environ.get(env)
    if not target:
        return {"name": name, "status": "unconfigured", "latency_ms": None, "detail": f"{env} is not set"}
    started = time.monotonic()
    try:
        response = await client.get(target.rstrip("/") + "/health")
        latency = round((time.monotonic() - started) * 1000)
        ok = response.status_code == 200
        return {"name": name, "status": "ok" if ok else "down", "latency_ms": latency,
                "detail": None if ok else f"HTTP {response.status_code}"}
    except httpx.TimeoutException:
        return {"name": name, "status": "down", "latency_ms": None, "detail": "timed out"}
    except httpx.HTTPError:
        return {"name": name, "status": "down", "latency_ms": None, "detail": "unreachable"}


@app.get("/system/health")
async def system_health(request: Request):
    """ADMIN only: probe every downstream service's /health in parallel (2 s timeout each)."""
    authorization = request.headers.get("authorization", "")
    if not authorization.startswith("Bearer "):
        return JSONResponse(status_code=401, content={"error": {"code": "unauthorized", "message": "Bearer token required"}})
    try:
        identity = check_token(authorization[7:])
    except (JWTError, RuntimeError):
        return JSONResponse(status_code=401, content={"error": {"code": "unauthorized", "message": "Invalid or expired token"}})
    if identity.get("role") != "ADMIN":
        return JSONResponse(status_code=403, content={"error": {"code": "forbidden", "message": "ADMIN role required"}})
    async with httpx.AsyncClient(timeout=2.0) as client:
        results = await asyncio.gather(*(probe_service(client, n, e) for n, e in SERVICES.items()))
    services = [{"name": "api-gateway", "status": "ok", "latency_ms": 0, "detail": None}] + list(results)
    return {"checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "overall": "ok" if all(x["status"] == "ok" for x in services) else "degraded",
            "services": services}


def check_token(token: str):
    secret = os.environ.get("JWT_SECRET", "")
    if len(secret) < 32:
        raise RuntimeError("JWT_SECRET must contain at least 32 characters")
    return jwt.decode(token, secret, algorithms=["HS256"])


@app.api_route("/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def proxy(path: str, request: Request):
    full_path = "/" + path
    if full_path.startswith("/accounts/") and full_path.endswith("/statement"):
        service_env = "TRANSACTION_SERVICE_URL"
    else:
        service_env = next((env for prefix, env in ROUTES.items()
                            if full_path == prefix or full_path.startswith(prefix + "/")), None)
    if not service_env:
        return JSONResponse(status_code=404, content={"error": {"code": "not_found", "message": "Route not found"}})
    public = full_path in {"/auth/register", "/auth/login"}
    identity = None
    if not public:
        authorization = request.headers.get("authorization", "")
        if not authorization.startswith("Bearer "):
            return JSONResponse(status_code=401, content={"error": {"code": "unauthorized", "message": "Bearer token required"}})
        try:
            identity = check_token(authorization[7:])
        except (JWTError, RuntimeError):
            return JSONResponse(status_code=401, content={"error": {"code": "unauthorized", "message": "Invalid or expired token"}})
        if full_path.startswith("/documents") and identity.get("role") != "ADMIN":
            return JSONResponse(status_code=403, content={"error": {"code": "forbidden", "message": "ADMIN role required"}})
        if full_path.startswith("/ai/"):
            key = identity["sub"]
            queue = WINDOWS[key]
            now = time.monotonic()
            while queue and now - queue[0] > 60:
                queue.popleft()
            limit = int(os.environ.get("AI_RATE_LIMIT_PER_MINUTE", "10"))
            if len(queue) >= limit:
                logger.warning("ai_request_rate_limited user_id=%s correlation_id=%s",
                               key, request.state.correlation_id)
                return JSONResponse(status_code=429, content={"error": {"code": "rate_limited", "message": "AI request limit exceeded"}})
            queue.append(now)
    target = os.environ.get(service_env)
    if not target:
        return JSONResponse(status_code=503, content={"error": {"code": "service_unavailable", "message": f"{service_env} is not configured"}})
    headers = {"X-Correlation-ID": request.state.correlation_id}
    if "content-type" in request.headers:
        headers["content-type"] = request.headers["content-type"]
    if "authorization" in request.headers:
        headers["authorization"] = request.headers["authorization"]
    body = await request.body()
    try:
        # Ingestion embeds every chunk one by one and the chat model can take several seconds, so the
        # AI routes need longer than the default 15 s proxy timeout.
        upstream_timeout = 300.0 if full_path == "/ai/ingest" else 60.0 if full_path.startswith("/ai/") else 15.0
        async with httpx.AsyncClient(timeout=upstream_timeout) as client:
            upstream = await client.request(request.method, target.rstrip("/") + full_path,
                params=request.query_params, content=body, headers=headers)
        return Response(upstream.content, status_code=upstream.status_code,
                        headers={k: v for k, v in upstream.headers.items()
                                 if k.lower() not in {"content-length", "transfer-encoding", "connection"}})
    except httpx.TimeoutException:
        return JSONResponse(status_code=504, content={"error": {"code": "upstream_timeout", "message": "Service timed out",
                                            "correlationId": request.state.correlation_id}})
    except httpx.HTTPError:
        return JSONResponse(status_code=503, content={"error": {"code": "upstream_unavailable", "message": "Service unavailable",
                                            "correlationId": request.state.correlation_id}})
