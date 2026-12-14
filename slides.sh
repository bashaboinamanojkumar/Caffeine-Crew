#!/usr/bin/env bash
# Open the slide deck (public/slides/index.html). It is one self-contained file and works offline.
# When the app runs (./run.sh), it is also served at http://localhost:3000/slides/index.html.
set -euo pipefail
case "${1:-}" in -h|--help|help) sed -n '2,3p' "$0"; exit 0 ;; esac
deck="$(cd "$(dirname "$0")" && pwd)/public/slides/index.html"
if command -v open >/dev/null 2>&1; then open "$deck"
elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$deck"
else echo "$deck"; fi
