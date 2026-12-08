"""Knowledge base settings: defaults from config.py, saved overrides in .kb/settings.json."""
from __future__ import annotations

import json
from typing import Any, Dict, List

from config import BASE_DIR, cfg
from rag.pipeline import _build_system_prompt

STATE_DIR = BASE_DIR / ".kb"
SETTINGS_FILE = STATE_DIR / "settings.json"

# Answer models offered in Settings. Availability is checked against the API
# key at runtime (the model list API also lists models that then return 404).
LLM_CHOICES: List[Dict[str, str]] = [
    {"id": "gemini-3.8-flash", "name": "Gemini 3.8 Flash"},
    {"id": "gemini-3.5-flash", "name": "Gemini 3.5 Flash"},
    {"id": "gemini-3.5-flash-lite", "name": "Gemini 3.5 Flash Lite"},
    {"id": "gemini-2.5-flash", "name": "Gemini 2.5 Flash"},
]

# Both return 3,072 dimensions (checked with a real call).
EMBEDDING_CHOICES: List[Dict[str, Any]] = [
    {"id": "gemini-embedding-001", "name": "Gemini Embedding 001", "dims": 3072, "max_tokens": 2048},
    {"id": "gemini-embedding-2", "name": "Gemini Embedding 2", "dims": 3072, "max_tokens": 8192},
]

CACHE_TTLS = (0, 900, 3600, 86400)


def bare_model_id(name: str) -> str:
    return name.split("/", 1)[1] if name.startswith("models/") else name


DEFAULTS: Dict[str, Any] = {
    "kb_name": "AI Q&A Guide",
    "llm_model": cfg.llm_model,
    "max_tokens": cfg.max_tokens,
    "embedding_model": bare_model_id(cfg.embedding_model),
    "chunk_size": cfg.chunk_size,
    "chunk_overlap": cfg.chunk_overlap,
    "top_k_dense": cfg.top_k_dense,
    "top_k_sparse": cfg.top_k_sparse,
    "top_k_hybrid": cfg.top_k_hybrid,
    "top_k_final": cfg.top_k_final,
    "rrf_k": cfg.rrf_k,
    "rerank": True,
    "memory_window": cfg.memory_window,
    "cache_ttl": cfg.cache_ttl,
    "system_prompt": _build_system_prompt(),
}

# key: (min, max) for every integer setting. Matches the limits in the UI.
INT_RANGES = {
    "max_tokens": (256, 8192),
    "chunk_size": (128, 1536),
    "chunk_overlap": (0, 256),
    "top_k_dense": (1, 50),
    "top_k_sparse": (1, 50),
    "top_k_hybrid": (1, 100),
    "top_k_final": (1, 20),
    "rrf_k": (1, 200),
    "memory_window": (0, 20),
}

PROMPT_MAX = 4000

# Settings that change how passages are built, so changing them means re-indexing.
INDEX_KEYS = ("embedding_model", "chunk_size", "chunk_overlap")


class SettingsError(ValueError):
    def __init__(self, errors: Dict[str, str]):
        super().__init__("; ".join(f"{k}: {v}" for k, v in errors.items()))
        self.errors = errors


def load() -> Dict[str, Any]:
    values = dict(DEFAULTS)
    if SETTINGS_FILE.exists():
        try:
            saved = json.loads(SETTINGS_FILE.read_text())
            for key in DEFAULTS:
                if key in saved:
                    values[key] = saved[key]
            validate(values)
        except (ValueError, OSError):
            # A hand-edited file that no longer validates falls back to defaults.
            values = dict(DEFAULTS)
    return values


def save(values: Dict[str, Any]) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(values, indent=2))
    tmp.replace(SETTINGS_FILE)


def validate(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Return a clean copy of raw, or raise SettingsError with a message per field."""
    errors: Dict[str, str] = {}
    out: Dict[str, Any] = {}

    for key, default in DEFAULTS.items():
        out[key] = raw.get(key, default)

    for key, (lo, hi) in INT_RANGES.items():
        v = out[key]
        if isinstance(v, bool) or not isinstance(v, (int, float)) or int(v) != v:
            errors[key] = "Must be a whole number."
            continue
        v = int(v)
        if not lo <= v <= hi:
            errors[key] = f"Must be between {lo} and {hi}."
        out[key] = v

    if not errors:
        if out["chunk_overlap"] >= out["chunk_size"]:
            errors["chunk_overlap"] = "Overlap must be smaller than the passage size."
        if out["top_k_hybrid"] > out["top_k_dense"] + out["top_k_sparse"]:
            errors["top_k_hybrid"] = "Can't keep more than both searches return together."
        if out["top_k_final"] > out["top_k_hybrid"]:
            errors["top_k_final"] = "Can't send more than are kept after merging."

    if out["llm_model"] not in {c["id"] for c in LLM_CHOICES}:
        errors["llm_model"] = "Unknown answer model."
    out["embedding_model"] = bare_model_id(str(out["embedding_model"]))
    if out["embedding_model"] not in {c["id"] for c in EMBEDDING_CHOICES}:
        errors["embedding_model"] = "Unknown embedding model."
    if not isinstance(out["rerank"], bool):
        errors["rerank"] = "Must be true or false."
    if out["cache_ttl"] not in CACHE_TTLS:
        errors["cache_ttl"] = "Must be off, 15 minutes, 1 hour or 1 day."
    prompt = out["system_prompt"]
    if not isinstance(prompt, str) or not prompt.strip():
        errors["system_prompt"] = "Instructions can't be empty."
    elif len(prompt) > PROMPT_MAX:
        errors["system_prompt"] = f"Keep instructions under {PROMPT_MAX} characters."
    if not isinstance(out["kb_name"], str) or not out["kb_name"].strip():
        errors["kb_name"] = "Name can't be empty."

    if errors:
        raise SettingsError(errors)
    return out
