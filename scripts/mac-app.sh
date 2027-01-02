#!/bin/bash
# Builds the Mac app for the kind of Mac this runs on (Apple or Intel chip).
#   scripts/mac-app.sh <version> <out folder>      e.g. scripts/mac-app.sh 20270101.1 out
# Needs app/ installed (npm ci) and built (npm run build), Node 24, Rust and Xcode's command line tools. Leaves in <out>:
#   LazyWhale-<version>-macos-<arch>.dmg   the app, with the engine inside; an installed app updates itself from it too
# A version is the day and which release of that day: 20270101.1, 20270101.2, …
# The engine is LazyWhale with its own Node, tmux and ripgrep, so the Mac needs none of them. Everything it takes from outside has a
# fixed version and checksum below.
# LAZYWHALE_SIGN_ID="Developer ID Application: … (TEAM)" signs everything for Apple's check (scripts/release/notarize.sh).
# Without it the app is signed "ad hoc" (no Apple account), and macOS asks at the first opening. Both run under macOS'
# hardened runtime, so what it forbids shows in every build.
set -euo pipefail
VERSION=${1:?version} OUT=${2:?out folder}
[[ $VERSION =~ ^[0-9]{8}\.[1-9][0-9]*$ ]] || { echo "A version is the day and a number, such as 20270101.1"; exit 64; }
ROOT=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
export MACOSX_DEPLOYMENT_TARGET=13.0
NODE_V=24.24.0 LIBEVENT_V=2.1.13 UTF8PROC_V=2.12.0 JEMALLOC_V=5.4.0 TMUX_V=3.8b RG_V=16.0.0 TAURI_V=2.13.1
case $(uname -m) in
  arm64) ARCH=arm64 OTHER=x64 NODE_SUM=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14
    RG=aarch64 RG_SUM=5a145656d5067144001bfce6648767fd3254599aa736f1ffdb7fb907760b8ca1 ;;
  x86_64) ARCH=x64 OTHER=arm64 NODE_SUM=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272
    RG=x86_64 RG_SUM=aa9183b0e0bfac03c5818895ad18b75001c402d230063898abfe5a58cd413caa ;;
  *) echo "unknown chip"; exit 1 ;;
esac
TMPDIR=${TMPDIR:-/tmp}; W=$(mktemp -d "${TMPDIR%/}/lazywhale-mac.XXXXXX"); trap 'rm -rf "$W"' EXIT
E=$W/engine; mkdir -p "$E/bin" "$E/lib/node_modules" "$E/lazywhale/app" "$W/lib"
step() { echo; echo "== $*"; }
ID=${LAZYWHALE_SIGN_ID:--}
sign() { if [[ $ID = - ]]; then codesign -f -s - --options runtime "$@"; else codesign -f -s "$ID" --options runtime --timestamp "$@"; fi; }

fetch() { # <url> <sha256> : downloaded, checked, unpacked into $W/src/<name>
  local f=$W/${1##*/}
  curl -fsSL --retry 3 --proto '=https' -o "$f" "$1"
  echo "$2  $f" | shasum -a 256 -c - >/dev/null || { echo "$1 is not the file it should be"; exit 1; }
  mkdir -p "$W/src"; tar -xf "$f" -C "$W/src"
}

step "Node $NODE_V"
fetch "https://nodejs.org/dist/v$NODE_V/node-v$NODE_V-darwin-$ARCH.tar.gz" "$NODE_SUM"
N=$W/src/node-v$NODE_V-darwin-$ARCH
cp "$N/bin/node" "$E/bin/node"; strip -x "$E/bin/node" 2>/dev/null || true; sign --entitlements "$ROOT/app/mac/signing/node.plist" "$E/bin/node"
cp -R "$N/lib/node_modules/npm" "$E/lib/node_modules/npm"; rm -rf "$E/lib/node_modules/npm/"{docs,man}
ln -s ../lib/node_modules/npm/bin/npm-cli.js "$E/bin/npm"   # plugins add their own programs with it
cp "$N/LICENSE" "$E/bin/node.LICENSE"

step "tmux $TMUX_V"
fetch "https://github.com/libevent/libevent/releases/download/release-$LIBEVENT_V-stable/libevent-$LIBEVENT_V-stable.tar.gz" f7e9383b8c0baa81b687e5b5eecc01beefaf1b19b64151d95ed61647fe7a315c
fetch "https://github.com/JuliaStrings/utf8proc/releases/download/v$UTF8PROC_V/utf8proc-$UTF8PROC_V.tar.gz" a393fbef160835fb315bc3e91ba8d86f7a73a7cec9e6198b6c60b848b498bfeb
# tmux asks for it on macOS, whose own calloc does not always hand out zeroed memory.
# Linked in this way it must be told to register itself with macOS (-u _je_zone_register, below): without that, macOS hands
# out part of the memory and jemalloc is asked to free it, which ends tmux at its first session.
fetch "https://github.com/jemalloc/jemalloc/releases/download/$JEMALLOC_V/jemalloc-$JEMALLOC_V.tar.bz2" 200776fac271093e7c2f21edd6d62657ecd2be578d9328633f2a86bfa6ef4f1d
fetch "https://github.com/tmux/tmux/releases/download/$TMUX_V/tmux-$TMUX_V.tar.gz" 689bbbcd98b9c70fdca7b40227548ee4d55bf158899a29e9002bdbe011e10e88
# Its libraries go into the program itself; the rest is part of macOS. Nothing of Homebrew's is looked at.
export PKG_CONFIG=/usr/bin/false
set +e
(
  set -e
  cd "$W/src/libevent-$LIBEVENT_V-stable"
  ./configure --prefix="$W/lib" --disable-shared --disable-openssl --disable-samples --disable-libevent-regress
  make -j4 install
  make -C "$W/src/utf8proc-$UTF8PROC_V" prefix="$W/lib" libutf8proc.a
  mkdir -p "$W/lib/include"
  cp "$W/src/utf8proc-$UTF8PROC_V/libutf8proc.a" "$W/lib/lib/"; cp "$W/src/utf8proc-$UTF8PROC_V/utf8proc.h" "$W/lib/include/"
  cd "$W/src/jemalloc-$JEMALLOC_V"
  ./configure --prefix="$W/lib" --disable-shared --disable-cxx --disable-doc
  make -j4 build_lib_static && make install_include install_lib_static
  cd "$W/src/tmux-$TMUX_V"
  LIBEVENT_CORE_CFLAGS="-I$W/lib/include" LIBEVENT_CORE_LIBS="-L$W/lib/lib -levent_core" \
  LIBEVENT_CFLAGS="-I$W/lib/include" LIBEVENT_LIBS="-L$W/lib/lib -levent" \
  LIBNCURSES_CFLAGS=" " LIBNCURSES_LIBS="-lncurses" \
  LIBUTF8PROC_CFLAGS="-I$W/lib/include" LIBUTF8PROC_LIBS="-L$W/lib/lib -lutf8proc" \
  JEMALLOC_CFLAGS="-I$W/lib/include" JEMALLOC_LIBS="-L$W/lib/lib -ljemalloc -Wl,-u,_je_zone_register" \
  CPPFLAGS="-I$W/lib/include" LDFLAGS="-L$W/lib/lib" ./configure --enable-utf8proc --enable-jemalloc
  make -j4
) > "$W/tmux.log" 2>&1; rc=$?; set -e
[[ $rc = 0 ]] || { tail -40 "$W/tmux.log"; exit 1; }
cp "$W/src/tmux-$TMUX_V/tmux" "$E/bin/tmux"; strip "$E/bin/tmux"; sign "$E/bin/tmux"
for l in tmux-$TMUX_V/COPYING libevent-$LIBEVENT_V-stable/LICENSE utf8proc-$UTF8PROC_V/LICENSE.md jemalloc-$JEMALLOC_V/COPYING; do echo "--- $l"; cat "$W/src/$l"; done > "$E/bin/tmux.LICENSE"
if otool -L "$E/bin/tmux" | tail -n +2 | grep -v '^[[:space:]]*/usr/lib/'; then echo "tmux needs something macOS does not have"; exit 1; fi
"$E/bin/tmux" -V
"$ROOT/scripts/try-tmux.sh" "$E/bin/tmux"

# OpenCode searches files with it and would fetch it from GitHub at the first search, which its sandbox does not allow.
step "ripgrep $RG_V"
fetch "https://github.com/BurntSushi/ripgrep/releases/download/$RG_V/ripgrep-$RG_V-$RG-apple-darwin.tar.gz" "$RG_SUM"
R=$W/src/ripgrep-$RG_V-$RG-apple-darwin
cp "$R/rg" "$E/bin/rg"; sign "$E/bin/rg"; cp "$R/LICENSE-MIT" "$E/bin/rg.LICENSE"
if otool -L "$E/bin/rg" | tail -n +2 | grep -v '^[[:space:]]*/usr/lib/'; then echo "ripgrep needs something macOS does not have"; exit 1; fi
[[ $(printf 'a whale\n' | "$E/bin/rg" -o whale) = whale ]] || { echo "ripgrep does not search"; exit 1; }

step "LazyWhale $VERSION"
cd "$ROOT"
[[ -d app/web/dist && -d app/node_modules/tsx ]] || { echo "First: cd app && npm ci && npm run build"; exit 1; }
rsync -a --exclude node_modules --exclude .git --exclude .DS_Store --exclude '/app/web/src' --exclude '/app/*/test' --exclude '/app/packages/*/test' --exclude '/plugins/*/test' --exclude '/plugins/voice/small/built' --exclude '/app/mac' --exclude '/app/mobile' \
  app languages plugins scripts LICENSE README.md "$E/lazywhale/"
echo "$VERSION" > "$E/lazywhale/app/VERSION"
# The speech recognizer that is there from the start: 52 MB, made here from its source.
scripts/voice-small.sh "$E/lazywhale/plugins/voice/small/built"
# Only the packages needed at run time. tsx (it runs the TypeScript) is a development package by name, so it is added.
(cd app
 { npm ls --omit=dev --all --parseable 2>/dev/null || true; } | sed -n "s#^$ROOT/app/node_modules/#node_modules/#p"
 for p in tsx esbuild "@esbuild/darwin-$ARCH" get-tsconfig resolve-pkg-maps; do [[ ! -d node_modules/$p ]] || echo "node_modules/$p"; done
 find node_modules/@lazywhale node_modules/@ws -type l) | sort -u > "$W/packages"
while read -r p; do
  to=$E/lazywhale/app/$p; mkdir -p "$(dirname "$to")"
  if [[ -L app/$p ]]; then [[ -e $to ]] || cp -P "app/$p" "$to"; else mkdir -p "$to"; rsync -a --exclude node_modules "app/$p/" "$to/"; fi
done < "$W/packages"
ln -sfn ../app/node_modules "$E/lazywhale/plugins/node_modules"
find "$E/lazywhale/app/node_modules" \( -name 'win32*' -o -name 'linux*' -o -name "darwin-$OTHER*" \) -path '*prebuilds*' -prune -exec rm -rf {} +
# Every program and library the packages bring, or Apple refuses the whole.
find "$E/lazywhale" "$E/lib" -type f \( -perm -u+x -o -name '*.node' -o -name '*.dylib' \) -print0 | while IFS= read -r -d '' f; do
  [[ $(file -b "$f") != *Mach-O* ]] || sign "$f"
done
# It still starts once it is signed: without a recording it says how it is called.
rc=0; "$E/lazywhale/plugins/voice/small/built/hear" 2>/dev/null || rc=$?; [[ $rc = 64 ]] || { echo "the recognizer does not start ($rc)"; exit 1; }
du -sh "$E" | cut -f1; du -sm "$E"/lib/* "$E"/bin/node "$E"/lazywhale/* "$E"/lazywhale/app/* | sort -rn | head -8 | sed "s#$E/##"

step "The engine starts on a Mac with nothing else"
T=$W/try; mkdir -p "$T/home"; PORT=${LAZYWHALE_TRY_PORT:-8931}
env -i PATH="$E/bin:/usr/bin:/bin" HOME="$T/home" LANG=en_US.UTF-8 NODE_ENV=production LAZYWHALE_PORT="$PORT" LAZYWHALE_TMUX=lazywhale-try LAZYWHALE_OBSERVE=1 LAZYWHALE_DATA="$T/data" \
  "$E/bin/node" "$E/lazywhale/app/node_modules/tsx/dist/cli.mjs" "$E/lazywhale/app/server/src/index.ts" > "$T/log" 2>&1 & P=$!
ok=; for _ in {1..120}; do if curl -fs "http://localhost:$PORT/" 2>/dev/null | grep -q '<title>LazyWhale'; then ok=1; break; fi; kill -0 "$P" 2>/dev/null || break; sleep .5; done
kill "$P" 2>/dev/null || true; wait "$P" 2>/dev/null || true
[[ -n $ok ]] && ! grep -i 'cannot find\|ERR_MODULE' "$T/log" || { tail -30 "$T/log"; exit 1; }
echo ok
tar -C "$E" -cf - . | xz -6 -T0 > "$W/engine.txz"

step "The app"
cd "$ROOT/app/mac"
npx --yes "@tauri-apps/cli@$TAURI_V" build --bundles app --config "{\"version\":\"$VERSION.0\"}" -- --locked
TARGET=${CARGO_TARGET_DIR:-$ROOT/app/mac/target}
D=$W/dmg; A=$D/LazyWhale.app; mkdir -p "$D"
ditto "$TARGET/release/bundle/macos/LazyWhale.app" "$A"
cp "$W/engine.txz" "$A/Contents/Resources/engine.txz"
# Tauri wants three numbers; what macOS shows is the version itself.
# macOS' own question for the microphone, in Chinese on a Chinese Mac.
mkdir -p "$A/Contents/Resources/zh-Hans.lproj"; cp "$ROOT/app/mac/zh-Hans.strings" "$A/Contents/Resources/zh-Hans.lproj/InfoPlist.strings"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$A/Contents/Info.plist"
sign --entitlements "$ROOT/app/mac/signing/app.plist" "$A"; codesign --verify --deep --strict "$A"

step "The app opens LazyWhale's page"
mkdir -p "$T/home2"
env -i PATH=/usr/bin:/bin HOME="$T/home2" TMPDIR="${TMPDIR:-/tmp}" LAZYWHALE_MAC_CHECK=1 LAZYWHALE_PORT=$((PORT + 1)) LAZYWHALE_TMUX=lazywhale-try LAZYWHALE_OBSERVE=1 LAZYWHALE_DATA="$T/data2" \
  perl -e 'alarm 150; exec @ARGV' "$A/Contents/MacOS/lazywhale-mac" || { tail -30 "$T/home2/.local/share/lazywhale-mac/"*.log; exit 1; }

ln -s /Applications "$D/Applications"
# macOS may still hold the folder the app just ran from ("Resource busy"): a few tries, and what it says is shown.
for try in 1 2 3 4 5; do
  hdiutil create -volname LazyWhale -srcfolder "$D" -fs HFS+ -format UDZO -ov "$OUT/LazyWhale-$VERSION-macos-$ARCH.dmg" && break
  [[ $try -lt 5 ]] || exit 1
  sleep $((try * 3))
done
[[ $ID = - ]] || sign "$OUT/LazyWhale-$VERSION-macos-$ARCH.dmg"
# Apple looks into disk images and zips, not into the .txz the engine is packed in: it gets the programs beside it.
[[ $ID = - ]] || ditto -c -k "$E" "$OUT/engine-$VERSION-macos-$ARCH.zip"
step "Every program in it"
TEAM=$([[ $ID = - ]] || codesign -dv "$A" 2>&1 | sed -n 's/^TeamIdentifier=//p') "$ROOT/scripts/mac-verify.sh" "$OUT/LazyWhale-$VERSION-macos-$ARCH.dmg"
step "Done"; (cd "$OUT" && ls -lh ./*"$VERSION-macos-$ARCH"* | awk '{print $5, $9}')
