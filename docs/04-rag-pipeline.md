# Retrieval-augmented generation

## Ingestion

1. ADMIN uploads PDF, DOCX, or TXT files through document-service into the Azure Blob container `bank-policies`.
2. ADMIN calls `POST /ai/ingest`.
3. The AI service reads Blob content, extracts text by page where possible, splits it into token chunks with overlap, and creates Azure OpenAI embeddings.
4. Qdrant stores vectors with document name, Blob path, page, chunk ID, upload date, content hash, and text.
5. A deterministic UUID per document, content hash, chunk configuration, page, and chunk makes repeated ingestion idempotent. Changed content or chunk settings are upserted first; only after successful upsert are obsolete points for that document removed. A failed embedding call therefore leaves the previous index available for queries.

## Query

The user query is limited by `MAX_INPUT_CHARS`, masked for common PII, and checked for injection and unsupported requests. The question embedding is searched using configurable `TOP_K` and `SIMILARITY_THRESHOLD` (Qdrant cosine scores from -1 to 1). Invalid chunk, top-k, or threshold configuration is rejected with a clear 422 response. The model is not called when no result meets the threshold; the service returns exactly `I could not find this in the bank’s documents.` For grounded answers, source names/pages are returned from retrieved metadata and not taken from model-generated citations. When page metadata is unavailable, the citation contains the document name only.

## Initial tuning values

Chunk size 600 tokens, overlap 80, top-k 4, similarity threshold 0.75. These are starting values only. Record retrieval hit rate, answer accuracy, unsupported statements, token cost, and latency for E3/E4/E5 before selecting final settings.

## Demo evidence checklist

- Five approved documents visible in Blob Storage.
- Ingestion logs and Qdrant point count.
- Re-ingestion leaves the point count unchanged for unchanged content.
- Ten evaluation questions with source citations.
- At least two questions that return the safe not-found response.
