#!/bin/bash
# Makes the speech recognizer that comes with LazyWhale, so voice input works at once: TinyASR with its Chinese and English
# model, 52 MB on disk. The Mac app has it inside (scripts/mac-app.sh); for LazyWhale from source, run it once. Needs Rust and
# Xcode's command line tools.
#   scripts/voice-small.sh [<folder>]      by default plugins/voice/small/built, where LazyWhale looks for it
# Everything it takes from outside has a fixed version and checksum.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:-$ROOT/plugins/voice/small/built}
CODE=1aeee83863b9fd795a8b994965d379735dfdab67 MODELS=92e3cd22052e233b2eec70f91f5fafb6ceda338b
export MACOSX_DEPLOYMENT_TARGET=${MACOSX_DEPLOYMENT_TARGET:-13.0}
command -v cargo > /dev/null || { echo "It needs Rust: https://rustup.rs"; exit 1; }
W=$(mktemp -d "${TMPDIR:-/tmp}/lazywhale-small.XXXXXX"); trap 'rm -rf "$W"' EXIT
get() { # <url> <sha256> <name>
  curl -fsSL --retry 3 --proto '=https' -o "$W/$3" "$1"
  echo "$2  $W/$3" | shasum -a 256 -c - > /dev/null || { echo "$1 is not the file it should be"; exit 1; }
}
HF=https://huggingface.co/TelegramMessenger/TinyASR/resolve/$MODELS/models
get "https://codeload.github.com/dkaraush/tinyasr/tar.gz/$CODE" a02c75c4f4c7cc19eb084384a32631127dc2031b99125ac0419210f484fd363c code.tgz & a=$!
get "$HF/zh.tzf.gz" 533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59 zh.tzf.gz & b=$!
get "$HF/silero_vad.onnx.gz" 4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13 vad.onnx.gz & c=$!
wait $a; wait $b; wait $c
mkdir "$W/code" "$W/built"; tar -xzf "$W/code.tgz" -C "$W/code" --strip-components 1
# It has no packages of its own to fetch: a build that wants some is not the code this was checked with.
(cd "$W/code" && CARGO_TARGET_DIR=$W/target cargo build --quiet --release --offline --features c-api)
cc -O2 -Wall -I "$W/code/include" "$ROOT/plugins/voice/small/hear.c" "$W/target/release/libtinyasr.a" -o "$W/built/hear"
strip "$W/built/hear"
if otool -L "$W/built/hear" | tail -n +2 | grep -v '^[[:space:]]*/usr/lib/'; then echo "the recognizer needs something macOS does not have"; exit 1; fi
gunzip -c "$W/zh.tzf.gz" > "$W/built/zh.tzf"; gunzip -c "$W/vad.onnx.gz" > "$W/built/vad.onnx"
{ echo "TinyASR (github.com/dkaraush/tinyasr) and its model zh.tzf, trained mostly on YODAS (ESPnet, CC BY 3.0):"; cat "$W/code/LICENSE"
  echo; echo "vad.onnx: Silero VAD (github.com/snakers4/silero-vad), MIT License, Copyright (c) 2020-present Silero Team"; } > "$W/built/LICENSE"
# A sentence of macOS' own voice, where there is one.
if say -o "$W/try.wav" --data-format=LEI16@16000 'Good morning. Please open the next page.' 2> /dev/null; then
  plain=$(afconvert -f WAVE -d LEI16@16000 -c 1 "$W/try.wav" "$W/plain.wav" && "$W/built/hear" "$W/built/zh.tzf" "$W/built/vad.onnx" zh-Hans '' "$W/plain.wav")
  grep -qi '"text":' <<< "$plain" || { echo "the recognizer heard nothing"; exit 1; }
fi
rm -rf "$OUT"; mkdir -p "$(dirname "$OUT")"; mv "$W/built" "$OUT"
echo "Ready: $OUT"
