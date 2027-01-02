#!/bin/bash
# Publishes the disk images in <folder> as the test version $VERSION (a pre-release), signed for the updater.
# Needs GH_TOKEN, GH_REPO, GITHUB_SHA and UPDATE_SIGNING_KEY; APPLE is set when Apple checked the files.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=${1:?folder}
# Run again after the release went out: nothing is published twice, and a number another build took is left alone.
if HAS=$(gh release view "v$VERSION" --json isDraft,targetCommitish --jq '"\(.isDraft) \(.targetCommitish)"' 2>/dev/null); then
  [[ $HAS != "false $GITHUB_SHA" ]] || { echo "v$VERSION is out already"; exit 0; }
  [[ $HAS == "true $GITHUB_SHA" ]] || { echo "::error::v$VERSION belongs to another build. Run the workflow again from the start: it takes the next number."; exit 1; }
  gh release delete "v$VERSION" --yes   # a draft this build left half done
fi
# An installed app reads this release from GitHub and updates itself from the same .dmg, if the line signed here says so
# (app/mac/src/main.rs).
SIGNED=$(node scripts/sign-release.mjs sign "$VERSION" "$OUT"); unset UPDATE_SIGNING_KEY
NOTES=$(mktemp); trap 'rm -f "$NOTES"' EXIT
cat > "$NOTES" <<'TEXT'
**Install:** download the `.dmg` for your Mac, open it and drag LazyWhale onto Applications. Needs macOS 13.5 or newer.

- `macos-arm64`: Apple chip (M1 and newer)
- `macos-x64`: Intel
TEXT
[[ -n ${APPLE:-} ]] || cat >> "$NOTES" <<'TEXT'

**The first time you open it,** macOS says it cannot check the app, because it is not signed with an Apple developer account. Close that message, then press **Open Anyway** in System Settings → Privacy & Security.
TEXT
{ printf '\n**SHA-256,** to check a download (`shasum -a 256 <file>`):\n\n```\n'; (cd "$OUT" && shasum -a 256 ./*.dmg | sed 's|\./||'); echo '```'; } >> "$NOTES"
printf '\nGitHub adds the "Source code" files to every release; the app does not need them.\n\n%s\n' "$SIGNED" >> "$NOTES"
# A draft first: installed apps never see half a release.
gh release create "v$VERSION" --draft --target "$GITHUB_SHA" --prerelease --title "LazyWhale $VERSION" --notes-file "$NOTES" "$OUT"/*.dmg
gh release edit "v$VERSION" --draft=false --prerelease --latest=false
