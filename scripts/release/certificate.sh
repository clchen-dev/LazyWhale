#!/bin/bash
# Puts the Developer ID certificate where codesign finds it, on one of GitHub's Macs: a keychain of its own, gone with the
# machine. Needs CERTIFICATE (the .p12 in base64) and CERTIFICATE_PASSWORD. Never for your own Mac.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true ]] || { echo "only for GitHub's Macs"; exit 1; }
K=$RUNNER_TEMP/sign.keychain-db P12=$RUNNER_TEMP/sign.p12 PASS=$(openssl rand -hex 16)
trap 'rm -f "$P12"' EXIT
(umask 077; base64 -d <<< "$CERTIFICATE" > "$P12")
security create-keychain -p "$PASS" "$K"; security set-keychain-settings -lut 3600 "$K"; security unlock-keychain -p "$PASS" "$K"
security import "$P12" -k "$K" -P "$CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$PASS" "$K" > /dev/null
security list-keychains -d user -s "$K" login.keychain-db
