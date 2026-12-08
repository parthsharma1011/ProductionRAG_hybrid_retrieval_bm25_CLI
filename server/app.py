"""HTTP API and web UI for the knowledge base.

Run with ./run.sh, or:  .venv/bin/python -m uvicorn server.app:app --host 127.0.0.1 --port 8000
"""
from __future__ import annotations

import os

os.environ.setdefault("OMP_NUM_THREADS", "1")  # same as main.py: FAISS and OpenMP on macOS
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import json
import sys
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List, Optional

from dotenv import load_dotenv

REPO = Path(__file__).resolve().parent.parent
load_dotenv(REPO / ".env")
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

if not os.environ.get("GEMINI_API_KEY"):
    raise SystemExit("GEMINI_API_KEY is not set. Add it to the .env file next to main.py.")

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from server.kb import Busy, KnowledgeBase, NotFound
from server.settings import SettingsError

WEB_DIST = REPO / "web" / "dist"

kb: Optional[KnowledgeBase] = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global kb
    kb = KnowledgeBase()
    threading.Thread(target=kb.check_models, daemon=True).start()
    yield


app = FastAPI(title="Knowledge base", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")


def _kb() -> KnowledgeBase:
    assert kb is not None
    return kb


def _error(status: int, message: str, **extra) -> HTTPException:
    return HTTPException(status_code=status, detail={"message": message, **extra})


class AskBody(BaseModel):
    question: str
    rerank: Optional[bool] = None


class EstimateBody(BaseModel):
    chunk_size: int
    chunk_overlap: int


@app.get("/api/status")
def status():
    return _kb().status()


@app.get("/api/conversation")
def conversation():
    return _kb().conversation()


@app.post("/api/conversation/reset")
def reset_conversation():
    return _kb().reset_conversation()


@app.post("/api/ask")
def ask(body: AskBody):
    if len(body.question) > 4000:
        raise _error(422, "Keep questions under 4,000 characters.")

    def lines():
        for event in _kb().ask(body.question, body.rerank):
            yield json.dumps(event) + "\n"

    return StreamingResponse(lines(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})


@app.get("/api/suggestions")
def suggestions():
    return _kb().suggestions()


@app.get("/api/documents")
def documents():
    return _kb().documents()


@app.post("/api/documents")
async def upload(files: List[UploadFile] = File(...)):
    items = []
    for f in files:
        items.append((f.filename or "", await f.read()))
    try:
        saved, rejected = _kb().save_uploads(items)
        if not saved:
            raise _error(422, "None of these files can be indexed.", rejected=rejected)
        job = _kb().start_job("add", paths=saved)
    except Busy as exc:
        raise _error(409, str(exc))
    return {"job": job, "rejected": rejected}


@app.get("/api/documents/{name}")
def document(name: str):
    try:
        return _kb().document(name)
    except NotFound:
        raise _error(404, "This document isn't in the knowledge base.")


@app.post("/api/documents/{name}/reindex")
def reindex_document(name: str):
    try:
        return {"job": _kb().start_job("reindex-doc", doc=name)}
    except NotFound:
        raise _error(404, "This document isn't in the knowledge base.")
    except Busy as exc:
        raise _error(409, str(exc))


@app.delete("/api/documents/{name}")
def remove_document(name: str):
    try:
        return {"job": _kb().start_job("remove", doc=name)}
    except NotFound:
        raise _error(404, "This document isn't in the knowledge base.")
    except Busy as exc:
        raise _error(409, str(exc))


@app.post("/api/reindex")
def reindex_all():
    try:
        return {"job": _kb().start_job("reindex")}
    except Busy as exc:
        raise _error(409, str(exc))


@app.get("/api/jobs/current")
def current_job():
    return {"job": _kb().status()["job"]}


@app.get("/api/settings")
def get_settings():
    return _kb().settings_view()


@app.put("/api/settings")
def put_settings(values: dict):
    try:
        return _kb().update_settings(values)
    except SettingsError as exc:
        raise _error(422, "Fix the highlighted settings.", fields=exc.errors)
    except Busy as exc:
        raise _error(409, str(exc))


@app.post("/api/settings/estimate")
def estimate(body: EstimateBody):
    if not (128 <= body.chunk_size <= 1536 and 0 <= body.chunk_overlap < body.chunk_size):
        raise _error(422, "Overlap must be smaller than the passage size.")
    return {"passages": _kb().estimate(body.chunk_size, body.chunk_overlap)}


@app.post("/api/cache/clear")
def clear_cache():
    return _kb().clear_cache()


@app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "DELETE"])
def api_not_found(rest: str):
    return JSONResponse({"detail": {"message": "Not found."}}, status_code=404)


# ---------------------------------------------------------------- web UI

if (WEB_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=WEB_DIST / "assets"), name="assets")


@app.get("/{path:path}", include_in_schema=False)
def spa(path: str):
    index = WEB_DIST / "index.html"
    if not index.exists():
        return JSONResponse(
            {"detail": {"message": "The web UI is not built. Run ./run.sh, or: cd web && npm install && npm run build"}},
            status_code=503,
        )
    candidate = (WEB_DIST / path).resolve()
    if path and candidate.is_file() and WEB_DIST.resolve() in candidate.parents:
        return FileResponse(candidate)
    return FileResponse(index, headers={"Cache-Control": "no-cache"})
