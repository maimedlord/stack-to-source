#!/usr/bin/env bash
set -euo pipefail
project="$(cd "$(dirname "$0")" && pwd)"
export PATH="$HOME/.local/bin:$PATH"
if ! command -v node >/dev/null; then echo 'Use Node.js 24 to start Stack to Source.' >&2; exit 1; fi
if [[ " $* " == *" --stop "* || " $* " == *" --help "* ]]; then
  exec node "$project/server.mjs" "$@"
fi
(
  cd "$project"
  if [[ ! -d node_modules/yauzl ]]; then npm ci --ignore-scripts; fi
  if [[ ! -f dist/index.html || ! -f dist/engine/analyzer.mjs ]] || [[ -n "$(find src engine github ai public examples scripts docs README.md LICENSE index.html package.json package-lock.json vite.config.ts server.mjs -newer dist/index.html -print -quit)" ]]; then
    npm run build
  fi
)
exec node "$project/server.mjs" "$@"
