#!/usr/bin/env bash
# Local test instance only: never loads backend/.env or backend/data.
set -euo pipefail
ROOT=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
NAME=${1:-demo-local}
PORT=${2:-18080}
[[ $NAME =~ ^[a-zA-Z0-9_-]+$ && $PORT =~ ^[0-9]+$ ]] || exit 2
DIR="$ROOT/.tmp/$NAME"
[[ $(realpath -m -- "$DIR") == "$DIR" ]] || { echo "Invalid demo directory" >&2; exit 2; }
mkdir -p -- "$DIR"
PY="$ROOT/.tmp/venv/bin/python"
[[ -x $PY ]] || PY="$ROOT/backend/.venv/bin/python"
[[ -x $PY ]] || { echo "Install requirements in .tmp/venv first (see README)" >&2; exit 2; }
cd -- "$DIR"
exec env -i PATH=/usr/bin:/bin PYTHONPATH="$ROOT/backend" \
  HOME="$DIR" DATABASE_URL=sqlite:///./demo.db FILE_STORAGE_PATH=./files \
  SECRET_KEY="$("$PY" -c 'import secrets; print(secrets.token_urlsafe(48))')" \
  SEED_DEMO_USERS=true PROJECT_RUNNER_MODE=mock \
  "$PY" -m uvicorn app.main:app --host 127.0.0.1 --port "$PORT" --no-proxy-headers
