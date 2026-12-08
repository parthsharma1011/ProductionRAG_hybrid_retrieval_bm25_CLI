# Production RAG — Hybrid Retrieval with BM25 + FAISS

A production-ready Retrieval-Augmented Generation (RAG) CLI that combines dense vector search (FAISS) and sparse keyword search (BM25) via Reciprocal Rank Fusion, with an optional cross-encoder reranker, conversation memory, and query caching works with the Gemini API.

It also includes a local **web UI**. You can ask questions with clickable citations, add and inspect documents, and tune retrieval. See [Web UI](#web-ui).

![Ask screen: a cited answer with the source passage highlighted and its rank at each retrieval stage](docs/screenshots/ask-answer.png)

---

## Architecture

```
PDF / TXT files
      │
      ▼
Document Processor  ──►  Chunks (512 words, 64 overlap)
      │
      ├──► FAISS Vector Store  (Gemini embeddings, dim=3072)
      └──► BM25 Store          (sparse keyword index)
                │
                ▼
        Hybrid Search (RRF fusion)
                │
                ▼
        Reranker (cosine re-score via Gemini embeddings)
                │
                ▼
        Gemini 3.8 Flash  ◄──  Conversation Memory + Query Cache
                │
                ▼
        Answer (CLI or web UI)
```

---

## Features

- **Hybrid Retrieval** — FAISS (semantic) + BM25 (keyword) merged with Reciprocal Rank Fusion (RRF)
- **Reranker** — cosine similarity re-scoring on top hybrid candidates for higher precision
- **Conversation Memory** — retains last 6 turns for multi-turn Q&A
- **Query Cache** — disk-based cache (TTL: 1hr) to skip redundant LLM calls
- **Persistent Index** — FAISS + BM25 indexes saved to `.index/`, reloaded on next run
- **Compare Mode** — side-by-side answers with and without reranker
- **Web UI**: cited answers streamed as they are written, document upload and removal, a passage-by-passage view of each document, and all settings in the browser

---

## Project Structure

```
.
├── core/
│   ├── document_processor.py   # PDF/text loading and chunking
│   ├── embeddings.py           # Gemini embedding model wrapper
│   ├── vector_store.py         # FAISS dense store
│   ├── bm25_store.py           # BM25 sparse store
│   ├── hybrid_search.py        # RRF fusion logic
│   ├── reranker.py             # Cosine reranker with comparison table
│   ├── cache.py                # Disk-based query cache
│   └── memory.py               # Sliding window conversation memory
├── rag/
│   └── pipeline.py             # RAGPipeline — orchestrates everything
├── server/                     # Web app backend (FastAPI)
│   ├── app.py                  # HTTP routes; serves the built UI
│   ├── kb.py                   # KnowledgeBase: indexing jobs, answers, documents
│   ├── evidence.py             # Citations, evidence highlights, split notes
│   └── settings.py             # Settings defaults and validation
├── web/                        # Web app front end (React + Vite)
│   └── src/                    # pages/, components/, api.js, convo.js, styles.css
├── docs/screenshots/           # Images used in this README
├── files/                      # Drop your PDFs/TXTs here
├── config.py                   # All hyperparameters in one place
├── main.py                     # CLI entrypoint
├── run.sh                      # Starts the web app
├── requirements.txt
└── requirements-server.txt     # FastAPI, uvicorn, python-multipart
```

---

## Setup

**1. Install dependencies**
```bash
pip install -r requirements.txt
```

**2. Set your Gemini API key**
```bash
# create a .env file in the project root
echo "GEMINI_API_KEY=<your_api_key>" > .env
```

**3. Add your documents**

Drop PDF or `.txt` files into the `files/` folder.

---

## Usage

```bash
# Auto-ingest from files/ folder and start chat
python main.py

# Ingest specific files
python main.py doc1.pdf doc2.txt

# Force re-index (ignore existing index)
python main.py --force-reindex

# Disable reranker
python main.py --no-reranker

# Auto-compare reranker on/off for every query
python main.py --compare
```

**In-chat commands:**

| Command | Description |
|---|---|
| `quit` / `exit` | Exit the CLI |
| `clear` | Clear conversation memory |
| `cache` | Show cache stats |
| `compare <question>` | Run query with and without reranker |
| `reranker on/off` | Toggle reranker at runtime |

---

## Web UI

A browser front end for the same pipeline. You can ask questions and see which passage backs each claim, add and remove documents, inspect how each document was split, and tune the models and retrieval settings. It runs locally at http://127.0.0.1:8000.

### Run it

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt -r requirements-server.txt
./run.sh            # http://127.0.0.1:8000
```

`run.sh` installs the server packages into `.venv` if they are missing. When the UI has changed, it runs `npm install` and `npm run build` in `web/`. Then it starts the server with uvicorn. The build needs Node.js 20.19 or later. Set `PORT` to use another port.

The server reads `GEMINI_API_KEY` from `.env`, like the CLI. On start it loads the existing index in `.index/`, so documents you indexed with the CLI show up in the UI.

To work on the UI with hot reload, keep the server running and start Vite in a second terminal:

```bash
cd web && npm run dev    # http://localhost:5173, forwards /api to port 8000
```

### Screens

#### Ask

The screenshot at the top of this README shows a finished answer. Answers stream in as they are written and cite passages by number. Click a number to open that passage in the Sources panel. The sentences that support the claim are highlighted.

Under **Why this passage was used**, the panel shows the passage's rank and score at each stage:
- the meaning search (FAISS);
- the keyword search (BM25);
- the merged RRF ranking;
- the reranker.

**Before reranking** lists the passages in the order they had before the reranker. You can turn the reranker off for a single question. The memory counter shows how many earlier exchanges go with the next question.

| Empty state: questions taken from your documents | While answering: live progress through the pipeline |
|---|---|
| ![Ask screen, empty state](docs/screenshots/ask-empty.png) | ![Ask screen, pipeline stages](docs/screenshots/ask-stages.png) |

#### Documents

![Documents screen](docs/screenshots/documents.png)

This screen has four parts:
- totals for the knowledge base;
- an upload area for PDF and TXT files, up to 25 MB each;
- the list of indexed documents;
- the steps every file goes through, with the values the index uses now.

While a file is being indexed, the screen shows which of the five steps is running.

#### Document detail

![Document detail screen](docs/screenshots/document-detail.png)

This is the segmentation view. It shows each passage exactly as the search sees it, grouped by page. Three things are marked:
- the running page header is underlined;
- words repeated from the previous passage are marked;
- passages that start or end mid-sentence, or split a question from its answer, are flagged.

The side panel shows the passage ID, length and overlap. It also lists the first six numbers of the passage's embedding and its most frequent terms. You can re-index or remove the document from here.

#### Settings

| Models | Retrieval |
|---|---|
| ![Settings, models](docs/screenshots/settings.png) | ![Settings, retrieval](docs/screenshots/settings-retrieval.png) |

Settings covers:
- the answer model;
- the embedding model;
- passage size and overlap, with an exact count of the passages they produce;
- the four retrieval depths and the RRF constant;
- reranking;
- conversation memory and the answer cache;
- the system prompt.

Each answer model is tested against your API key, and models the key cannot use are turned off. Saving a new embedding model, passage size or overlap re-indexes every document.

### How the UI works

```mermaid
flowchart LR
    UI["React app (web/)"] -- "JSON + NDJSON stream" --> API["server/app.py<br/>HTTP routes"]
    API --> KB["server/kb.py<br/>KnowledgeBase"]
    KB --> EV["server/evidence.py<br/>citations, highlights, split notes"]
    KB --> ST["server/settings.py<br/>validated settings"]
    KB --> CORE["core/ and rag/<br/>chunker, FAISS, BM25, RRF,<br/>reranker, cache, memory"]
    KB -- "embeddings, answers" --> GEM[("Gemini API")]
    KB --> DISK[("files/ .index/ .cache/ .kb/")]
```

The server is a thin layer over the existing `core/` modules. It does not change how retrieval works. It calls the same chunker, FAISS and BM25 stores, RRF fusion, reranker, cache and memory, using the values from Settings. Around them it adds what a UI needs: streaming, background indexing, per-source evidence, and validated settings.

#### Answering a question

1. **Stream.** The UI sends the question to `POST /api/ask`. The response is a stream of newline-delimited JSON events, so the UI can show progress and text as they arrive:

   ```text
   {"type": "stage", "stage": 0}         searching by meaning (FAISS)
   {"type": "stage", "stage": 1}         searching by keywords (BM25)
   {"type": "stage", "stage": 2}         merging with RRF, then reranking
   {"type": "stage", "stage": 3}         writing the answer
   {"type": "delta", "text": "..."}      answer text as Gemini streams it
   {"type": "done", "exchange": {...}}   the finished answer and its sources
   {"type": "error", "message": "..."}   a readable error (quota, unknown model, no documents)
   ```

2. **Cache.** Before searching, the server checks the answer cache. The cache key is the question plus everything that can change the answer:
   - the model;
   - the retrieval depths and reranking;
   - the system prompt;
   - when the index was last built;
   - the conversation memory.

   So a cached answer is never served for a different setup.
3. **Citations.** The server adds one fixed rule to the system prompt from Settings: cite passages as `[1]`, `[2]`. It then rewrites the model's citations to one form, so the UI only handles `[n]`. For example, `[1, 2]`, `[1-3]` and `[Source 2]` all become `[1][2]`.
4. **Highlights.** For each cited passage, `server/evidence.py` scores every sentence by the content words it shares with the parts of the answer that cite it. A sentence needs at least two shared words to qualify. The best sentence, or run of sentences, becomes the highlight.
5. **Ranks.** Each source carries its rank and score from every stage: dense, sparse, RRF and final. The Sources panel shows them under **Why this passage was used**.
6. **Memory.** The exchange is added to the conversation memory, so follow-up questions work as they do in the CLI.

#### Indexing documents

Uploading, re-indexing and removing documents each run as a background job, one at a time. If a job is already running, a new request gets `409`. While a job runs, the UI polls `/api/status` every 0.6 s to show the current step.

- **Validation.** Only `.pdf` and `.txt` files up to 25 MB are accepted. A PDF must start with `%PDF` and open in pypdf. Accepted files are saved to `files/`. A file with the same name replaces the old one.
- **Incremental.** Only new or changed documents are embedded. Vectors for the documents that stay are copied out of the existing FAISS index, so adding one file does not re-embed the others. BM25 is rebuilt from all the passage texts, which is fast and makes no API calls.
- **Safe swap.**
  - The new index is written to `.index.tmp/`.
  - It is then moved into `.index/` file by file with `os.replace`, and swapped in memory under a lock.
  - Questions asked during indexing use the old index.
  - If the job fails, the old index stays in place.
- **Consistent settings.** Adding a document reuses the passage size, overlap and embedding model the index was built with, so all passages match. Changing any of those three in Settings re-indexes everything.
- **Cache.** The answer cache is cleared after every index change, because cached answers could cite passages that changed.
- **Manifest.** `.index/manifest.json` records facts about each document: pages, words, size and the detected page header. It also records the settings the index was built with. If the index was built with the CLI, the manifest is created from it on first start.
- **Removal.** Removed documents are moved to `.kb/removed/`, not deleted.

#### Document detail

`GET /api/documents/{name}` reads the document's passages from the live index and groups them by page. For each passage it returns:
- **Page header:** the running header, detected as the same first line on at least 60% of pages.
- **Overlap:** how many words the passage repeats from the one before it. Overlap only applies within a page, so the first passage on a page has none.
- **Notes:** a flag when a page break cuts a passage mid-sentence or splits a question from its answer.
- **Embedding:** the first six values of the stored embedding.
- **Terms:** the most frequent terms, which are what BM25 matches on.

#### Settings

Settings are stored in `.kb/settings.json` and validated on the server. Validation includes rules across fields:
- overlap must be smaller than the passage size;
- you can't keep more passages after merging than both searches return together;
- you can't send the model more passages than were kept.

The passage count in Settings comes from running the real chunker over your documents, so it is exact.

Each answer model is checked with one tiny request, at most once a day. The model list API isn't enough, because it lists models that then fail for some keys. The results are kept in `.kb/model_status.json`.

#### Front end

React 19 and Vite, with React Router, plain CSS with design tokens (`web/src/styles.css`), Geist fonts bundled locally, and Tabler icons. There is no UI framework.

| File | Role |
|---|---|
| `src/status.jsx` | Shared status for every screen: counts, the running job, memory. Polled every 15 s, or every 0.6 s while a job runs. |
| `src/convo.js` | The conversation, kept in a small store outside React (`useSyncExternalStore`). An answer keeps streaming if you switch screens. |
| `src/api.js` | JSON calls, and the reader for the answer stream. |
| `src/pages/Ask.jsx` | Renders answers with react-markdown, turning each `[n]` into a button that opens source n. Also the Sources panel and the composer. |
| `src/pages/Documents.jsx` | Upload queue with validation, job progress, the document table. |
| `src/pages/DocumentDetail.jsx` | Page list, passages, inspector, re-index and remove. |
| `src/pages/Settings.jsx` | The settings form, the exact passage count, and saving, which follows the re-index job when one starts. |

The server keeps the last 50 exchanges, so reloading the page restores the conversation. In production, FastAPI serves the built UI from `web/dist`. Any path outside `/api` returns `index.html`, so links like `/documents/<name>` work when you reload the page.

### API

| Method | Path | What it does |
|---|---|---|
| GET | `/api/status` | Counts, index settings, running job, memory |
| POST | `/api/ask` | Answer a question (NDJSON stream) |
| GET | `/api/conversation` | The exchanges so far |
| POST | `/api/conversation/reset` | Start a new conversation |
| GET | `/api/suggestions` | Questions found in the documents |
| GET | `/api/documents` | Indexed documents and totals |
| POST | `/api/documents` | Upload files (multipart) and start indexing |
| GET | `/api/documents/{name}` | Passages for the detail view |
| POST | `/api/documents/{name}/reindex` | Re-index one document |
| DELETE | `/api/documents/{name}` | Remove a document |
| POST | `/api/reindex` | Re-index everything |
| GET | `/api/jobs/current` | The current or last index job |
| GET, PUT | `/api/settings` | Read or save settings |
| POST | `/api/settings/estimate` | Exact passage count for a passage size and overlap |
| POST | `/api/cache/clear` | Empty the answer cache |

FastAPI's interactive API docs are at `/api/docs`.

### Where state lives

| Path | Contents |
|---|---|
| `files/` | Your documents, including uploads |
| `.index/` | FAISS index, BM25 index, `manifest.json` |
| `.cache/` | Answer cache (diskcache) |
| `.kb/` | `settings.json`, `model_status.json`, removed documents |

Everything except `files/` is git-ignored.

### Limits

- **No login.** The server only accepts connections from this machine. Don't expose it without adding authentication: it spends Gemini credits and accepts uploads.
- **Conversation.** The conversation and its memory are held in server memory, so they reset when the server restarts.
- **Reranker.** The reranker re-scores passages with the same embeddings as the meaning search. Its scores equal the cosine scores, so it can only re-sort what was found. Settings shows the cross-encoder option, but it isn't wired up yet.
- **Scanned PDFs.** PDFs without a text layer produce no passages.

---

## Configuration

All parameters are in `config.py`:

| Parameter | Default | Description |
|---|---|---|
| `embedding_model` | `gemini-embedding-001` | Embedding model |
| `embedding_dim` | `3072` | Embedding dimensions |
| `chunk_size` | `512` | Words per chunk |
| `chunk_overlap` | `64` | Words repeated between neighboring chunks on a page |
| `top_k_dense` | `10` | FAISS candidates |
| `top_k_sparse` | `10` | BM25 candidates |
| `top_k_hybrid` | `10` | After RRF fusion |
| `top_k_final` | `5` | After reranker |
| `rrf_k` | `60` | RRF constant |
| `llm_model` | `gemini-3.8-flash` | LLM for generation |
| `memory_window` | `6` | Conversation turns kept |
| `cache_ttl` | `3600` | Cache TTL in seconds |

---

## How Hybrid Search Works

1. **Dense search** — query is embedded via Gemini and top-10 chunks are retrieved from FAISS by cosine similarity.
2. **Sparse search** — BM25 scores chunks by keyword overlap and returns top-10.
3. **RRF fusion** — both ranked lists are merged using Reciprocal Rank Fusion:  
   `score(d) = Σ 1 / (k + rank(d))` where `k=60`
4. **Reranker** — top hybrid results are re-scored by cosine similarity between query and chunk embeddings, then the final top-5 are passed to the LLM.

---

## Requirements

- Python 3.9+
- Node.js 20.19+ (only to build the web UI)
- Google Gemini API key ([get one here](https://aistudio.google.com/app/apikey))
