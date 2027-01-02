#!/bin/bash
# Installs X-ASR, the middle one of voice input's recognizers: its model for Chinese and English (136 MB) and sherpa-onnx, the
# program that runs it (30 MB), into LazyWhale's data folder. LazyWhale runs this when you pick it in Settings → Voice input. Safe to run
# again: it goes on from where it stopped, and fetches nothing when all is there. To remove it, pick another one in Settings,
# then delete the folder it names at the end.
set -euo pipefail
DATA=${LAZYWHALE_DATA:-$HOME/.local/state/lazywhale}
DIR=$DATA/models/x-asr-zh-en PART=$DATA/models/x-asr-zh-en.part
BASE_URL=https://github.com/k2-fsa/sherpa-onnx/releases/download
MODEL=sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03
MODEL_SUM=5d02c36d7b44e886b7c8f0d8e051f8713acab96c264bb6ef9e718be39a6a2224
case $(uname -m) in
  arm64) CHIP=arm64 PROGRAM_SUM=3cc8adbcccd438e6246c830ad27dff1bae7606fe83353a0af513b4c920dda824 ;;
  *) CHIP=x64 PROGRAM_SUM=d91a4de138514c454adc7f5c684358e1a8d32b6478ea0ac53529b3ff0e72598c ;;
esac
PROGRAM=sherpa-onnx-v2.0.4-osx-$CHIP-shared-no-tts
# An address of this Mac is a test's (plugins/voice/test/voicexasr.mts); everything else is https, also where it is sent on to.
case "$BASE_URL" in http://127.0.0.1:*) ONLY_HTTPS= ;; *) ONLY_HTTPS="--proto =https" ;; esac

if [ -f "$DIR/tokens.txt" ]; then echo "Ready: $DIR"; exit 0; fi
[ "$(uname -s)" = Darwin ] || { echo "It runs on a Mac only" >&2; exit 1; }
mkdir -p "$PART"
# One install at a time: a second one waits for the first, then finds everything there.
if [ -z "${LAZYWHALE_XASR_LOCKED:-}" ]; then LAZYWHALE_XASR_LOCKED=1 exec /usr/bin/lockf -k "$DATA/models/x-asr.lock" /bin/bash "$0"; fi
[ "$(df -Pk "$DATA" | awk 'NR==2 {print int($4 / 1048576)}')" -ge 1 ] || { echo "Not enough free disk space: it needs 1 GB while it installs" >&2; exit 1; }

good() { echo "$2  $PART/$1" | shasum -a 256 -c --status 2> /dev/null; }
get() { # <file> <release> <checksum> : goes on from what is there, up to 4 times
  local try
  for try in 1 2 3 4; do
    if good "$1" "$3"; then return 0; fi
    # shellcheck disable=SC2086
    if curl -fsSL $ONLY_HTTPS --connect-timeout 30 --speed-limit 1000 --speed-time 60 -C - -o "$PART/$1" "$BASE_URL/$2/$1"; then
      if good "$1" "$3"; then return 0; fi
      rm -f "$PART/$1"; echo "$1 did not have the expected checksum, so it was removed; run this again" >&2; exit 1
    fi
    sleep 2
  done
  echo "$1 could not be downloaded; the next run goes on from here" >&2; exit 1
}
get "$PROGRAM.tar.bz2" v2.0.4 "$PROGRAM_SUM"
get "$MODEL.tar.bz2" asr-models "$MODEL_SUM"

NEW=$PART/new; rm -rf "$NEW"; mkdir -p "$NEW/bin" "$NEW/lib" "$PART/model"
tar -xjf "$PART/$PROGRAM.tar.bz2" -C "$NEW" --strip-components 1 "$PROGRAM/bin/sherpa-onnx-offline" "$PROGRAM/lib/libonnxruntime.dylib"
tar -xjf "$PART/$MODEL.tar.bz2" -C "$PART/model" --strip-components 1
mv "$PART/model/encoder-epoch-99-avg-1.int8.onnx" "$NEW/encoder.onnx"; mv "$PART/model/decoder-epoch-99-avg-1.onnx" "$NEW/decoder.onnx"
mv "$PART/model/joiner-epoch-99-avg-1.int8.onnx" "$NEW/joiner.onnx"; mv "$PART/model/tokens.txt" "$NEW/tokens.txt"
rm -rf "$DIR"; mv "$NEW" "$DIR"; rm -rf "$PART"
echo "Ready: $DIR"
