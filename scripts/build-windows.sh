#!/usr/bin/env bash
# Builds Release/BorregosPerformance.exe — the single-file Windows application.
# Requirements (Linux host): Rust + target x86_64-pc-windows-gnu, MinGW-w64, Node 22 + pnpm.
#   rustup target add x86_64-pc-windows-gnu && apt-get install mingw-w64
set -euo pipefail
cd "$(dirname "$0")/.."
pnpm install --frozen-lockfile
# The vision module's Python code is embedded: never ship compiled caches from local test runs.
find vision -name __pycache__ -prune -exec rm -rf {} + 2>/dev/null || true
# 1. Web interface (embedded into the executable).
pnpm --filter @volleyscope/web build
# 2. Default coding dictionary, exported from the shared domain package so both servers use the same one.
(cd apps/api && cat > src/.dump-dict.ts <<'TS'
import { DEFAULT_DICTIONARY } from '@volleyscope/domain';
process.stdout.write(JSON.stringify(DEFAULT_DICTIONARY));
TS
npx tsx src/.dump-dict.ts > ../desktop/assets/default-dictionary.json && rm src/.dump-dict.ts)
# 3. FFmpeg for video export and recording repair (static Windows build, GPLv3, from the imageio-ffmpeg
#    wheel on PyPI). It is embedded xz-compressed and extracted on first use to <data>/tools.
FF=apps/desktop/assets/ffmpeg/ffmpeg.exe.xz
if [ ! -f "$FF" ]; then
  work=$(mktemp -d)
  python3 -m pip download --quiet --no-deps --only-binary=:all: --platform win_amd64 --python-version 3.12 \
    imageio-ffmpeg==0.8.2 -d "$work"
  python3 -I -m zipfile -e "$work"/imageio_ffmpeg-0.8.2-py3-none-win_amd64.whl "$work/x"
  mkdir -p "$(dirname "$FF")"
  xz -9e -T1 -c "$work/x/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v9.0.2.exe" > "$FF"
  rm -rf "$work"
fi
# 4. Native executable: Tauri window + local server + SQLite, WebView2 loader linked statically.
(cd apps/desktop && cargo build --release --target x86_64-pc-windows-gnu)
mkdir -p Release
cp apps/desktop/target/x86_64-pc-windows-gnu/release/BorregosPerformance.exe Release/BorregosPerformance.exe
cp docs/THIRD-PARTY-NOTICES.md Release/THIRD-PARTY-NOTICES.md
sha256sum Release/BorregosPerformance.exe
