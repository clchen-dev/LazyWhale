#!/bin/bash
# The checks that run on GitHub (.github/workflows/_test.yml), on Linux, where more jobs may run at once than on its Macs:
# for "/ci" on a pull request (ci.yml) and for every release (release.yml).
#   scripts/ci.sh                    all three, one after the other
#   scripts/ci.sh types|page|tests   one of them: typecheck, page build, tests (several at once)
# The tests below need a Mac (its tmux, processes, Keychain or sandbox) or a real pull request (follow): run them with
# scripts/test.mjs on your own.
set -euo pipefail
cd "$(dirname "$0")/../app"
MAC_ONLY='accountroute,blank,executors,feedback,follow,inuse,jiravia,keychainfile,macrelease,ownership,quit,sentonce,stopnow,straytmux,talkexport,termcopy,voicedict'

types() { npm run typecheck; }
page() { npm run build; }
tests() {
  # Some tests make commits.
  export GIT_AUTHOR_NAME=ci GIT_AUTHOR_EMAIL=ci@example.com GIT_COMMITTER_NAME=ci GIT_COMMITTER_EMAIL=ci@example.com
  node ../scripts/test.mjs --all --except "$MAC_ONLY"
}
case ${1:-all} in
  types|page|tests) "$1" ;;
  all) types; page; tests ;;
  *) echo "types, page or tests, not $1"; exit 1 ;;
esac
