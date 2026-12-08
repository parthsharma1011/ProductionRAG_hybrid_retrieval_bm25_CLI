#!/usr/bin/env bash
# Start the knowledge base web app on http://127.0.0.1:8000 (or $PORT).
# Uses the project's .venv; builds the web UI first when its sources changed.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x .venv/bin/python ]; then
  echo "No .venv found. Create it first: python3 -m venv .venv && .venv/bin/pip install -r requirements.txt -r requirements-server.txt" >&2
  exit 1
fi
.venv/bin/python -c "import fastapi, uvicorn, multipart" 2>/dev/null || .venv/bin/pip install -q -r requirements-server.txt

if [ ! -d web/node_modules ]; then
  (cd web && npm install --no-audit --no-fund)
fi
if [ ! -f web/dist/index.html ] || [ -n "$(find web/src web/index.html web/public -newer web/dist/index.html -print -quit 2>/dev/null)" ]; then
  (cd web && npm run build)
fi

PORT="${PORT:-8000}"
echo "Knowledge base: http://127.0.0.1:${PORT}"
# Bound to localhost only: the API spends Gemini credits and accepts uploads, and has no login.
exec .venv/bin/python -m uvicorn server.app:app --host 127.0.0.1 --port "${PORT}"
