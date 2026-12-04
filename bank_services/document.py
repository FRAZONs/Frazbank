import os
from io import BytesIO

from azure.storage.blob import BlobServiceClient
from azure.core.exceptions import ResourceExistsError
from fastapi import Depends, File, Header, HTTPException, UploadFile
from fastapi.responses import StreamingResponse

from bank_common.http import create_app
from bank_common.security import get_identity, require_admin

app = create_app("Bank Document Service")


def container_client():
    connection = os.environ.get("AZURE_STORAGE_CONNECTION_STRING")
    if not connection:
        raise HTTPException(503, "Azure Blob Storage is not configured")
    name = os.environ.get("AZURE_STORAGE_CONTAINER", "bank-policies")
    service = BlobServiceClient.from_connection_string(connection)
    client = service.get_container_client(name)
    try:
        client.create_container()
    except ResourceExistsError:
        pass
    return client


@app.post("/documents", status_code=201)
async def upload_document(file: UploadFile = File(...), identity: dict = Depends(get_identity)):
    require_admin(identity)
    if not file.filename or not file.filename.lower().endswith((".pdf", ".docx", ".txt")):
        raise HTTPException(422, "Only PDF, DOCX, and TXT documents are supported")
    data = await file.read()
    if not data or len(data) > 20 * 1024 * 1024:
        raise HTTPException(413, "Document must be between 1 byte and 20 MB")
    client = container_client()
    client.upload_blob(name=file.filename, data=data, overwrite=True,
                       metadata={"content_type": file.content_type or "application/octet-stream"})
    return {"name": file.filename, "size": len(data), "container": client.container_name}


@app.get("/documents")
def list_documents(identity: dict = Depends(get_identity)):
    require_admin(identity)
    return [{"name": blob.name, "last_modified": blob.last_modified.isoformat() if blob.last_modified else None}
            for blob in container_client().list_blobs()]


@app.delete("/documents/{name}")
def delete_document(name: str, identity: dict = Depends(get_identity)):
    require_admin(identity)
    container_client().delete_blob(name)
    return {"deleted": name}


@app.get("/internal/documents/{name}")
def get_document(name: str, internal_token: str | None = Header(default=None, alias="X-Internal-Token")):
    if not os.environ.get("INTERNAL_SERVICE_TOKEN") or internal_token != os.environ["INTERNAL_SERVICE_TOKEN"]:
        raise HTTPException(403, "Internal access denied")
    data = container_client().download_blob(name).readall()
    return StreamingResponse(BytesIO(data), media_type="application/octet-stream")
