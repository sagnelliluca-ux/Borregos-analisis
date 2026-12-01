#!/usr/bin/env bash
# Builds Release/BorregosPerformance.exe — the single-file Windows application.
# Requirements (Linux host): Rust + target x86_64-pc-windows-gnu, MinGW-w64, Node 22 + pnpm.
#   rustup target add x86_64-pc-windows-gnu && apt-get install mingw-w64
set -euo pipefail
cd "$(dirname "$0")/.."
pnpm install --frozen-lockfile
# 1. Web interface (embedded into the executable).
pnpm --filter @volleyscope/web build
# 2. Default coding dictionary, exported from the shared domain package so both servers use the same one.
(cd apps/api && cat > src/.dump-dict.ts <<'TS'
import { DEFAULT_DICTIONARY } from '@volleyscope/domain';
process.stdout.write(JSON.stringify(DEFAULT_DICTIONARY));
TS
npx tsx src/.dump-dict.ts > ../desktop/assets/default-dictionary.json && rm src/.dump-dict.ts)
# 3. Native executable: Tauri window + local server + SQLite, WebView2 loader linked statically.
(cd apps/desktop && cargo build --release --target x86_64-pc-windows-gnu)
mkdir -p Release
cp apps/desktop/target/x86_64-pc-windows-gnu/release/BorregosPerformance.exe Release/BorregosPerformance.exe
sha256sum Release/BorregosPerformance.exe
