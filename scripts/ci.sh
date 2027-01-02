#!/bin/bash
# What GitHub runs for "/ci" on a pull request, before it is merged (.github/workflows/checks.yml), on Linux, where
# more jobs may run at once than on its Macs: typecheck, page build, and the tests, several at once.
# The tests below need a Mac (its tmux, processes, Keychain or sandbox) or a real pull request (follow): run them with
# scripts/test.mjs on your own.
set -uo pipefail
cd "$(dirname "$0")/../app" || exit 1
MAC_ONLY='accountroute,blank,executors,feedback,follow,inuse,jiravia,keychainfile,macrelease,ownership,quit,sentonce,stopnow,straytmux,talkexport,termcopy,voicedict'

# Some tests make commits.
export GIT_AUTHOR_NAME=ci GIT_AUTHOR_EMAIL=ci@example.com GIT_COMMITTER_NAME=ci GIT_COMMITTER_EMAIL=ci@example.com
npm run typecheck && npm run build || exit 1
exec node ../scripts/test.mjs --all --except "$MAC_ONLY"
