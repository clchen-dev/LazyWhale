#!/bin/bash
# Makes the test version $VERSION the stable one, with the same files. Needs GH_TOKEN and GH_REPO.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $VERSION =~ ^[0-9]{8}\.[1-9][0-9]*$ ]] || { echo "::error::A version is the day and a number, such as 20270101.1"; exit 1; }
KIND=$(gh release view "v$VERSION" --json isDraft,isPrerelease --jq 'if .isDraft then "draft" elif .isPrerelease then "test" else "stable" end')
[[ $KIND == test ]] || { echo "::error::$VERSION is not a test version (it is: $KIND)"; exit 1; }
# Installed apps never go back to an older version, so an older one would reach only new people.
NOW=$(gh release list --exclude-drafts --exclude-pre-releases --limit 100 --json tagName --jq '.[].tagName | select(test("^v[0-9]{8}[.][0-9]+$")) | ltrimstr("v")' | sort -V | tail -1)
[[ -z $NOW || $(printf '%s\n' "$NOW" "$VERSION" | sort -V | tail -1) == "$VERSION" ]] || { echo "::error::$NOW, the stable version now, is newer than $VERSION"; exit 1; }
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
gh release download "v$VERSION" --pattern '*.dmg' --dir "$W/out"
gh release view "v$VERSION" --json body --jq .body > "$W/notes.md"
node scripts/sign-release.mjs check "$VERSION" "$W/out" "$W/notes.md"
gh release edit "v$VERSION" --prerelease=false --latest
