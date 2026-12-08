"""The knowledge base service behind the HTTP API.

It reuses the CLI's building blocks (chunker, Gemini embeddings, FAISS, BM25,
RRF, reranker, cache, memory, prompt builder) and adds what a UI needs:
traced retrieval, citations, incremental indexing with progress, and settings.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple

import numpy as np
from google import genai
from pypdf import PdfReader

from config import BASE_DIR, cfg
from core.bm25_store import BM25Store
from core.cache import QueryCache
from core.document_processor import (
    Chunk,
    _split_text,
    chunk_pdf_pages,
    chunk_text,
    read_pdf_pages,
    read_text_file,
)
from core.embeddings import get_embedding_model
from core.hybrid_search import reciprocal_rank_fusion
from core.memory import ConversationMemory
from core.reranker import Reranker
from core.vector_store import FAISSVectorStore
from rag.pipeline import _build_user_prompt

from server import evidence as E
from server import settings as S

FILES_DIR = BASE_DIR / "files"
INDEX_DIR = cfg.index_dir
MANIFEST_NAME = "manifest.json"
MODEL_STATUS_FILE = S.STATE_DIR / "model_status.json"
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
EMBED_BATCH = 32
MAX_EXCHANGES = 50
MODEL_CHECK_MAX_AGE = 24 * 3600
INDEX_STAGES = ["Reading text", "Splitting into passages", "Creating embeddings", "Updating both indexes", "Saving to disk"]

# Added after the editable instructions so the UI can always link citations to passages.
CITATION_RULE = (
    "Each passage in the context starts with a number in square brackets, such as [1]. "
    "When a sentence uses information from a passage, end that sentence with the passage's number, "
    "for example [1] or [2][3]. Cite only with these numbers, never by file name or page."
)


class Busy(RuntimeError):
    pass


class NotFound(KeyError):
    pass


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def safe_name(raw: str) -> str:
    """A file name that is safe to write into files/, or '' if there is none."""
    name = Path(raw.replace("\\", "/")).name
    name = re.sub(r"[^A-Za-z0-9._()\- ]+", "_", name).strip(" .")
    if not name or name.startswith("."):
        return ""
    stem, dot, ext = name.rpartition(".")
    if not dot or not stem:
        return ""
    return f"{stem[:100]}.{ext.lower()}"


def friendly_error(exc: Exception, model: Optional[str] = None) -> str:
    code = getattr(exc, "code", None)
    msg = str(getattr(exc, "message", None) or exc)
    if code == 402:
        return "Your Gemini prepayment credits are used up. Add credits in Google AI Studio, then try again."
    if code == 429:
        return "The Gemini API rate limit was reached. Wait a minute, then try again."
    if code == 404:
        return f"{model or 'The model'} is not available to this API key. Choose another model in Settings."
    if code in (401, 403) or "API key" in msg:
        return "The Gemini API rejected the key. Check GEMINI_API_KEY in the .env file."
    if isinstance(code, int) and 500 <= code < 600:
        return "The Gemini API had a temporary problem. Try again in a moment."
    if isinstance(exc, (ConnectionError, TimeoutError)) or "connect" in msg.lower():
        return "Couldn't reach the Gemini API. Check the internet connection, then try again."
    return f"Something went wrong: {msg[:200]}"


class KnowledgeBase:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.settings: Dict[str, Any] = S.load()
        self.vs = FAISSVectorStore()
        self.bm = BM25Store()
        self.manifest: Dict[str, Any] = self._empty_manifest()
        self.cache = QueryCache(ttl=max(1, self.settings["cache_ttl"]))
        self.memory = ConversationMemory(window=self.settings["memory_window"])
        self.exchanges: List[Dict[str, Any]] = []
        self.job: Optional[Dict[str, Any]] = None
        self._client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])
        self._reranker = Reranker()
        self._pages_cache: Dict[str, Tuple[float, List[Tuple[Optional[int], str]]]] = {}
        self.model_status: Dict[str, Dict[str, Any]] = self._load_model_status()
        self._load_index()

    # ------------------------------------------------------------ index files

    def _empty_manifest(self) -> Dict[str, Any]:
        s = self.settings
        return {
            "version": 1, "indexed_at": None, "embedding_model": s["embedding_model"], "dim": None,
            "chunk_size": s["chunk_size"], "chunk_overlap": s["chunk_overlap"], "documents": {},
        }

    def _load_index(self) -> None:
        if (INDEX_DIR / "faiss.index").exists():
            self.vs.load(INDEX_DIR)
            self.bm.load(INDEX_DIR)
            manifest_path = INDEX_DIR / MANIFEST_NAME
            if manifest_path.exists():
                self.manifest = json.loads(manifest_path.read_text())
            else:
                # Index built by the CLI: describe it once, from its own metadata.
                self.manifest = self._bootstrap_manifest()
                self._write_manifest(INDEX_DIR, self.manifest)
        self._apply_index_model()

    def _apply_index_model(self) -> None:
        # Questions must be embedded with the model the index was built with.
        cfg.embedding_model = f"models/{self.manifest['embedding_model']}"

    def _bootstrap_manifest(self) -> Dict[str, Any]:
        at = datetime.fromtimestamp((INDEX_DIR / "faiss.index").stat().st_mtime, timezone.utc).isoformat(timespec="seconds")
        docs: Dict[str, Dict[str, Any]] = {}
        for m in self.vs.metadata:
            d = docs.setdefault(m["source"], {"name": m["source"], "path": m.get("source_path"), "passages": 0})
            d["passages"] += 1
        for name, d in docs.items():
            path = Path(d["path"]) if d.get("path") else FILES_DIR / name
            d.update(self._doc_facts(path))
            d["indexed_at"] = at
        return {
            "version": 1, "indexed_at": at, "embedding_model": S.bare_model_id(cfg.embedding_model),
            "dim": int(self.vs.index.d), "chunk_size": cfg.chunk_size, "chunk_overlap": cfg.chunk_overlap,
            "documents": docs,
        }

    @staticmethod
    def _write_manifest(directory: Path, manifest: Dict[str, Any]) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        (directory / MANIFEST_NAME).write_text(json.dumps(manifest, indent=2))

    @staticmethod
    def _rel(path: Path) -> str:
        try:
            return str(path.resolve().relative_to(BASE_DIR.resolve()))
        except ValueError:
            return str(path.resolve())

    @staticmethod
    def _abs(path: str) -> Path:
        p = Path(path)
        return p if p.is_absolute() else BASE_DIR / p

    def _read_pages(self, path: Path, fresh: bool = False) -> List[Tuple[Optional[int], str]]:
        key = str(path.resolve())
        mtime = path.stat().st_mtime
        hit = self._pages_cache.get(key)
        if hit and hit[0] == mtime and not fresh:
            return hit[1]
        if path.suffix.lower() == ".pdf":
            pages: List[Tuple[Optional[int], str]] = list(read_pdf_pages(path))
        else:
            pages = [(None, read_text_file(path))]
        self._pages_cache[key] = (mtime, pages)
        return pages

    def _doc_facts(self, path: Path, pages: Optional[List[Tuple[Optional[int], str]]] = None) -> Dict[str, Any]:
        kind = "pdf" if path.suffix.lower() == ".pdf" else "txt"
        facts: Dict[str, Any] = {
            "kind": kind, "path": self._rel(path), "size_bytes": None, "pages": None,
            "page_words": [], "words": 0, "header": None, "missing": not path.exists(),
        }
        if facts["missing"]:
            return facts
        pages = pages if pages is not None else self._read_pages(path)
        texts = [t for _, t in pages]
        facts.update(
            size_bytes=path.stat().st_size,
            pages=len(pages) if kind == "pdf" else None,
            page_words=[len(t.split()) for t in texts],
            words=sum(len(t.split()) for t in texts),
            header=E.detect_header(texts) if kind == "pdf" else None,
        )
        return facts

    # ------------------------------------------------------------ status

    def status(self) -> Dict[str, Any]:
        with self.lock:
            m = self.manifest
            docs = m["documents"]
            return {
                "kb_name": self.settings["kb_name"],
                "documents": len(docs),
                "first_document": next(iter(docs), None),
                "passages": int(self.vs.total_chunks),
                "pages": sum(d.get("pages") or 0 for d in docs.values()),
                "embedding_model": m["embedding_model"],
                "indexed_at": m["indexed_at"],
                "job": dict(self.job) if self.job else None,
                "memory": self._memory_view(),
                "top_k_final": self.settings["top_k_final"],
                "rerank": self.settings["rerank"],
                "llm_model": self.settings["llm_model"],
            }

    def _memory_view(self) -> Dict[str, int]:
        return {"used": self.memory.num_turns // 2, "window": self.memory.window}

    # ------------------------------------------------------------ documents

    def documents(self) -> Dict[str, Any]:
        with self.lock:
            m = self.manifest
            docs = [dict(d, name=name) for name, d in m["documents"].items()]
            passages = int(self.vs.total_chunks)
        index_bytes = sum(f.stat().st_size for f in INDEX_DIR.iterdir() if f.is_file()) if INDEX_DIR.exists() else 0
        rows = [
            {k: d.get(k) for k in ("name", "kind", "pages", "passages", "words", "size_bytes", "indexed_at", "missing")}
            for d in docs
        ]
        return {
            "documents": rows,
            "totals": {
                "documents": len(rows),
                "pages": sum(d.get("pages") or 0 for d in docs),
                "passages": passages,
                "words": sum(d.get("words") or 0 for d in docs),
                "index_bytes": index_bytes,
            },
            "indexed_at": m["indexed_at"],
            "embedding_model": m["embedding_model"],
            "dim": m["dim"],
            "chunk_size": m["chunk_size"],
            "chunk_overlap": m["chunk_overlap"],
            "max_upload_bytes": MAX_UPLOAD_BYTES,
        }

    def document(self, name: str) -> Dict[str, Any]:
        with self.lock:
            doc = self.manifest["documents"].get(name)
            if doc is None:
                raise NotFound(name)
            doc = dict(doc, name=name)
            rows = [(i, m) for i, m in enumerate(self.vs.metadata) if m["source"] == name]
            vecs = {i: self.vs.index.reconstruct(i)[:6].tolist() for i, _ in rows}
            dim = int(self.vs.index.d)
            m = self.manifest
            chunk_size, overlap, emb = m["chunk_size"], m["chunk_overlap"], m["embedding_model"]
        header = doc.get("header")
        rows.sort(key=lambda r: r[1].get("chunk_index", 0))
        passages = []
        for pos, (i, meta) in enumerate(rows):
            text = meta["text"]
            start = E.body_start(text, header)
            local = meta.get("local_chunk_in_page", pos if meta.get("page") is None else 0)
            passages.append({
                "id": meta["chunk_id"], "n": pos + 1, "page": meta.get("page"), "local": local,
                "header": text[:start].strip() or None, "body": text[start:], "text": text,
                "words": meta.get("word_count", len(text.split())), "chars": meta.get("char_count", len(text)),
                "overlap_prev": overlap if local > 0 else 0,
                "vec": [round(float(x), 4) for x in vecs[i]],
                "terms": E.frequent_terms(text),
            })
        groups: List[Dict[str, Any]] = []
        for p in passages:
            if not groups or groups[-1]["page"] != p["page"]:
                groups.append({"page": p["page"], "passages": []})
            groups[-1]["passages"].append(p)
        page_words = doc.get("page_words") or []
        for g in groups:
            if g["page"] is not None and 0 < g["page"] <= len(page_words):
                g["words"] = page_words[g["page"] - 1]
            else:
                g["words"] = sum(p["words"] for p in g["passages"])
        notes = E.boundary_notes([(g["page"], g["passages"]) for g in groups], header)
        for p in passages:
            n = notes.get(p["id"], {})
            p["notes_start"], p["notes_end"] = n.get("start", []), n.get("end", [])
        with_text = {g["page"] for g in groups}
        empty_pages = [n for n in range(1, (doc.get("pages") or 0) + 1) if n not in with_text] if doc.get("kind") == "pdf" else []
        return {
            **{k: doc.get(k) for k in ("name", "kind", "pages", "passages", "words", "size_bytes", "indexed_at", "header", "missing")},
            "chunk_size": chunk_size, "chunk_overlap": overlap, "embedding_model": emb, "dim": dim,
            "groups": groups, "empty_pages": empty_pages,
        }

    def suggestions(self) -> Dict[str, Any]:
        with self.lock:
            texts = [m["text"] for m in self.vs.metadata]
        found = E.suggestions(texts)
        return {"questions": found, "from_documents": bool(found)}

    # ------------------------------------------------------------ uploads and jobs

    def job_running(self) -> bool:
        with self.lock:
            return bool(self.job and self.job["state"] == "running")

    def save_uploads(self, files: List[Tuple[str, bytes]]) -> Tuple[List[Path], List[Dict[str, str]]]:
        if self.job_running():
            raise Busy("Indexing is already running. Add files when it finishes.")
        saved: List[Path] = []
        rejected: List[Dict[str, str]] = []
        for raw_name, data in files:
            name = safe_name(raw_name or "")
            ext = Path(name).suffix
            err = ""
            if not name:
                err = "This file name can't be used"
            elif ext not in (".pdf", ".txt"):
                err = "Only PDF and TXT files can be indexed"
            elif not data:
                err = "This file is empty"
            elif len(data) > MAX_UPLOAD_BYTES:
                err = "Larger than 25 MB"
            elif ext == ".pdf":
                try:
                    if not data.startswith(b"%PDF"):
                        raise ValueError
                    PdfReader(io.BytesIO(data))
                except Exception:
                    err = "This PDF could not be opened"
            if err:
                rejected.append({"name": raw_name, "error": err})
                continue
            FILES_DIR.mkdir(parents=True, exist_ok=True)
            path = FILES_DIR / name
            tmp = path.with_name(f".{name}.upload")
            tmp.write_bytes(data)
            tmp.replace(path)
            saved.append(path)
        return saved, rejected

    def start_job(self, kind: str, paths: Optional[List[Path]] = None, doc: Optional[str] = None) -> Dict[str, Any]:
        with self.lock:
            if self.job and self.job["state"] == "running":
                raise Busy("Indexing is already running. Wait for it to finish.")
            if kind in ("reindex-doc", "remove") and doc not in self.manifest["documents"]:
                raise NotFound(doc or "")
            if kind == "add":
                files = [p.name for p in paths or []]
            elif kind == "reindex":
                files = list(self.manifest["documents"])
            else:
                files = [doc]
            job = {
                "id": uuid.uuid4().hex[:10], "kind": kind, "state": "running", "stage": 0,
                "stages": INDEX_STAGES, "detail": "", "files": files, "started_at": now_iso(),
                "finished_at": None, "error": None, "warnings": [], "result": None,
            }
            self.job = job
        threading.Thread(target=self._run_job, args=(job, kind, paths or [], doc), daemon=True).start()
        return dict(job)

    def _archive_file(self, path: Path) -> None:
        """Move a removed document out of files/ (kept in .kb/removed, not deleted)."""
        if not path.exists() or FILES_DIR.resolve() not in path.resolve().parents:
            return
        dest_dir = S.STATE_DIR / "removed"
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest = dest_dir / path.name
        if dest.exists():
            dest = dest_dir / f"{path.stem}.{datetime.now().strftime('%Y%m%d-%H%M%S')}{path.suffix}"
        shutil.move(str(path), str(dest))

    def _stage(self, job: Dict[str, Any], stage: int, detail: str = "") -> None:
        with self.lock:
            job["stage"] = stage
            job["detail"] = detail

    def _run_job(self, job: Dict[str, Any], kind: str, paths: List[Path], doc: Optional[str]) -> None:
        emb = None
        try:
            with self.lock:
                manifest = json.loads(json.dumps(self.manifest))
                settings = dict(self.settings)
            existing = manifest["documents"]
            if kind == "reindex" or not existing:
                emb, size, overlap = settings["embedding_model"], settings["chunk_size"], settings["chunk_overlap"]
            else:
                # Adding to an index keeps the settings it was built with, so all passages match.
                emb, size, overlap = manifest["embedding_model"], manifest["chunk_size"], manifest["chunk_overlap"]
            if kind == "reindex":
                targets = [(name, self._abs(d["path"])) for name, d in existing.items()]
                keep: List[str] = []
            elif kind == "remove":
                targets = []
                keep = [n for n in existing if n != doc]
            else:
                targets = [(p.name, p) for p in paths] if kind == "add" else [(doc, self._abs(existing[doc]["path"]))]
                replacing = {n for n, _ in targets}
                keep = [n for n in existing if n not in replacing]
            self._build(job, manifest, targets, keep, emb, size, overlap)
            if kind == "remove" and doc:
                self._archive_file(self._abs(existing[doc]["path"]))
        except Exception as exc:  # the old index stays in place
            with self.lock:
                job.update(state="error", error=friendly_error(exc, f"models/{emb}" if emb else None), finished_at=now_iso())

    def _build(self, job, manifest, targets, keep, emb, size, overlap) -> None:
        # 1. Read text
        self._stage(job, 0)
        read = []
        for name, path in targets:
            if not path.exists():
                job["warnings"].append(f"{name} is missing from the files folder, so it was left out.")
                continue
            read.append((name, path, self._read_pages(path, fresh=True)))

        # 2. Split into passages
        self._stage(job, 1)
        new_docs: Dict[str, Dict[str, Any]] = {}
        new_chunks: List[Chunk] = []
        for name, path, pages in read:
            if path.suffix.lower() == ".pdf":
                chunks = chunk_pdf_pages(path, pages, size, overlap)
            else:
                chunks = chunk_text(path, pages[0][1], size, overlap)
            facts = self._doc_facts(path, pages)
            facts["passages"] = len(chunks)
            if not chunks:
                job["warnings"].append(f"No text found in {name}. Scanned pages can't be read, so it has no passages.")
            new_docs[name] = facts
            new_chunks.extend(chunks)

        # 3. Create embeddings (only for the new or changed documents)
        total = len(new_chunks)
        self._stage(job, 2, f"0 of {total} passages")
        model = get_embedding_model()
        parts = []
        for start in range(0, total, EMBED_BATCH):
            batch = new_chunks[start:start + EMBED_BATCH]
            parts.append(model.embed([c.text for c in batch], batch_size=EMBED_BATCH, model=f"models/{emb}"))
            self._stage(job, 2, f"{min(start + EMBED_BATCH, total)} of {total} passages")
        new_vecs = np.vstack(parts) if parts else None

        # 4. Update both indexes
        self._stage(job, 3)
        with self.lock:
            old = self.vs
        keep_set = set(keep)
        kept_rows = [i for i, m in enumerate(old.metadata) if m["source"] in keep_set]
        kept_vecs = old.index.reconstruct_n(0, old.index.ntotal)[kept_rows] if kept_rows else None
        if new_vecs is not None:
            dim = new_vecs.shape[1]
        elif kept_vecs is not None:
            dim = kept_vecs.shape[1]
        else:
            dim = int(old.index.d)
        vs = FAISSVectorStore(dim=dim)
        if kept_vecs is not None:
            vs.index.add(np.ascontiguousarray(kept_vecs, dtype=np.float32))
            for i in kept_rows:
                vs.metadata.append(old.metadata[i])
                vs.texts.append(old.metadata[i]["text"])
        if new_vecs is not None:
            vs.index.add(new_vecs)
            for c in new_chunks:
                vs.metadata.append({**c.metadata, "chunk_id": c.chunk_id, "text": c.text})
                vs.texts.append(c.text)
        bm = BM25Store()
        if vs.metadata:
            bm.add_chunks([
                Chunk(text=m["text"], metadata={k: v for k, v in m.items() if k not in ("text", "chunk_id")})
                for m in vs.metadata
            ])

        # 5. Save to disk, then swap in the new index
        self._stage(job, 4)
        at = now_iso()
        docs = {n: manifest["documents"][n] for n in keep if n in manifest["documents"]}
        for n, facts in new_docs.items():
            facts["indexed_at"] = at
            docs[n] = facts
        new_manifest = {
            "version": 1, "indexed_at": at, "embedding_model": emb, "dim": int(dim),
            "chunk_size": size, "chunk_overlap": overlap, "documents": docs,
        }
        tmp = INDEX_DIR.with_name(INDEX_DIR.name + ".tmp")
        shutil.rmtree(tmp, ignore_errors=True)
        vs.save(tmp)
        bm.save(tmp)
        self._write_manifest(tmp, new_manifest)
        INDEX_DIR.mkdir(parents=True, exist_ok=True)
        with self.lock:
            for f in tmp.iterdir():
                os.replace(f, INDEX_DIR / f.name)
            shutil.rmtree(tmp, ignore_errors=True)
            self.vs, self.bm, self.manifest = vs, bm, new_manifest
            self._apply_index_model()
            self.cache.clear()  # cached answers may cite passages that changed
            job.update(
                state="done", stage=len(INDEX_STAGES), detail="", finished_at=at,
                result={
                    "documents": len(new_docs), "passages": len(new_chunks),
                    "total_documents": len(docs), "total_passages": int(vs.total_chunks),
                },
            )

    # ------------------------------------------------------------ settings

    def settings_view(self) -> Dict[str, Any]:
        with self.lock:
            values = dict(self.settings)
            m = self.manifest
            status = {k: dict(v) for k, v in self.model_status.items()}
            index = {
                "embedding_model": m["embedding_model"], "chunk_size": m["chunk_size"],
                "chunk_overlap": m["chunk_overlap"], "passages": int(self.vs.total_chunks),
                "documents": len(m["documents"]),
            }
        llms = []
        for c in S.LLM_CHOICES:
            st = status.get(c["id"], {})
            llms.append({**c, "available": st.get("ok"), "checked_at": st.get("checked_at"), "limits": st.get("limits")})
        stats = self.cache.stats()
        return {
            "values": values, "defaults": S.DEFAULTS, "default_llm": cfg.llm_model,
            "llm_options": llms, "embedding_options": S.EMBEDDING_CHOICES, "index": index,
            "cache": {"entries": stats["size"], "bytes": stats["volume_bytes"]},
            "ranges": S.INT_RANGES, "prompt_max": S.PROMPT_MAX,
        }

    def update_settings(self, raw: Dict[str, Any]) -> Dict[str, Any]:
        clean = S.validate(raw)
        with self.lock:
            if self.job and self.job["state"] == "running":
                raise Busy("Indexing is running. Save again when it finishes.")
            self.settings = clean
            S.save(clean)
            self.memory.resize(clean["memory_window"])
            self.cache._ttl = max(1, clean["cache_ttl"])  # QueryCache has no setter; 0 means skip it
            m = self.manifest
            needs_reindex = bool(m["documents"]) and any(clean[k] != m[k] for k in S.INDEX_KEYS)
        job = self.start_job("reindex") if needs_reindex else None
        return {"values": clean, "job": job}

    def estimate(self, size: int, overlap: int) -> int:
        """Exact passage count for these split settings, using the real chunker."""
        with self.lock:
            docs = list(self.manifest["documents"].values())
        total = 0
        for d in docs:
            path = self._abs(d["path"])
            if not path.exists():
                continue
            for _, text in self._read_pages(path):
                if text.strip():
                    total += len(_split_text(text, size, overlap))
        return total

    def clear_cache(self) -> Dict[str, int]:
        self.cache.clear()
        stats = self.cache.stats()
        return {"entries": stats["size"], "bytes": stats["volume_bytes"]}

    # ------------------------------------------------------------ model checks

    def _load_model_status(self) -> Dict[str, Dict[str, Any]]:
        try:
            return json.loads(MODEL_STATUS_FILE.read_text())
        except (OSError, ValueError):
            return {}

    def _save_model_status(self) -> None:
        S.STATE_DIR.mkdir(parents=True, exist_ok=True)
        with self.lock:
            MODEL_STATUS_FILE.write_text(json.dumps(self.model_status, indent=2))

    def check_models(self, force: bool = False) -> None:
        """Make one tiny call per answer model, at most once a day.

        The model list API can't be trusted for this: it lists models that then
        return 404 for this key.
        """
        now = time.time()
        for c in S.LLM_CHOICES:
            st = self.model_status.get(c["id"], {})
            if not force and st.get("ok") is not None and now - st.get("ts", 0) < MODEL_CHECK_MAX_AGE:
                continue
            entry: Dict[str, Any] = {"ts": now, "checked_at": now_iso(), "ok": None}
            try:
                info = self._client.models.get(model=c["id"])
                entry["limits"] = {"in": info.input_token_limit, "out": info.output_token_limit}
            except Exception:
                pass
            try:
                self._client.models.generate_content(
                    model=c["id"], contents="Reply with OK.",
                    config=genai.types.GenerateContentConfig(max_output_tokens=64),
                )
                entry["ok"] = True
            except Exception as exc:
                code = getattr(exc, "code", None)
                # 402, 429 and 5xx say nothing about the model itself.
                entry["ok"] = False if code in (400, 403, 404) else None
                entry["error"] = friendly_error(exc, c["id"])
            with self.lock:
                self.model_status[c["id"]] = {**st, **entry}
        self._save_model_status()

    def _note_model(self, model: str, ok: Optional[bool]) -> None:
        if ok is None:
            return
        with self.lock:
            st = self.model_status.setdefault(model, {})
            st.update(ok=ok, ts=time.time(), checked_at=now_iso())
        self._save_model_status()

    # ------------------------------------------------------------ conversation

    def conversation(self) -> Dict[str, Any]:
        with self.lock:
            return {"exchanges": list(self.exchanges), "memory": self._memory_view()}

    def reset_conversation(self) -> Dict[str, Any]:
        with self.lock:
            self.memory.clear()
            self.exchanges.clear()
            return {"exchanges": [], "memory": self._memory_view()}

    def ask(self, question: str, rerank: Optional[bool] = None) -> Iterator[Dict[str, Any]]:
        """Answer a question, yielding progress events, text as it is written, then the result."""
        question = question.strip()
        t0 = time.perf_counter()
        with self.lock:
            s = dict(self.settings)
            vs, bm, manifest = self.vs, self.bm, self.manifest
            memory_text = self.memory.format_for_prompt()
        use_rerank = s["rerank"] if rerank is None else bool(rerank)
        if not question:
            yield {"type": "error", "message": "Type a question first."}
            return
        if vs.total_chunks == 0:
            yield {"type": "error", "message": "The knowledge base has no documents yet. Add a document first."}
            return

        cache_ctx = json.dumps({
            "v": "kb-ui-1", "llm": s["llm_model"], "max": s["max_tokens"],
            "k": [s["top_k_dense"], s["top_k_sparse"], s["top_k_hybrid"], s["top_k_final"], s["rrf_k"]],
            "rerank": use_rerank, "prompt": _sha(s["system_prompt"]), "index": manifest["indexed_at"],
            "memory": _sha(memory_text),
        }, sort_keys=True)
        if s["cache_ttl"] > 0:
            hit: Any = self.cache.get(question, cache_ctx)  # diskcache stores any picklable value
            if isinstance(hit, dict) and hit.get("v") == "kb-ui-1":
                exchange = {**hit["exchange"], "id": uuid.uuid4().hex[:12], "cached": True,
                            "elapsed": round(time.perf_counter() - t0, 2), "created_at": now_iso()}
                yield from self._finish(question, exchange)
                return

        stage_model = f"models/{manifest['embedding_model']}"
        try:
            yield {"type": "stage", "stage": 0}
            dense = vs.search(question, top_k=s["top_k_dense"])
            yield {"type": "stage", "stage": 1}
            sparse = bm.search(question, top_k=s["top_k_sparse"])
            yield {"type": "stage", "stage": 2}
            fused = reciprocal_rank_fusion(dense, sparse, k=s["rrf_k"], top_n=s["top_k_hybrid"])
            if use_rerank:
                final = self._reranker.rerank(question, [dict(d) for d in fused], top_k=s["top_k_final"], show_comparison=False)
            else:
                final = [dict(d) for d in fused[: s["top_k_final"]]]
            yield {"type": "stage", "stage": 3}

            stage_model = s["llm_model"]
            with self.lock:
                prompt = _build_user_prompt(question, final, self.memory)
            system = s["system_prompt"].strip() + "\n\n" + CITATION_RULE
            parts: List[str] = []
            stream = self._client.models.generate_content_stream(
                model=s["llm_model"], contents=prompt,
                config=genai.types.GenerateContentConfig(system_instruction=system, max_output_tokens=s["max_tokens"]),
            )
            for chunk in stream:
                text = chunk.text
                if text:
                    parts.append(text)
                    yield {"type": "delta", "text": text}
        except Exception as exc:
            if getattr(exc, "code", None) == 404 and stage_model == s["llm_model"]:
                self._note_model(s["llm_model"], False)
            yield {"type": "error", "message": friendly_error(exc, stage_model)}
            return
        self._note_model(s["llm_model"], True)

        answer = "".join(parts).strip()
        if not answer:
            yield {"type": "error", "message": (
                "The model returned no text. It can use the whole answer budget on reasoning. "
                "Raise Maximum answer length in Settings, then try again.")}
            return

        exchange = self._exchange(question, answer, s, use_rerank, manifest, dense, sparse, fused, final)
        exchange["elapsed"] = round(time.perf_counter() - t0, 2)
        if s["cache_ttl"] > 0:
            self.cache.set(question, {"v": "kb-ui-1", "exchange": exchange}, cache_ctx)  # type: ignore[arg-type]
        yield from self._finish(question, exchange)

    def _finish(self, question: str, exchange: Dict[str, Any]) -> Iterator[Dict[str, Any]]:
        with self.lock:
            self.memory.add("user", question)
            self.memory.add("assistant", exchange["answer"])
            self.exchanges.append(exchange)
            del self.exchanges[:-MAX_EXCHANGES]
            memory = self._memory_view()
        yield {"type": "done", "exchange": exchange, "memory": memory}

    def _exchange(self, question, answer, s, use_rerank, manifest, dense, sparse, fused, final) -> Dict[str, Any]:
        answer = E.normalize_citations(answer, len(final))
        cited = E.cited_numbers(answer, len(final))
        segments = E.segments_by_citation(answer)
        by_dense = {d["chunk_id"]: d for d in dense}
        by_sparse = {d["chunk_id"]: d for d in sparse}
        by_fused = {d["chunk_id"]: d for d in fused}
        docs = manifest["documents"]
        sources = []
        for n, d in enumerate(final, start=1):
            cid = d["chunk_id"]
            info = docs.get(d["source"], {})
            header = info.get("header")
            dd, sd, fd = by_dense.get(cid, {}), by_sparse.get(cid, {}), by_fused.get(cid, {})
            sources.append({
                "n": n, "chunk_id": cid, "doc": d["source"], "kind": info.get("kind"),
                "page": d.get("page"), "doc_pages": info.get("pages"), "passage": d.get("chunk_index", 0) + 1,
                "text": d["text"], "header": header if header and d["text"].startswith(header) else None,
                "cited": n in cited,
                "hl": E.best_evidence(d["text"], segments.get(n, []), header) if n in cited else "",
                "dense": {"rank": dd.get("rank_dense"), "score": dd.get("dense_score"), "of": len(dense), "k": s["top_k_dense"]},
                "sparse": {"rank": sd.get("rank_sparse"), "score": sd.get("bm25_score"), "of": len(sparse), "k": s["top_k_sparse"]},
                "hybrid": {"rank": fd.get("rank_hybrid"), "score": fd.get("rrf_score"), "of": len(fused)},
                "final": {"rank": n, "score": d.get("rerank_score"), "of": len(final)},
            })
        return {
            "id": uuid.uuid4().hex[:12], "question": question, "answer": answer, "model": s["llm_model"],
            "rerank": use_rerank, "cached": False, "created_at": now_iso(), "sources": sources,
            "cited_count": len(cited),
        }
