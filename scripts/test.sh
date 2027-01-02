#!/bin/bash
# The tests: see scripts/test.mjs. Without a name, every test.
cd "$(dirname "$0")/.." || exit 1
if [ $# -eq 0 ]; then set -- --all; fi
exec node scripts/test.mjs "$@"
