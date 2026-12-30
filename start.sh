#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

HOST="127.0.0.1"
PORT="4173"
URL="http://${HOST}:${PORT}"
FORCE_BUILD=0

for arg in "$@"; do
  case "$arg" in
    --build)
      FORCE_BUILD=1
      ;;
    -h|--help)
      echo "Usage: ./start.sh [--build]"
      echo "  --build  Force a fresh production build before launching."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ "$FORCE_BUILD" -eq 1 || ! -f "dist/index.html" ]]; then
  echo "Building FlightFocus..."
  npm run build
fi

SERVER_PID=""
cleanup() {
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM EXIT

npx vite preview --host "$HOST" --port "$PORT" --strictPort >/dev/null 2>&1 &
SERVER_PID=$!

# Wait for the local preview server to accept connections (up to 15s)
READY=0
for _ in $(seq 1 60); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "Preview server exited unexpectedly. Is port ${PORT} already in use?" >&2
    exit 1
  fi
  if command -v curl >/dev/null 2>&1; then
    if curl -fsS "$URL" >/dev/null 2>&1; then
      READY=1
      break
    fi
  elif command -v wget >/dev/null 2>&1; then
    if wget -q --spider "$URL" >/dev/null 2>&1; then
      READY=1
      break
    fi
  elif node -e "fetch('${URL}').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.25
done

if [[ "$READY" -ne 1 ]]; then
  echo "Timed out waiting for ${URL}" >&2
  exit 1
fi

echo "FlightFocus running at ${URL} (Ctrl-C to stop)"

open_app() {
  for browser in google-chrome chromium chromium-browser brave-browser; do
    if command -v "$browser" >/dev/null 2>&1; then
      "$browser" --app="$URL" >/dev/null 2>&1 &
      return 0
    fi
  done

  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 &
    return 0
  fi

  if command -v open >/dev/null 2>&1; then
    open "$URL" >/dev/null 2>&1 &
    return 0
  fi

  echo "Open ${URL} in your browser."
}

open_app
wait "$SERVER_PID"
