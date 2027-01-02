#!/bin/bash
# Looks into a finished disk image and checks every program in it, also those in the packed engine, before Apple or
# anybody else gets it.
#   scripts/mac-verify.sh <LazyWhale-….dmg>                        whole, the right version and chip, hardened runtime
#   TEAM=ABCDE12345 scripts/mac-verify.sh <LazyWhale-….dmg>        also: signed by that Apple team, with Apple's time
#   NOTARIZED=1 TEAM=… scripts/mac-verify.sh <LazyWhale-….dmg>     also: Apple's ticket is on it and macOS opens it
# It starts nothing of what is inside. Every problem is listed, and any of them ends it with 1.
set -euo pipefail
DMG=${1:?disk image} TEAM=${TEAM:-} NOTARIZED=${NOTARIZED:-}
name=$(basename "$DMG" .dmg)
[[ $name =~ ^LazyWhale-([0-9]{8}\.[1-9][0-9]*)-macos-(arm64|x64)$ ]] || { echo "$name: not a name of a release"; exit 1; }
VERSION=${BASH_REMATCH[1]} CHIP=${BASH_REMATCH[2]}; [[ $CHIP = x64 ]] && CHIP=x86_64
W=$(mktemp -d "${TMPDIR:-/tmp}/lw-verify.XXXXXX"); M=$W/image
trap 'hdiutil detach "$M" -quiet 2>/dev/null || hdiutil detach "$M" -force -quiet 2>/dev/null || true; rm -rf "$W"' EXIT
bad=0; no() { echo "✗ $*"; bad=1; }

program() { # <file> <what to call it>
  local said; codesign --verify --strict "$1" 2>/dev/null || { no "$2: its signature does not hold"; return; }
  said=$(codesign -dvvv "$1" 2>&1)
  grep -q 'flags=.*runtime' <<< "$said" || no "$2: not under the hardened runtime"
  lipo -archs "$1" | grep -qw "$CHIP" || no "$2: not for $CHIP"
  ! codesign -d --entitlements :- "$1" 2>/dev/null | grep -q get-task-allow || no "$2: open to debuggers (get-task-allow)"
  [[ -n $TEAM ]] || return 0
  grep -q '^Authority=Developer ID Application: ' <<< "$said" || no "$2: not signed with a Developer ID"
  grep -qx "TeamIdentifier=$TEAM" <<< "$said" || no "$2: not signed by the team $TEAM"
  grep -q '^Timestamp=' <<< "$said" || no "$2: no time from Apple in the signature"
}

mkdir "$M"; hdiutil attach "$DMG" -nobrowse -readonly -noautoopen -mountpoint "$M" -quiet
A=$M/LazyWhale.app
codesign --verify --deep --strict "$A" || no "LazyWhale.app: its signature does not hold"
[[ $(plutil -extract CFBundleIdentifier raw "$A/Contents/Info.plist") = local.lazywhale.mac ]] || no "LazyWhale.app: another app's identifier"
[[ $(plutil -extract CFBundleShortVersionString raw "$A/Contents/Info.plist") = "$VERSION" ]] || no "LazyWhale.app: not version $VERSION"
mkdir "$W/engine"; tar -xf "$A/Contents/Resources/engine.txz" -C "$W/engine"
[[ $(cat "$W/engine/lazywhale/app/VERSION") = "$VERSION" ]] || no "the engine: not version $VERSION"
n=0
while IFS= read -r -d '' f; do
  [[ $(file -b "$f") = *Mach-O* ]] || continue
  n=$((n + 1)); program "$f" "${f#"$W/"}"
done < <(find "$A/Contents" "$W/engine" -type f \( -perm -u+x -o -name '*.node' -o -name '*.dylib' \) -print0)
[[ $n -gt 3 ]] || no "only $n programs found: this check looks in the wrong place"
if [[ -n $TEAM ]]; then
  said=$(codesign -dvvv "$DMG" 2>&1) || no "$name.dmg: not signed"
  grep -qx "TeamIdentifier=$TEAM" <<< "$said" || no "$name.dmg: not signed by the team $TEAM"
  grep -q '^Timestamp=' <<< "$said" || no "$name.dmg: no time from Apple in the signature"
  # Apple's own list of what its check would refuse (macOS 14 and newer have it). Before Apple's check it always says that
  # Gatekeeper rejects the app, with no reason: that one is left out. So is the scanner for malware failing by itself, as
  # it does on GitHub's machines: what it finds, and a certificate taken back, have words of their own. Apple scans anyway.
  if [[ -z $NOTARIZED ]] && command -v syspolicy_check > /dev/null && ! syspolicy_check notary-submission "$A" --json > "$W/policy" 2> /dev/null; then
    for ((i = 0; ; i++)); do
      long=$(plutil -extract "output.$i.SyspolicyCheckLongError" raw "$W/policy" 2> /dev/null) || break
      case $long in
        "Gatekeeper rejected this file."*) ;;
        "One or more files in your application triggered an Xprotect error."*) echo "$name: this Mac's scanner for malware did not work, so only Apple's own will look" ;;
        *) no "Apple's check of the app would fail: $long" ;;
      esac
    done
    [[ $i -gt 0 ]] || no "Apple's check of the app failed without saying why"
    [[ $bad = 0 ]] || cat "$W/policy"
  fi
fi
if [[ -n $NOTARIZED ]]; then
  xcrun stapler validate "$DMG" > /dev/null || no "$name.dmg: no ticket from Apple on it"
  spctl --assess --type open --context context:primary-signature "$DMG" || no "$name.dmg: macOS would not open it"
  spctl --assess --type execute "$A" || no "LazyWhale.app: macOS would not open it"
fi
[[ $bad = 0 ]] || exit 1
echo "$name: $n programs checked${TEAM:+, all signed by $TEAM}${NOTARIZED:+, accepted by Apple}"
echo "$(shasum -a 256 "$DMG" | cut -d' ' -f1)  $name.dmg"
