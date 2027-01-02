#!/bin/bash
# The two parts of Apple's check (notarization) that need a Mac. What lies between them, asking for the answer, does not:
# ask-apple.mjs.
#   scripts/release/notarize.sh send <folder>      sends the .dmg and engine .zip files scripts/mac-app.sh made with LAZYWHALE_SIGN_ID
#   scripts/release/notarize.sh staple <folder>    after a yes for all: puts Apple's ticket on the .dmg files
# "send" needs APPLE_API_KEY (the .p8, as text), APPLE_API_KEY_ID and APPLE_API_ISSUER. Each file's submission is kept beside
# it (<file>.submission: its number, the file's SHA-256, the commit); run again, a file that was sent is not sent twice.
set -euo pipefail
WHAT=${1:?send or staple}; cd "${2:?folder}"
case $WHAT in
  send)
    P8=$(mktemp "${TMPDIR:-/tmp}/lw-notary.XXXXXX"); trap 'rm -f "$P8"' EXIT
    printf '%s' "$APPLE_API_KEY" > "$P8"; unset APPLE_API_KEY
    for f in engine-*.zip LazyWhale-*.dmg; do
      [[ -f $f ]] || { echo "$f is missing"; exit 1; }
      sum=$(shasum -a 256 "$f" | cut -d' ' -f1)
      # A number that belongs to another build of the same name does not count.
      if [[ -f $f.submission && $(cut -d' ' -f2 "$f.submission") = "$sum" ]]; then echo "$f: sent before"; continue; fi
      id=$(xcrun notarytool submit "$f" --key "$P8" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --output-format json | plutil -extract id raw -o - -); [[ -n $id ]]
      echo "$id $sum ${GITHUB_SHA:-}" > "$f.submission"; echo "$f: sent as $id"
    done ;;
  staple)
    for f in LazyWhale-*.dmg; do
      xcrun stapler staple "$f"; xcrun stapler validate "$f"
      spctl --assess --type open --context context:primary-signature --verbose "$f"
    done
    rm -f engine-*.zip ;;
  *) echo "send or staple, not $WHAT"; exit 1 ;;
esac
