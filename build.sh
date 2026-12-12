#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_ONLY=false

for arg in "$@"; do
  case "$arg" in
    --build-only)
      BUILD_ONLY=true
      ;;
    -h|--help)
      echo "Usage: ./build.sh [--build-only]"
      echo "  Builds baseline (www/pkg) and SIMD128 (www/pkg-simd) WASM packages,"
      echo "  installs www dependencies if needed, and optionally starts Vite dev server."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

for cmd in cargo wasm-pack npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: '$cmd' is required but not installed or not on PATH." >&2
    exit 1
  fi
done

cd "$ROOT_DIR"

echo "Building baseline WebAssembly package -> www/pkg"
RUSTFLAGS="-C target-feature=-simd128" wasm-pack build --target web --out-dir www/pkg

echo "Building SIMD128 WebAssembly package -> www/pkg-simd"
RUSTFLAGS="${RUSTFLAGS:-} -C target-feature=+simd128" \
  wasm-pack build --target web --out-dir www/pkg-simd

cd "$ROOT_DIR/www"
if [[ ! -d node_modules ]]; then
  echo "Installing frontend dependencies..."
  npm install
fi

if [[ "$BUILD_ONLY" == true ]]; then
  echo "Building production frontend bundle..."
  npm run build
  if [[ -d pkg-simd ]]; then
    mkdir -p dist/pkg-simd
    cp -R pkg-simd/* dist/pkg-simd/
  fi
  echo "Build complete -> www/dist"
else
  echo "Starting Vite dev server..."
  npm run dev
fi
