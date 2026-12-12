/**
 * Dual-target WebAssembly loader with runtime SIMD128 detection.
 *
 * Probes WebAssembly SIMD128 support via a minimal 29-byte WASM module and
 * dynamically loads the `+simd128` bundle (`./pkg-simd/`) when available,
 * falling back cleanly to the baseline bundle (`./pkg/`).
 */

// Valid WASM module: () -> () containing `i32.const 0; i8x16.splat; drop; end`
const WASM_SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x41, 0x00, 0xfd, 0x0f, 0x1a, 0x0b,
]);

export function detectSimdSupport() {
  try {
    return typeof WebAssembly === "object" &&
      typeof WebAssembly.validate === "function" &&
      WebAssembly.validate(WASM_SIMD_PROBE);
  } catch {
    return false;
  }
}

export async function loadWasmPackage() {
  const simdSupported = detectSimdSupport();

  if (simdSupported) {
    // In Vite production builds chunks live under `/assets/`, while in dev they live at root.
    const inAssets = import.meta.url.includes("/assets/");
    const simdCandidates = inAssets
      ? ["../pkg-simd/wasm_image_processor.js", "./pkg-simd/wasm_image_processor.js"]
      : ["./pkg-simd/wasm_image_processor.js", "../pkg-simd/wasm_image_processor.js"];

    for (const relPath of simdCandidates) {
      try {
        const simdUrl = new URL(relPath, import.meta.url).href;
        const pkg = await import(/* @vite-ignore */ simdUrl);
        const wasmModule = await pkg.default();
        return {
          ...pkg,
          wasmModule,
          simdSupported: true,
          variant: "simd",
        };
      } catch {
        // Try next candidate or fall back to baseline bundle
      }
    }
  }

  const pkg = await import("./pkg/wasm_image_processor.js");
  const wasmModule = await pkg.default();
  return {
    ...pkg,
    wasmModule,
    simdSupported,
    variant: "baseline",
  };
}
