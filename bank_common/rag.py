import hashlib


def validate_chunk_settings(size: int, overlap: int) -> None:
    if size < 1:
        raise ValueError("chunk size must be greater than zero")
    if overlap < 0 or overlap >= size:
        raise ValueError("chunk overlap must be non-negative and smaller than chunk size")


def chunk_index_version(content_hash: str, size: int, overlap: int) -> str:
    validate_chunk_settings(size, overlap)
    return hashlib.sha256(f"{content_hash}:{size}:{overlap}".encode()).hexdigest()


def source_citation(document_name: str, page: int | None) -> str:
    if page is None:
        return document_name
    return f"{document_name} (page {page})"
