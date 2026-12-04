import pytest

from bank_common.rag import chunk_index_version, source_citation, validate_chunk_settings


def test_index_version_is_stable_and_tracks_document_or_chunk_settings():
    original = chunk_index_version("content-hash", 600, 80)

    assert original == chunk_index_version("content-hash", 600, 80)
    assert original != chunk_index_version("changed-content-hash", 600, 80)
    assert original != chunk_index_version("content-hash", 300, 80)


@pytest.mark.parametrize(("size", "overlap"), [(0, 0), (600, -1), (600, 600)])
def test_rejects_invalid_chunk_settings(size, overlap):
    with pytest.raises(ValueError):
        validate_chunk_settings(size, overlap)


def test_citation_includes_page_when_available():
    assert source_citation("fees.txt", 2) == "fees.txt (page 2)"
    assert source_citation("fees.txt", None) == "fees.txt"
