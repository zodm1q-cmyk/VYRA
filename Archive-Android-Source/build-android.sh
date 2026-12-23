#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22+ is required." >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Capacitor 8 requires Node.js 22 or newer. Current: $(node --version)" >&2
  exit 1
fi

if [ ! -x node_modules/.bin/esbuild ] || [ ! -f node_modules/@capacitor/cli/bin/capacitor ]; then
  npm ci
fi
npm run verify:source
npm run test:source
npm run build:android
