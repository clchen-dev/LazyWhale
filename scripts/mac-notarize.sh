#!/bin/bash
# Has Apple check signed builds (notarization), so macOS opens them without "Open Anyway".
#   scripts/mac-notarize.sh <folder>      the .dmg and engine .zip files scripts/mac-app.sh made with LAZYWHALE_SIGN_ID
# Needs APPLE_API_KEY_FILE (the .p8), APPLE_API_KEY_ID and APPLE_API_ISSUER.
# Each file's submission is kept beside it (<file>.submission: its number, the file's SHA-256, the commit). Run again after a
# timeout, it asks about the same submission and sends nothing twice.
# Ends with 0 when Apple accepted every file (the zips are then removed), with 75 when Apple has not answered yet (run it
# again later), with 1 when Apple refused one. Apple's log of each file is printed: it can hold warnings on a yes, too.
set -euo pipefail
cd "${1:?folder}"
WAIT=${APPLE_WAIT:-40m}
notary() { xcrun notarytool "$@" --key "$APPLE_API_KEY_FILE" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --output-format json; }
field() { plutil -extract "$1" raw -o - -; }
files=(engine-*.zip LazyWhale-*.dmg)
for f in "${files[@]}"; do
  [[ -f $f ]] || { echo "$f is missing"; exit 1; }
  sum=$(shasum -a 256 "$f" | cut -d' ' -f1)
  # A number that belongs to another build of the same name is not asked about.
  if [[ -f $f.submission && $(cut -d' ' -f2 "$f.submission") = "$sum" ]]; then echo "$f: sent before"; continue; fi
  id=$(notary submit "$f" | field id); [[ -n $id ]]
  echo "$id $sum ${GITHUB_SHA:-}" > "$f.submission"; echo "$f: sent as $id"
done
refused=0 waiting=0
for f in "${files[@]}"; do
  id=$(cut -d' ' -f1 "$f.submission")
  said=$(notary wait "$id" --timeout "$WAIT" | field status) || said="In Progress"
  echo "$f: $said"
  case $said in
    "In Progress") waiting=1; continue ;;
    Accepted) ;;
    *) refused=1 ;;
  esac
  xcrun notarytool log "$id" --key "$APPLE_API_KEY_FILE" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" || echo "$f: Apple's log could not be read"
done
[[ $refused = 0 ]] || { echo "Apple refused a file: nothing may be published."; exit 1; }
[[ $waiting = 0 ]] || { echo "Apple has not answered for every file yet. Run this again later: it asks about the same files."; exit 75; }
for f in LazyWhale-*.dmg; do
  xcrun stapler staple "$f"; xcrun stapler validate "$f"
  spctl --assess --type open --context context:primary-signature --verbose "$f"
done
rm -f engine-*.zip ./*.submission
