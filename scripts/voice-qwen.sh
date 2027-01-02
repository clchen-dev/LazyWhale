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
SMALL_SUMS="1b76b3b6c655fc54595da025f7a96474ad9fa86363303fbdd61a7d8483ccfaf7  config.json
1da527824d81e07118facff437e03f2e24a23311e3bdeb2368973fe77e5f275c  generation_config.json
45e120a4eda2c20c5d7f2ea9354e63536bf35e27aa573fb7cdf78017b378770d  preprocessor_config.json
4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c  tokenizer_config.json
75a8cfca24f00de72d796fbfed6858fc9614ef3dabd8696684cc3bc03a9c58ff  chat_template.json
ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910  vocab.json
8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5  merges.txt
0a5d0ec11188602242ff81a9969883d0fdeb98cd5d85cd1413089d897c201af5  model.safetensors.index.json"
UV_URL=https://github.com/astral-sh/uv/releases/download/0.14.0/uv-aarch64-apple-darwin.tar.gz
UV_SHA256=9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1
REQUIREMENTS=$ROOT/plugins/voice/src/qwen-requirements.txt

# An address of this Mac is a test's (plugins/voice/test/voiceinstall.mts); everything else is https, also where it is sent on to.
case "$MODEL_URL" in http://127.0.0.1:*) ONLY_HTTPS= ;; *) ONLY_HTTPS="--proto =https" ;; esac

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
fetch() { curl -fsSL $ONLY_HTTPS --connect-timeout 30 --speed-limit 1000 --speed-time 60 "$@"; }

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
  for f in $(echo "$SMALL_SUMS" | cut -d' ' -f3); do get -o "$PART/$f" "$MODEL_URL/$f"; done
  (cd "$PART" && echo "$SMALL_SUMS" | shasum -a 256 -c --status) || { rm -rf "$PART"; die "The model's settings did not have the expected checksums, so they were removed; run this again"; }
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
