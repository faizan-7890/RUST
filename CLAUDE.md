# CLAUDE.md

In-browser image editor: a Rust image-processing core compiled to WebAssembly, a Vite/vanilla-JS frontend, and (on the `db` branch) a Firebase + Cloud SQL backend. See `ARCHITECTURE.md` for the memory model and pipeline, and `docs/database_architecture.md` for the backend.

## Layout

- `src/` — Rust crate `wasm_image_processor` (`cdylib` + `rlib`). `lib.rs` owns the `#[wasm_bindgen]` `ImageProcessor` struct and is the only place JS-facing APIs are exported; other modules (`filters`, `convolutions`, `transform`, `simd`, `masks`, `lut3d`, `lens`, `history`, `oklch`) are plain Rust.
- `www/` — frontend. `main.js` is the UI controller; `worker.js` owns the `ImageProcessor` instance and talks to `main.js` via `postMessage` (`{ type, payload }` messages); `wasm-loader.js` probes SIMD support and loads `pkg-simd/` or falls back to `pkg/`; `api/` is the optional cloud client.
- `functions/` — Firebase Cloud Functions, Express REST API (`/v1/...`) over PostgreSQL via `pg`. Request bodies are validated with Zod in `validation/schemas.js`; auth is Firebase ID-token middleware.
- `db/migrations/` — numbered SQL migrations (Cloud SQL / Postgres). `dataconnect/` — Data Connect schema and connector, must stay in sync with the SQL.

## Build & test

```bash
cargo test --lib            # Rust unit tests (what CI runs)
./build.sh                  # both WASM builds + Vite dev server
./build.sh --build-only     # both WASM builds + production bundle in www/dist
cd functions && npm run check   # syntax-check the API
cd functions && npm run serve   # Firebase emulators (functions, auth, storage, dataconnect)
```

Local machine caveat (Windows): MSVC Build Tools and the `wasm32-unknown-unknown` target are not installed, so `cargo test`/`cargo build` fail locally with "link.exe not found" — Rust is only compiled in CI. In Git Bash, `/usr/bin/link` (coreutils) also shadows MSVC `link.exe`; run cargo from PowerShell once the Build Tools are installed. `cargo fmt` works locally.

## Dual WASM builds — read before touching build config

The crate is built twice and the loader picks one at runtime:

- `www/pkg/` — baseline, built with `RUSTFLAGS="-C target-feature=-simd128"`
- `www/pkg-simd/` — built with `RUSTFLAGS="-C target-feature=+simd128"`

`.cargo/config.toml` forces `+simd128` for `wasm32-unknown-unknown`, so a bare `wasm-pack build --out-dir www/pkg` produces a SIMD build in the baseline slot. Always use `build.sh` (or copy its flags). `build.ps1` is outdated and only does the single build.

SIMD code paths in `simd.rs` are gated with `cfg!(target_feature = "simd128")`; every SIMD function needs a scalar equivalent that produces the same output, since the baseline bundle uses it.

`www/pkg/`, `www/pkg-simd/`, and `www/dist/` are generated output — never edit them by hand.

## Conventions

- Adding an image operation: implement in the relevant module, export through `ImageProcessor` in `lib.rs`, add a `#[test]`, then wire a message type in `worker.js` and UI in `main.js`.
- Rust APIs taking user-controlled floats sanitize with `finite_or`; buffer sizes use checked arithmetic (`checked_buffer_sizes`). Keep that pattern for new exports.
- Hot loops operate in place on RGBA `u8` buffers in WASM memory; avoid per-call allocations.
- Backend: every new route validates input with a Zod schema and uses parameterized `pg` queries.

## Branches & deploy

- `main` and `db` both deploy to GitHub Pages via `.github/workflows/deploy.yml` (runs `cargo test --lib`, builds both WASM packages, builds `www/dist`).
- `db` carries the Firebase/Cloud SQL backend; `main` is the frontend-only app.
- Secrets live in `.env` / `www/.env.local` (gitignored); `.env.example` documents the variables.
