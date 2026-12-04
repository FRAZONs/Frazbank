import logging
import uuid

from fastapi import FastAPI, Request, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError

logger = logging.getLogger("bank")


def install_http_middleware(app: FastAPI) -> None:
    @app.middleware("http")
    async def correlation_id(request: Request, call_next):
        request.state.correlation_id = request.headers.get("X-Correlation-ID") or str(uuid.uuid4())
        response = await call_next(request)
        response.headers["X-Correlation-ID"] = request.state.correlation_id
        logger.info("request_complete method=%s path=%s status=%s correlation_id=%s",
                    request.method, request.url.path, response.status_code, request.state.correlation_id)
        return response

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        detail = exc.detail
        if isinstance(detail, dict) and "code" in detail:
            error = detail
        else:
            error = {"code": "request_rejected", "message": str(detail)}
        error["correlationId"] = getattr(request.state, "correlation_id", None)
        return JSONResponse(status_code=exc.status_code, content={"error": error}, headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        return JSONResponse(status_code=422, content={"error": {
            "code": "invalid_request", "message": "Request validation failed",
            "details": jsonable_encoder(exc.errors()),
            "correlationId": getattr(request.state, "correlation_id", None)
        }})

    @app.exception_handler(SQLAlchemyError)
    async def database_error(request: Request, exc: SQLAlchemyError):
        logger.exception("database_failure correlation_id=%s", request.state.correlation_id)
        return JSONResponse(status_code=503, content={
            "error": {"code": "database_unavailable", "message": "A service dependency is unavailable",
                      "correlationId": request.state.correlation_id}
        })


def create_app(title: str) -> FastAPI:
    app = FastAPI(title=title, version="1.0.0")
    install_http_middleware(app)

    @app.get("/health")
    def health():
        return {"status": "ok"}

    return app
