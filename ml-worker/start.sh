#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

HOST="${ML_WORKER_HOST:-127.0.0.1}"
PORT="${ML_WORKER_PORT:-8765}"
VENV_DIR="${ML_WORKER_VENV:-$SCRIPT_DIR/.venv}"

# Enable safe CPU fallback for any op not yet implemented on Apple Silicon MPS
export PYTORCH_ENABLE_MPS_FALLBACK=1

if command -v uv >/dev/null 2>&1; then
  if [ ! -d "$VENV_DIR" ]; then
    echo "[ml-worker] Creating virtual environment with uv at $VENV_DIR..."
    uv venv "$VENV_DIR"
  fi
  echo "[ml-worker] Syncing base dependencies with uv..."
  uv pip install --python "$VENV_DIR/bin/python" -q -e .
else
  if [ ! -d "$VENV_DIR" ]; then
    echo "[ml-worker] Creating virtual environment with python3 -m venv at $VENV_DIR..."
    python3 -m venv "$VENV_DIR"
  fi
  echo "[ml-worker] Installing base dependencies with pip..."
  "$VENV_DIR/bin/pip" install -q -e .
fi

echo "[ml-worker] Starting Guitar Home ML Worker on http://${HOST}:${PORT} ..."
exec "$VENV_DIR/bin/uvicorn" app.main:app --host "$HOST" --port "$PORT"
