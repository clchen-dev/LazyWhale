#!/bin/bash
# Has Apple check signed builds (notarization), so macOS opens them without "Open Anyway".
#   scripts/mac-notarize.sh <folder>      the .dmg and engine .zip files scripts/mac-app.sh made with LAZYWHALE_SIGN_ID
# Needs APPLE_API_KEY_FILE (the .p8), APPLE_API_KEY_ID and APPLE_API_ISSUER.
# Each file's submission number is kept beside it (<file>.submission). Run again after a timeout, it asks about the same
# submission and sends nothing twice. Only "Accepted" for every file ends well; the zips are then removed.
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
  echo "$id $sum" > "$f.submission"; echo "$f: sent as $id"
done
bad=0
for f in "${files[@]}"; do
  id=$(cut -d' ' -f1 "$f.submission")
  said=$(notary wait "$id" --timeout "$WAIT" | field status) || said="no answer yet"
  echo "$f: $said"
  [[ $said = Accepted ]] && continue
  bad=1; [[ $said = "no answer yet" || $said = "In Progress" ]] || notary log "$id" || true
done
[[ $bad = 0 ]] || { echo "Not every file is accepted: nothing may be published."; exit 1; }
for f in LazyWhale-*.dmg; do
  xcrun stapler staple "$f"; xcrun stapler validate "$f"
  spctl --assess --type open --context context:primary-signature --verbose "$f"
done
rm -f engine-*.zip ./*.submission
