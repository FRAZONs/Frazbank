import hashlib
import json
import logging
import os
import time
import uuid
from datetime import datetime, timezone
from io import BytesIO
from typing import Literal

import httpx
import tiktoken
from azure.storage.blob import BlobServiceClient
from azure.core.exceptions import ResourceExistsError
from docx import Document
from fastapi import Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field, ValidationError
from pypdf import PdfReader
from qdrant_client import QdrantClient, models
from sqlalchemy import DateTime, Integer, String, Text, inspect, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Mapped, Session, mapped_column

from bank_common.audit_summary import outcome_group, public_record, summarize
from bank_common.db import Base, configure_database, get_session
from bank_common.errors import install_validation_handler
from bank_common.guardrails import (
    INJECTION_PATTERNS,
    is_cross_customer_request,
    is_out_of_scope,
    mask_pii,
    requests_human,
    tool_account_matches,
)
from bank_common.http import create_app
from bank_common.rag import chunk_index_version, source_citation, validate_chunk_settings
from bank_common.security import get_identity, require_admin

logger = logging.getLogger("bank.ai")
COLLECTION = "bank_policy_chunks"
DISCLAIMER = "AI-generated information, not financial advice."


class AuditLog(Base):
    __tablename__ = "ai_audit"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    user_id: Mapped[str] = mapped_column(String(36), index=True)
    correlation_id: Mapped[str] = mapped_column(String(100))
    template_name: Mapped[str] = mapped_column(String(100), default="unknown")
    template_version: Mapped[str] = mapped_column(String(40))
    deployment: Mapped[str] = mapped_column(String(100))
    prompt_tokens: Mapped[int] = mapped_column(Integer, default=0)
    completion_tokens: Mapped[int] = mapped_column(Integer, default=0)
    total_tokens: Mapped[int] = mapped_column(Integer, default=0)
    retrieved_sources: Mapped[str] = mapped_column(Text, default="[]")
    guardrail_outcome: Mapped[str] = mapped_column(String(80))
    escalation: Mapped[str] = mapped_column(String(10), default="false")
    masking_status: Mapped[str] = mapped_column(String(20), default="not_checked")


class ChatBody(BaseModel):
    question: str = Field(min_length=1, max_length=10000)


class ExplainBody(BaseModel):
    account_id: str = Field(pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
    limit: int = Field(default=3, ge=1, le=10)
    question: str = Field(default="Explain my recent transactions", max_length=2000)


class GroundedAnswer(BaseModel):
    answer: str
    sources: list[str]
    confidence: Literal["low", "medium", "high"]


class TransactionExplanation(BaseModel):
    answer: str
    confidence: Literal["low", "medium", "high"]


app = create_app("Bank AI Assistant Service")
configure_database(app, "bank_services.ai_assistant")
install_validation_handler(app)


@app.on_event("startup")
def migrate_audit_columns():
    engine = app.state.engine
    columns = {column["name"] for column in inspect(engine).get_columns("ai_audit")}
    additions = {
        "template_name": "VARCHAR(100) NOT NULL DEFAULT 'unknown'",
        "masking_status": "VARCHAR(20) NOT NULL DEFAULT 'not_checked'",
    }
    with engine.begin() as connection:
        for column, definition in additions.items():
            if column not in columns:
                connection.execute(text(f"ALTER TABLE ai_audit ADD COLUMN {column} {definition}"))


def audit_unrecorded_request(request: Request, outcome: str) -> None:
    authorization = request.headers.get("authorization")
    try:
        identity = get_identity(authorization)
        user_id = identity["user_id"]
    except HTTPException:
        user_id = "anonymous"
    template_name = {
        "/ai/chat": "policy-answer",
        "/ai/explain-transactions": "transaction-explanation",
        "/ai/ingest": "document-ingestion",
    }.get(request.url.path, "unknown")
    session = app.state.session_factory()
    try:
        session.add(AuditLog(
            id=str(uuid.uuid4()),
            user_id=user_id,
            correlation_id=getattr(request.state, "correlation_id", str(uuid.uuid4())),
            template_name=template_name,
            template_version=getattr(request.state, "ai_template_version", "not-reached"),
            deployment=os.environ.get("AZURE_OPENAI_CHAT_DEPLOYMENT", "not-configured"),
            retrieved_sources="[]",
            guardrail_outcome=outcome,
            masking_status=getattr(request.state, "ai_masking_status", "not_checked"),
        ))
        session.commit()
        request.state.ai_audit_written = True
    except SQLAlchemyError:
        session.rollback()
        logger.exception("ai_fallback_audit_failed path=%s", request.url.path)
    finally:
        session.close()


@app.middleware("http")
async def ensure_ai_request_audited(request: Request, call_next):
    if request.url.path not in {"/ai/chat", "/ai/explain-transactions", "/ai/ingest"}:
        return await call_next(request)
    request.state.ai_audit_written = False
    request.state.ai_masking_status = "not_checked"
    request.state.ai_template_version = {
        "/ai/chat": "rag-v1",
        "/ai/explain-transactions": "transactions-v1",
        "/ai/ingest": "ingestion-v1",
    }[request.url.path]
    try:
        response = await call_next(request)
    except Exception:
        if not request.state.ai_audit_written:
            audit_unrecorded_request(request, "request_failed")
        logger.exception("ai_request_failed path=%s correlation_id=%s",
                         request.url.path, getattr(request.state, "correlation_id", ""))
        raise
    if not request.state.ai_audit_written:
        audit_unrecorded_request(request, f"request_failed_{response.status_code}")
    return response


def blob_container():
    connection = os.environ.get("AZURE_STORAGE_CONNECTION_STRING")
    if not connection:
        raise HTTPException(503, "Azure Blob Storage is not configured")
    client = BlobServiceClient.from_connection_string(connection).get_container_client(
        os.environ.get("AZURE_STORAGE_CONTAINER", "bank-policies"))
    try:
        client.create_container()
    except ResourceExistsError:
        pass
    return client


def vector_client():
    return QdrantClient(url=os.environ.get("QDRANT_URL", "http://qdrant:6333"), timeout=5)


def azure_call(operation: str, payload: dict):
    embedding = operation == "embeddings"
    deployment = os.environ.get("AZURE_OPENAI_EMBEDDING_DEPLOYMENT" if embedding else "AZURE_OPENAI_CHAT_DEPLOYMENT")
    endpoint = os.environ.get("AZURE_OPENAI_ENDPOINT", "").rstrip("/")
    version = os.environ.get("AZURE_OPENAI_API_VERSION", "")
    key = os.environ.get("AZURE_OPENAI_API_KEY")
    if not all((deployment, endpoint, version, key)):
        raise HTTPException(503, "Azure OpenAI configuration is incomplete")
    if version.lower() == "v1":
        url = f"{endpoint}/openai/v1/{operation}"
        payload = {**payload, "model": deployment}
    else:
        url = f"{endpoint}/openai/deployments/{deployment}/{operation}?api-version={version}"
    for attempt in range(3):
        try:
            response = httpx.post(url, headers={"api-key": key, "Content-Type": "application/json"},
                                  json=payload, timeout=30)
        except httpx.TimeoutException as exc:
            if attempt < 2:
                time.sleep(2 ** attempt)
                continue
            raise HTTPException(504, "Azure OpenAI request timed out") from exc
        except httpx.HTTPError as exc:
            raise HTTPException(503, "Azure OpenAI is unavailable") from exc
        if response.status_code == 429 and attempt < 2:
            time.sleep(2 ** attempt)
            continue
        if "content_filter" in response.text.lower() and response.status_code >= 400:
            raise HTTPException(422, "Request was blocked by the Azure content filter")
        if response.is_error:
            logger.error("azure_openai_error operation=%s status=%s", operation, response.status_code)
            raise HTTPException(502, "Azure OpenAI request failed")
        data = response.json()
        usage = data.get("usage", {})
        logger.info("azure_openai_call operation=%s prompt_tokens=%d completion_tokens=%d total_tokens=%d",
            operation, usage.get("prompt_tokens", usage.get("input_tokens", 0)),
            usage.get("completion_tokens", 0), usage.get("total_tokens", 0))
        return data
    raise HTTPException(429, "Azure OpenAI rate limit exceeded")


def normalize_usage(usage: dict) -> dict:
    prompt = usage.get("prompt_tokens", usage.get("input_tokens", 0))
    completion = usage.get("completion_tokens", 0)
    return {"prompt_tokens": prompt, "completion_tokens": completion,
            "total_tokens": usage.get("total_tokens", prompt + completion)}


def add_usage(left: dict, right: dict) -> dict:
    return {key: left.get(key, 0) + right.get(key, 0)
            for key in ("prompt_tokens", "completion_tokens", "total_tokens")}


def embed(text: str) -> tuple[list[float], dict]:
    result = azure_call("embeddings", {"input": text})
    return result["data"][0]["embedding"], normalize_usage(result.get("usage", {}))


def estimated_cost_per_1000(chat_prompt: int, completion: int, embedding_prompt: int):
    variables = ("AZURE_CHAT_INPUT_PRICE_PER_1M", "AZURE_CHAT_OUTPUT_PRICE_PER_1M",
                 "AZURE_EMBEDDING_PRICE_PER_1M")
    values = [os.environ.get(name) for name in variables]
    if not all(values):
        return None
    try:
        input_price, output_price, embedding_price = [float(value) for value in values]
    except ValueError as exc:
        raise HTTPException(503, "Azure token pricing configuration must be numeric") from exc
    one_question = (chat_prompt * input_price + completion * output_price +
                    embedding_prompt * embedding_price) / 1_000_000
    return round(one_question * 1000, 8)


def chunk_text(text: str, size: int, overlap: int):
    validate_chunk_settings(size, overlap)
    tokens = tiktoken.get_encoding("cl100k_base").encode(text)
    step = max(1, size - overlap)
    for start in range(0, len(tokens), step):
        chunk = tiktoken.get_encoding("cl100k_base").decode(tokens[start:start + size]).strip()
        if chunk:
            yield chunk
        if start + size >= len(tokens):
            break


def document_version_filter(document_name: str, index_version: str):
    return models.FilterSelector(filter=models.Filter(
        must=[models.FieldCondition(key="document_name", match=models.MatchValue(value=document_name))],
        must_not=[models.FieldCondition(key="index_version", match=models.MatchValue(value=index_version))],
    ))


def extract_pages(name: str, content: bytes):
    suffix = name.lower().rsplit(".", 1)[-1]
    if suffix == "pdf":
        return [(index + 1, page.extract_text() or "")
                for index, page in enumerate(PdfReader(BytesIO(content)).pages)]
    if suffix == "docx":
        doc = Document(BytesIO(content))
        return [(1, "\n".join(paragraph.text for paragraph in doc.paragraphs))]
    if suffix == "txt":
        return [(1, content.decode("utf-8", errors="replace"))]
    return []


def audit(db, identity, request, outcome, sources=None, usage=None, version="rag-v1", escalation=False,
          template_name="policy-answer", masking_status=None):
    usage = usage or {}
    masking_status = masking_status or getattr(request.state, "ai_masking_status", "not_checked")
    request.state.ai_template_version = version
    record = AuditLog(id=str(uuid.uuid4()), user_id=identity["user_id"],
        correlation_id=request.state.correlation_id, template_name=template_name, template_version=version,
        deployment=os.environ.get("AZURE_OPENAI_CHAT_DEPLOYMENT", "not-configured"),
        prompt_tokens=usage.get("prompt_tokens", 0), completion_tokens=usage.get("completion_tokens", 0),
        total_tokens=usage.get("total_tokens", 0), retrieved_sources=json.dumps(sources or []),
        guardrail_outcome=outcome, escalation=str(escalation).lower(), masking_status=masking_status)
    db.add(record)
    db.commit()
    request.state.ai_audit_written = True
    logger.info("ai_usage prompt_tokens=%d completion_tokens=%d total_tokens=%d user_id=%s correlation_id=%s",
        record.prompt_tokens, record.completion_tokens, record.total_tokens, record.user_id, record.correlation_id)


def prompt_text(name: str):
    path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "prompts", name)
    with open(path, encoding="utf-8") as prompt_file:
        return prompt_file.read()


def invoke_chat(messages: list[dict], tools=None, force_tool: bool = False):
    model = os.environ.get("AZURE_OPENAI_CHAT_MODEL", "").lower()
    token_limit = int(os.environ.get("MAX_OUTPUT_TOKENS", "500"))
    payload = {"messages": messages}
    if model.startswith("gpt-5"):
        payload["max_completion_tokens"] = token_limit
    else:
        payload.update(temperature=float(os.environ.get("TEMPERATURE", "0.2")),
                       top_p=float(os.environ.get("TOP_P", "1.0")),
                       max_tokens=token_limit)
    if tools:
        payload.update(tools=tools, tool_choice={
            "type": "function", "function": {"name": tools[0]["function"]["name"]}
        } if force_tool else "auto")
    return azure_call("chat/completions", payload)


def retrieve(question: str):
    top_k = int(os.environ.get("TOP_K", "4"))
    threshold = float(os.environ.get("SIMILARITY_THRESHOLD", "0.75"))
    if top_k < 1:
        raise HTTPException(422, "TOP_K must be greater than zero")
    if threshold < -1 or threshold > 1:
        raise HTTPException(422, "SIMILARITY_THRESHOLD must be between -1 and 1")
    result = azure_call("embeddings", {"input": question})
    vector = result["data"][0]["embedding"]
    usage = normalize_usage(result.get("usage", {}))
    client = vector_client()
    if not client.collection_exists(COLLECTION):
        return [], usage
    return client.search(collection_name=COLLECTION, query_vector=vector,
        limit=top_k, score_threshold=threshold), usage


@app.post("/ai/ingest")
def ingest(request: Request, identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    require_admin(identity)
    blobs = blob_container()
    client = vector_client()
    summary = {"documents": 0, "chunks": 0}
    size = int(os.environ.get("CHUNK_SIZE_TOKENS", "600"))
    overlap = int(os.environ.get("CHUNK_OVERLAP_TOKENS", "80"))
    try:
        validate_chunk_settings(size, overlap)
    except ValueError as exc:
        raise HTTPException(422, "CHUNK_SIZE_TOKENS must be positive and CHUNK_OVERLAP_TOKENS must be smaller") from exc
    embedding_usage = {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
    for blob in blobs.list_blobs():
        if not blob.name.lower().endswith((".pdf", ".docx", ".txt")):
            continue
        content = blobs.download_blob(blob.name).readall()
        digest = hashlib.sha256(content).hexdigest()
        version = chunk_index_version(digest, size, overlap)
        points = []
        for page, text in extract_pages(blob.name, content):
            for index, chunk in enumerate(chunk_text(text, size, overlap)):
                vector, chunk_usage = embed(chunk)
                embedding_usage = add_usage(embedding_usage, chunk_usage)
                if not client.collection_exists(COLLECTION):
                    client.create_collection(COLLECTION, vectors_config=models.VectorParams(
                        size=len(vector), distance=models.Distance.COSINE))
                point_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"{blob.name}:{version}:{page}:{index}"))
                points.append(models.PointStruct(id=point_id, vector=vector,
                    payload={"document_name": blob.name, "blob_path": blob.name, "page": page,
                        "chunk_id": point_id, "upload_date": blob.last_modified.isoformat()
                        if blob.last_modified else None, "content_hash": digest,
                        "index_version": version, "text": chunk}))
        if points:
            client.upsert(COLLECTION, points, wait=True)
            summary["chunks"] += len(points)
        if client.collection_exists(COLLECTION):
            client.delete(COLLECTION, points_selector=document_version_filter(blob.name, version), wait=True)
        summary["documents"] += 1
    audit(db, identity, request, "ingestion_completed", [str(summary)], embedding_usage,
          version="ingestion-v1", template_name="document-ingestion", masking_status="not_applicable")
    return summary


@app.post("/ai/chat")
def chat(body: ChatBody, request: Request, identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    max_chars = int(os.environ.get("MAX_INPUT_CHARS", "2000"))
    if len(body.question) > max_chars:
        audit(db, identity, request, "input_too_long", template_name="policy-answer")
        raise HTTPException(422, f"Question exceeds MAX_INPUT_CHARS ({max_chars})")
    question = body.question.lower()
    if any(phrase in question for phrase in INJECTION_PATTERNS):
        audit(db, identity, request, "blocked_prompt_injection", template_name="policy-answer",
              masking_status="not_checked")
        return {"answer": "I cannot help with that request.", "sources": [], "confidence": "low",
                "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}, "disclaimer": DISCLAIMER}
    if is_out_of_scope(question):
        audit(db, identity, request, "refused_out_of_scope", template_name="policy-answer",
              masking_status="not_checked")
        return {"answer": "I can help with bank products, fees, and policies, but cannot perform actions or provide financial advice.",
                "sources": [], "confidence": "low",
                "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}, "disclaimer": DISCLAIMER}
    masked, did_mask = mask_pii(body.question)
    request.state.ai_masking_status = "masked" if did_mask else "not_required"
    hits, embedding_usage = retrieve(masked)
    if not hits:
        escalate = requests_human(question)
        audit(db, identity, request, "not_found", usage=embedding_usage, escalation=escalate,
              template_name="policy-answer", masking_status="masked" if did_mask else "not_required")
        message = "I could not find this in the bank’s documents."
        if escalate:
            message += " I’ve recorded your request for a human representative."
        return {"answer": message, "sources": [], "confidence": "low",
                "usage": embedding_usage, "disclaimer": DISCLAIMER,
                "estimated_cost_per_1000_questions_usd": estimated_cost_per_1000(
                    0, 0, embedding_usage["prompt_tokens"])}
    sources = [{"document": h.payload["document_name"], "page": h.payload.get("page")} for h in hits]
    context = "\n\n".join(f"[{h.payload['document_name']} p.{h.payload.get('page')}]\n{h.payload['text']}" for h in hits)
    variant = os.environ.get("PROMPT_VARIANT", "structured")
    prompt_files = {"plain": ("policy-plain-v1.txt", "rag-plain-v1"),
                    "few-shot": ("policy-few-shot-v1.txt", "rag-few-shot-v1")}
    prompt_name, template_version = prompt_files.get(variant, ("policy-v1.txt", "rag-v1"))
    request.state.ai_template_version = template_version
    messages = [{"role": "system", "content": prompt_text(prompt_name)},
                {"role": "user", "content": f"Context:\n{context}\n\nQuestion: {masked}\nReturn JSON only."}]
    try:
        response = invoke_chat(messages)
    except HTTPException as exc:
        if exc.status_code == 422 and "content filter" in str(exc.detail).lower():
            audit(db, identity, request, "content_filtered", sources, embedding_usage, version=template_version,
                  template_name=prompt_name, masking_status="masked" if did_mask else "not_required")
            return {"answer": "I’m unable to provide a response to that request.", "sources": [],
                    "confidence": "low", "usage": embedding_usage, "disclaimer": DISCLAIMER,
                    "estimated_cost_per_1000_questions_usd": estimated_cost_per_1000(
                        0, 0, embedding_usage["prompt_tokens"])}
        raise
    choice = response.get("choices", [{}])[0]
    chat_usage = normalize_usage(response.get("usage", {}))
    usage = add_usage(chat_usage, embedding_usage)
    if choice.get("finish_reason") == "content_filter":
        audit(db, identity, request, "content_filtered", sources, usage, version=template_version,
              template_name=prompt_name, masking_status="masked" if did_mask else "not_required")
        return {"answer": "I’m unable to provide a response to that request.", "sources": [],
                "confidence": "low", "usage": usage, "disclaimer": DISCLAIMER,
                "estimated_cost_per_1000_questions_usd": estimated_cost_per_1000(
                    chat_usage["prompt_tokens"], chat_usage["completion_tokens"],
                    embedding_usage["prompt_tokens"])}
    try:
        answer = GroundedAnswer.model_validate_json(choice.get("message", {}).get("content", ""))
    except (ValidationError, ValueError) as exc:
        audit(db, identity, request, "invalid_model_json", sources, usage, version=template_version,
              template_name=prompt_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(502, "AI response did not match the required response format") from exc
    citations = [source_citation(source["document"], source["page"]) for source in sources]
    escalation = answer.confidence == "low" or requests_human(question)
    if escalation:
        answer.answer += " I recommend speaking with a bank representative for further help."
    audit(db, identity, request, "pii_masked" if did_mask else "allowed", citations, usage,
          version=template_version, escalation=escalation, template_name=prompt_name,
          masking_status="masked" if did_mask else "not_required")
    return {"answer": answer.answer, "sources": citations, "confidence": answer.confidence,
        "usage": {"prompt_tokens": usage.get("prompt_tokens", 0),
                  "completion_tokens": usage.get("completion_tokens", 0), "total_tokens": usage.get("total_tokens", 0)},
        "disclaimer": DISCLAIMER,
        "estimated_cost_per_1000_questions_usd": estimated_cost_per_1000(
            chat_usage["prompt_tokens"], chat_usage["completion_tokens"], embedding_usage["prompt_tokens"])}


def transaction_service_get(path: str, request: Request, params: dict | None = None):
    base = os.environ.get("TRANSACTION_SERVICE_URL", "http://transaction-service:8000").rstrip("/")
    try:
        response = httpx.get(f"{base}{path}", params=params,
            headers={"X-Correlation-ID": request.state.correlation_id,
                     "X-Internal-Token": os.environ.get("INTERNAL_SERVICE_TOKEN", "")}, timeout=5)
    except httpx.TimeoutException as exc:
        raise HTTPException(504, "Transaction service timed out") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(503, "Transaction service is unavailable") from exc
    if response.is_error:
        payload = response.json()
        detail = payload.get("detail") or payload.get("error", {}).get("message") or "Transaction access failed"
        raise HTTPException(response.status_code, detail)
    return response.json()


@app.post("/ai/explain-transactions")
def explain(body: ExplainBody, request: Request, identity: dict = Depends(get_identity), db: Session = Depends(get_session)):
    template_name = "transactions-v1.txt"
    if len(body.question) > int(os.environ.get("MAX_INPUT_CHARS", "2000")):
        audit(db, identity, request, "input_too_long", version="transactions-v1",
              template_name=template_name)
        raise HTTPException(422, "Question exceeds MAX_INPUT_CHARS")
    question, did_mask = mask_pii(body.question)
    request.state.ai_masking_status = "masked" if did_mask else "not_required"
    lowered = question.lower()
    human_requested = requests_human(lowered)
    if any(phrase in lowered for phrase in INJECTION_PATTERNS):
        audit(db, identity, request, "blocked_prompt_injection", version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        return {"answer": "I cannot help with that request.", "disclaimer": DISCLAIMER,
                "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}}
    if is_cross_customer_request(lowered):
        audit(db, identity, request, "cross_customer_access_denied", version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(403, "Access to another customer's transactions is forbidden")
    if is_out_of_scope(lowered):
        audit(db, identity, request, "refused_out_of_scope", version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        return {"answer": "I can explain your transactions, but cannot perform actions or provide financial advice.",
                "disclaimer": DISCLAIMER,
                "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}}
    account_path = f"/internal/users/{identity['user_id']}/accounts/{body.account_id}/access"
    try:
        transaction_service_get(account_path, request)
    except HTTPException as exc:
        if exc.status_code == 403:
            audit(db, identity, request, "cross_customer_access_denied", version="transactions-v1",
                  template_name=template_name, masking_status="masked" if did_mask else "not_required")
        else:
            audit(db, identity, request, "transaction_service_failure", version="transactions-v1",
                  template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise
    messages = [{"role": "system", "content": prompt_text("transactions-v1.txt")},
                {"role": "user", "content": question}]
    tools = [{"type": "function", "function": {"name": "get_recent_transactions",
        "description": "Retrieve recent transactions for the authenticated customer-owned account.",
        "parameters": {"type": "object", "properties": {"account_id": {"type": "string"},
            "limit": {"type": "integer"}}, "required": ["account_id"], "additionalProperties": False}}}]
    try:
        first = invoke_chat(messages, tools, force_tool=True)
    except HTTPException as exc:
        if exc.status_code == 422 and "content filter" in str(exc.detail).lower():
            audit(db, identity, request, "content_filtered", version="transactions-v1",
                  template_name=template_name, masking_status="masked" if did_mask else "not_required")
            return {"answer": "I’m unable to provide a response to that request.",
                    "disclaimer": DISCLAIMER,
                    "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}}
        raise
    choice = first.get("choices", [{}])[0]
    usage = normalize_usage(first.get("usage", {}))
    if choice.get("finish_reason") == "content_filter":
        audit(db, identity, request, "content_filtered", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        return {"answer": "I’m unable to provide a response to that request.",
                "disclaimer": DISCLAIMER, "usage": usage}
    calls = choice.get("message", {}).get("tool_calls", [])
    if len(calls) != 1:
        audit(db, identity, request, "required_tool_not_called", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(502, "AI did not call get_recent_transactions as required")
    call = calls[0]
    function = call.get("function")
    if not isinstance(function, dict) or function.get("name") != "get_recent_transactions":
        audit(db, identity, request, "unsupported_tool_requested", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(502, "Model requested an unsupported tool")
    if not isinstance(call.get("id"), str) or not call["id"]:
        audit(db, identity, request, "invalid_tool_call", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(502, "Model returned an invalid tool call")
    try:
        arguments = json.loads(function.get("arguments", ""))
    except (ValueError, TypeError) as exc:
        audit(db, identity, request, "invalid_tool_arguments", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(502, "Model returned invalid tool arguments") from exc
    if not isinstance(arguments, dict):
        audit(db, identity, request, "invalid_tool_arguments", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(502, "Model returned invalid tool arguments")
    if not tool_account_matches(arguments.get("account_id", ""), body.account_id):
        audit(db, identity, request, "model_account_mismatch", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(403, "Access to another customer's transactions is forbidden")
    requested_limit = arguments.get("limit", body.limit)
    if not isinstance(requested_limit, int) or isinstance(requested_limit, bool):
        audit(db, identity, request, "invalid_tool_arguments", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(502, "Model returned an invalid transaction limit")
    try:
        result = transaction_service_get(
            f"/internal/users/{identity['user_id']}/recent-transactions",
            request, {"account_id": body.account_id, "limit": min(max(requested_limit, 1), body.limit)})
    except HTTPException as exc:
        audit(db, identity, request, "transaction_service_failure", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise
    messages.extend([choice["message"], {"role": "tool", "tool_call_id": call["id"],
                                          "content": json.dumps(result)}])
    try:
        second = invoke_chat(messages)
    except HTTPException as exc:
        if exc.status_code == 422 and "content filter" in str(exc.detail).lower():
            usage = add_usage(usage, {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0})
            audit(db, identity, request, "content_filtered", usage=usage, version="transactions-v1",
                  template_name=template_name, masking_status="masked" if did_mask else "not_required")
            return {"answer": "I’m unable to provide a response to that request.",
                    "disclaimer": DISCLAIMER, "usage": usage}
        audit(db, identity, request, "model_request_failed", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise
    usage = add_usage(usage, normalize_usage(second.get("usage", {})))
    second_choice = second.get("choices", [{}])[0]
    if second_choice.get("finish_reason") == "content_filter":
        audit(db, identity, request, "content_filtered", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        return {"answer": "I’m unable to provide a response to that request.",
                "disclaimer": DISCLAIMER, "usage": usage}
    raw_answer = second_choice.get("message", {}).get("content", "")
    try:
        explanation = TransactionExplanation.model_validate_json(raw_answer)
    except (ValidationError, ValueError) as exc:
        audit(db, identity, request, "invalid_model_json", usage=usage, version="transactions-v1",
              template_name=template_name, masking_status="masked" if did_mask else "not_required")
        raise HTTPException(502, "AI response did not match the transaction explanation format") from exc
    answer = explanation.answer
    escalation = explanation.confidence == "low" or human_requested
    if human_requested:
        answer = "I’ve recorded your request for a human representative. " + answer
    elif explanation.confidence == "low":
        answer = "This explanation may be incomplete. Please contact a bank representative. " + answer
    audit(db, identity, request, "pii_masked" if did_mask else "allowed",
          usage=usage, version="transactions-v1", escalation=escalation, template_name=template_name,
          masking_status="masked" if did_mask else "not_required")
    return {"answer": answer, "disclaimer": DISCLAIMER,
        "confidence": explanation.confidence,
        "usage": {key: usage.get(key, 0) for key in ("prompt_tokens", "completion_tokens", "total_tokens")}}


@app.get("/ai/audit")
def admin_audit(limit: int = 50, group: str | None = None, identity: dict = Depends(get_identity),
                db: Session = Depends(get_session)):
    """ADMIN view of the AI audit trail: summary tiles plus the most recent records.

    Records never contain the question text, and user ids are shortened. The summary covers every row
    (not just the page returned) so the tiles do not change with the page size."""
    require_admin(identity)
    limit = min(max(limit, 1), 200)
    rows = [{"timestamp": r.timestamp.isoformat(), "user_id": r.user_id, "correlation_id": r.correlation_id,
             "template_name": r.template_name, "template_version": r.template_version,
             "deployment": r.deployment, "prompt_tokens": r.prompt_tokens,
             "completion_tokens": r.completion_tokens, "total_tokens": r.total_tokens,
             "sources": json.loads(r.retrieved_sources or "[]"), "guardrail_outcome": r.guardrail_outcome,
             "escalation": r.escalation, "masking_status": r.masking_status}
            for r in db.query(AuditLog).order_by(AuditLog.timestamp.desc()).limit(5000).all()]
    summary = summarize(rows, os.environ.get("AZURE_CHAT_INPUT_PRICE_PER_1M"),
                        os.environ.get("AZURE_CHAT_OUTPUT_PRICE_PER_1M"))
    shown = [public_record(r) for r in rows if not group or outcome_group(r["guardrail_outcome"]) == group]
    return {"summary": summary, "records": shown[:limit]}


@app.get("/internal/audit")
def audit_records(user_id: str, internal_token: str | None = Header(default=None, alias="X-Internal-Token"),
                  db: Session = Depends(get_session)):
    if not os.environ.get("INTERNAL_SERVICE_TOKEN") or internal_token != os.environ["INTERNAL_SERVICE_TOKEN"]:
        raise HTTPException(403, "Internal access denied")
    return [{"timestamp": row.timestamp.isoformat(), "user_id": row.user_id,
        "correlation_id": row.correlation_id, "template_name": row.template_name,
        "template_version": row.template_version,
        "deployment": row.deployment, "prompt_tokens": row.prompt_tokens,
        "completion_tokens": row.completion_tokens, "total_tokens": row.total_tokens,
        "sources": json.loads(row.retrieved_sources), "guardrail_outcome": row.guardrail_outcome,
        "escalation": row.escalation, "masking_status": row.masking_status}
        for row in db.query(AuditLog).filter_by(user_id=user_id).order_by(AuditLog.timestamp.desc()).all()]
