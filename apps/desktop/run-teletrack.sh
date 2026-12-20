#!/usr/bin/env bash
set -euo pipefail
DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" >/dev/null 2>&1 && pwd )"
cd "$DIR"

echo "========================================"
echo "TeleTrack Desktop Agent (macOS / Linux)"
echo "========================================"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js is not installed. Install from https://nodejs.org"
  exit 1
fi

if [ ! -d "node_modules/electron" ]; then
  echo "Installing desktop runtime dependencies..."
  npm install --no-audit --no-fund
fi

echo "Starting TeleTrack Desktop Agent..."
exec npx electron dist/main.js
