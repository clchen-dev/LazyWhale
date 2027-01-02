#!/bin/bash
# Installs the default speech recognizer of voice input, Qwen3-ASR (docs/INSTALL.md step 7): a Python environment of its
# own and the model, about 2.7 GB, all in LazyWhale's data folder. LazyWhale runs this by itself the first time you record; run it
# by hand to have the model ready before that. Apple silicon only. Safe to run again: it fetches only what is missing.
# To remove it, pick Whisper in Settings (or LazyWhale downloads it again), then delete the folders it names at the end.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DATA=${LAZYWHALE_DATA:-$HOME/.local/state/lazywhale}
ENV_DIR=$DATA/voice-qwen
UV_DIR=$DATA/voice-qwen-uv
MODEL_DIR=$DATA/models/Qwen3-ASR-1.7B-8bit
PART=$MODEL_DIR.part
# Another model or revision needs a folder name of its own: an installed folder is not looked into again.
MODEL_URL=https://huggingface.co/mlx-community/Qwen3-ASR-1.7B-8bit/resolve/a8379a2e2f9e313c9292cdf1af4055ab56d50d55
SHA256=bf304b009cc7eca79283056f787b44c952d24ac22cec787b39732bba3c23c13c
SIZE=2463307541
SMALL_FILES="config.json generation_config.json preprocessor_config.json tokenizer_config.json chat_template.json vocab.json merges.txt model.safetensors.index.json"
UV_URL=https://github.com/astral-sh/uv/releases/download/0.14.0/uv-aarch64-apple-darwin.tar.gz
UV_SHA256=9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1
REQUIREMENTS=$ROOT/plugins/voice/src/qwen-requirements.txt

die() { echo "$1" >&2; exit 1; }
sum() { shasum -a 256 "$1" | cut -d' ' -f1; }
size() { stat -f %z "$1" 2>/dev/null || echo 0; }
# One download: it gives up when it cannot connect, or when nearly nothing arrives for a minute, and is tried 4 times.
# Not curl's own --retry: that throws away what the failed try had fetched, also with -C -.
get() {
  local try
  for try in 1 2 3; do
    if fetch "$@"; then return 0; fi
    sleep 2
  done
  fetch "$@"
}
fetch() { curl -fsSL --connect-timeout 30 --speed-limit 1000 --speed-time 60 "$@"; }

[ "$(uname -m)" = arm64 ] || die "Qwen3-ASR runs on Apple silicon only"
mkdir -p "$DATA/models"

# One install at a time: a second one waits for the first, then finds everything there. The system drops the lock when
# its process ends, however it ends.
LOCK=$DATA/voice-qwen.lock
if [ -z "${LAZYWHALE_QWEN_LOCKED:-}" ]; then
  export LAZYWHALE_QWEN_LOCKED=1
  rc=0; /usr/bin/lockf -k -s -t 0 "$LOCK" /bin/bash "$ROOT/scripts/voice-qwen.sh" || rc=$?
  [ "$rc" = 75 ] || exit "$rc"
  echo "Another install of it is running; waiting for it…"
  exec /usr/bin/lockf -k "$LOCK" /bin/bash "$ROOT/scripts/voice-qwen.sh"
fi

building=
finish() { if [ -n "$building" ]; then rm -rf "$ENV_DIR"; fi; }
trap finish EXIT
trap 'exit 143' TERM INT

good() { [ -f "$MODEL_DIR/config.json" ] && [ -f "$MODEL_DIR/model.safetensors" ] && [ "$(sum "$MODEL_DIR/model.safetensors")" = "$SHA256" ]; }
have=; if good; then have=1; fi
if [ -z "$have" ] && [ "$(df -Pk "$DATA" | awk 'NR==2 {print int($4 / 1048576)}')" -lt 5 ]; then die "Not enough free disk space: it needs 5 GB while it installs"; fi

# LazyWhale reads this file (qwen.ts): an environment made from other packages, or only half made, does not count as installed.
STAMP=$ENV_DIR/lazywhale-packages
WANT=$(sum "$REQUIREMENTS")
if [ ! -x "$ENV_DIR/bin/python3" ] || [ "$(cat "$STAMP" 2>/dev/null || cat "$ENV_DIR/moss-packages" 2>/dev/null)" != "$WANT" ]; then   # moss-packages: its older name
  # uv makes the environment. A Mac without it gets a fixed, checked version, kept in LazyWhale's data folder.
  UV=$(command -v uv || true)
  if [ -z "$UV" ]; then
    UV=$UV_DIR/uv
    export UV_CACHE_DIR=$UV_DIR/cache UV_PYTHON_INSTALL_DIR=$UV_DIR/python
    if [ ! -x "$UV" ]; then
      mkdir -p "$UV_DIR"
      get -o "$UV_DIR/uv.tar.gz" "$UV_URL"
      [ "$(sum "$UV_DIR/uv.tar.gz")" = "$UV_SHA256" ] || die "The uv download does not have the expected checksum"
      tar -xzf "$UV_DIR/uv.tar.gz" -C "$UV_DIR" --strip-components 1
      rm -f "$UV_DIR/uv.tar.gz"
    fi
  fi
  building=1
  rm -rf "$ENV_DIR"
  "$UV" venv --quiet --python 3.12 "$ENV_DIR"
  "$UV" pip install --quiet --require-hashes --only-binary :all: --python "$ENV_DIR/bin/python3" -r "$REQUIREMENTS"
  echo "$WANT" > "$STAMP"
  building=
  rm -rf "$UV_DIR/cache"
fi

if [ -z "$have" ]; then
  echo "Downloading the model (2.3 GB)…"
  # Into a folder beside it first, so a download that stops half-way never looks installed; the next run goes on from
  # where it stopped.
  mkdir -p "$PART"
  for f in $SMALL_FILES; do get -o "$PART/$f" "$MODEL_URL/$f"; done
  BIG=$PART/model.safetensors
  # A complete file is not asked for again: the server refuses to go on after its end.
  if [ "$(size "$BIG")" -lt "$SIZE" ]; then get -C - -o "$BIG" "$MODEL_URL/model.safetensors"; fi
  # A bad file is removed, or every later run would fail on it.
  [ "$(sum "$BIG")" = "$SHA256" ] || { rm -rf "$PART"; die "The model file did not have the expected checksum, so it was removed; run this again"; }
  rm -rf "$MODEL_DIR"
  mv "$PART" "$MODEL_DIR"
fi
echo "Ready: $ENV_DIR and $MODEL_DIR"
if [ -d "$UV_DIR" ]; then echo "Its own uv and Python: $UV_DIR"; fi
