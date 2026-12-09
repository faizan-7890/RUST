# RustWasm Studio — Photoshop-Class Enhancements Plan

> [!NOTE]
> This plan outlines the architectural roadmap for evolving **RustWasm Studio** from a single-buffer image filter pipeline into a **Photoshop-class multi-layer in-browser raster editor**, building on the hardened WASM engine, `OffscreenCanvas` worker pipeline, preview proxy scaling, and RLE mask compression implemented on `faiz-mac`.

**Visual Reference (Figma Before & After):**
- [RustWasm Studio — Before & After Photoshop Reference](https://www.figma.com/design/hu42sFMuhg8qsRBAIixXEt)

---

## 1. Current Baseline vs. Target Architecture

### Completed Foundation (`faiz-mac`)
- **Zero-Copy Worker & `OffscreenCanvas` Pipeline** ([www/worker.js](../www/worker.js), [www/main.js](../www/main.js)): `ATTACH_OFFSCREEN_CANVAS` / `DETACH_OFFSCREEN_CANVAS`, serialized worker queue, interactive `960px` preview proxy scaling for `> 1280px` images, and PNG/JPEG/WebP quality export.
- **SIMD128 & RLE Mask Storage** ([src/simd.rs](../src/simd.rs), [src/masks.rs](../src/masks.rs), [src/lib.rs](../src/lib.rs)): Vectorized grayscale (`i32x4_dot_i16x8` + `u8x16_swizzle`), unsigned `u16x8` mask compositing, `"RMSK"` PackBits-style RLE mask export/import (`export_mask_rle` / `import_mask_rle`), and dual-target WASM SIMD loader ([www/wasm-loader.js](../www/wasm-loader.js)).
- **API, Auth & Schema Hardening** ([functions/src/](../functions/src/), [dataconnect/](../dataconnect/), [db/migrations/001_init.sql](../db/migrations/001_init.sql), [storage.rules](../storage.rules)): Fail-closed CORS, token revocation checks, transactional snapshots, storage-path traversal guards, and aligned SQL/Data Connect schemas.

### Architectural Shift Required
```mermaid
flowchart LR
    subgraph Before["Current v0.1 (Single-Buffer Pipeline)"]
        B1["Flat base_pixels + current_pixels"]
        B2["Single alpha mask_pixels"]
        B3["Full-buffer HistoryManager clones"]
        B4["Fixed 70vh viewport (no zoom/pan)"]
    end

    subgraph After["Target Photoshop-Class Studio"]
        A1["Document / LayerStack + Blend Modes"]
        A2["256x256 Tiled Layers + Dirty-Rect Compositor"]
        A3["Marquee / Lasso / OKLCH Magic Wand Selections"]
        A4["Infinite Zoom/Pan Pasteboard + Rulers + Tool Rail"]
        A5["Tile Copy-on-Write Delta Undo + .rwpsd / .psd Sync"]
    end

    Before --> After
```

---

## 2. Core Engineering Pillars

### Pillar 1: Multi-Layer `Document` & Compositor (`src/document.rs`, `src/layers.rs`, `src/simd.rs`)
Replace the single `base_pixels` / `current_pixels` pair in `ImageProcessor` ([src/lib.rs](../src/lib.rs)) with a multi-layer `Document` model:
- **Layer Variants:**
  - `RasterLayer`: `(x, y)` offset, dimensions, tiled RGBA pixel buffer, optional per-layer 8-bit mask.
  - `AdjustmentLayer`: Non-destructive parameters (Tone Curves, 3D LUT, Brightness/Contrast, OKLCH) evaluated dynamically over the composite below without duplicating pixel buffers.
  - `TextLayer`: Editable text string, font metadata, bounds, and cached raster surface.
- **Compositing & Blend Modes:**
  - Per-layer `visible`, `locked`, `opacity` (`0.0..=1.0`), and `clipping_mask` (clip to base layer below).
  - SIMD-accelerated Porter-Duff `source-over` alpha compositing plus blend modes: `Normal`, `Multiply`, `Screen`, `Overlay`, `SoftLight`, `HardLight`, `ColorDodge`, `ColorBurn`, `Difference`, and OKLCH `Hue` / `Saturation` / `Color` / `Luminosity`.

### Pillar 2: Selection Engine ("Marching Ants") (`src/selection.rs`, `www/main.js`)
Enable region-scoped editing before painting, filling, or transforming:
- **Selection Primitives:**
  - Rectangular & Elliptical Marquee (`M`) with feathering and Shift-constrain / Alt-subtract.
  - Lasso & Polygonal Lasso (`L`) using scanline polygon rasterization into an 8-bit selection buffer.
  - Magic Wand (`W`) via scanline flood fill using perceptual $\Delta E$ distance from [src/oklch.rs](../src/oklch.rs).
- **Workflow Integration:**
  - Constrain brush strokes, fills, filters, and copy/cut (`Ctrl/Cmd+C`, `Ctrl/Cmd+J` duplicate-to-layer) to the active selection mask.
  - Convert Selection $\leftrightarrow$ Layer Mask cleanly and render animated dashed marching-ants contours on a dedicated overlay `<canvas>`.

### Pillar 3: `256×256` Tile Engine & Copy-on-Write Undo (`src/tiles.rs`, `src/history.rs`)
Avoid WASM 32-bit linear memory exhaustion when editing 4K–8K multi-layer documents:
- **Sparse `256×256` RGBA Tiles:** Empty/transparent tiles allocate `0` bytes.
- **Dirty-Rect Rendering:** Brush strokes and local edits only re-composite tiles intersecting the affected bounding box (`12 / 144 tiles` instead of full-frame passes).
- **Mipmap Preview Cache:** Maintain `1/2`, `1/4`, and `1/8` mip levels per layer so zoomed-out pans and slider drags composite screen-resolution pixels only.
- **Hybrid Delta Undo:** Store lightweight command structs (`MoveLayer`, `SetOpacity`, `SetBlendMode`, `UpdateAdjustment`) for metadata changes, and share immutable `Arc<Vec<u8>>` tile references for pixel edits—cloning only dirty tiles per snapshot.

### Pillar 4: Photoshop Toolbelt, Pasteboard & Studio UI (`www/index.html`, `www/style.css`, `www/main.js`)
Reorganize the interface into the 4-zone raster workspace:
1. **Top Menu & Contextual Tool Options Bar:** Document tabs (`*.rwpsd @ 100%`), zoom/tile telemetry, and live options for the active tool (e.g., Brush Size/Hardness/Flow/Pressure/Mode when `B` is active).
2. **Left Vertical Tool Rail:** Single-key shortcuts (`V` Move, `M` Marquee, `L` Lasso, `W` Wand, `C` Crop, `I` Eyedropper, `B` Brush, `S` Clone Stamp, `E` Eraser, `G` Gradient/Bucket, `T` Text, `H` Pan, `Z` Zoom) plus FG/BG color swatches (`X` swap, `D` reset).
3. **Center Infinite Pasteboard:** Top/left pixel rulers, checkerboard transparency backdrop, cursor-centered zoom (`Ctrl/Cmd+Wheel`), `Space+Drag` pan, Free Transform (`Ctrl+T`) corner/edge handles, and bottom viewport status bar.
4. **Right Dockable Panels:** **Layers Stack** (blend mode dropdown, opacity slider, visibility eye, raster/adjustment/text/mask thumbnails, drag-to-reorder), **Contextual Properties**, **Histogram**, and **Tile-Delta History**.

### Pillar 5: Layered Persistence, `.psd` Support & CI Verification
- **Layered Project Format (`.rwpsd`) & Cloud Sync:**
  - Store local autosaves in IndexedDB.
  - Extend `projects` in [db/migrations/001_init.sql](../db/migrations/001_init.sql) and [functions/src/routes/projects.js](../functions/src/routes/projects.js) with a `layers` JSONB tree referencing compressed `"RMSK"` / tile blobs in Firebase Storage, paired with backend-minted signed read URLs for public projects.
- **`.psd` Import/Export:** Add layered `.psd` serialization/parsing (e.g., `psd` crate or custom writer) alongside flattened PNG/JPEG/WebP export.
- **Automated CI (`.github/workflows/ci.yml`):** Run `cargo test`, `cargo clippy --all-targets`, baseline + `+simd128` `wasm-pack` builds, `cd www && npm run build`, and `node --test` API/validation suites on every PR.

---

## 3. Phased Delivery Roadmap

| Phase | Scope | Key Deliverables | Success Criteria |
| :--- | :--- | :--- | :--- |
| **Phase 1: Layers & Viewport** | Core multi-layer foundation | `Document` / `LayerStack`, `Normal`/`Multiply`/`Screen`/`Overlay` blend modes, per-layer masks, Layers Panel UI, Zoom/Pan + Rulers | Non-destructive 5-layer stack with live opacity, blend modes, and smooth zoom/pan |
| **Phase 2: Selections & Core Tools** | Selection & retouching tools | `src/selection.rs` (Marquee/Lasso/OKLCH Magic Wand), Move/Crop/Free Transform (`Ctrl+T`), RGBA Brush/Eraser/Eyedropper | Marching-ants selection clipping strokes & `Ctrl+J` layer duplication |
| **Phase 3: Tiled Scale & Speed** | High-res performance & memory | `256×256` sparse tile grid, dirty-rect compositor, mipmap cache, tile-COW delta undo, Adjustment Layers | `< 2 ms` brush compositing on 4K canvases without WASM OOM |
| **Phase 4: Pro Polish & Cloud** | Advanced tools, `.psd`, CI & sync | Clone Stamp/Healing, Text layers, `.psd` import/export, `.rwpsd` Cloud Storage/SQL sync, signed URLs, GitHub Actions CI | Full layered cloud round-trip + automated Rust/WASM/JS CI checks |
