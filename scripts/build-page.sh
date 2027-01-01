#!/bin/zsh
# Builds the page beside the live one (web/dist.next) and swaps it in, so a build that fails never leaves the server
# without a page: web/dist is replaced only by a finished build, and the one before it stays in web/dist.prev.
# Used by the update (server/src/update.ts, scripts/update.sh) and by scripts/redeploy.sh.
set -eu
ROOT=${0:A:h:h}
cd $ROOT/web
(npx tsc -b && npx vite build --outDir dist.next --emptyOutDir --logLevel warn) || { rm -rf dist.next; exit 1; }
[[ -f dist.next/index.html ]] || { echo "the build left no index.html"; rm -rf dist.next; exit 1; }
rm -rf dist.prev
[[ -d dist ]] && mv dist dist.prev
mv dist.next dist
