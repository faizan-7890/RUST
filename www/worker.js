// Web Worker: Dedicated Rust Wasm Compute & OffscreenCanvas Thread
import init, { ImageProcessor, generate_spline_lut, is_simd_available } from "./pkg/wasm_image_processor.js";

let wasmModule = null;
let initPromise = null;
let messageQueue = Promise.resolve();
let processor = null;
let offscreenCanvas = null;
let offscreenCtx = null;
let useSimd = true;

const luts = {
  master: new Uint8Array(256),
  r: new Uint8Array(256),
  g: new Uint8Array(256),
  b: new Uint8Array(256),
};

async function ensureWasmInitialized() {
  if (wasmModule) return wasmModule;
  if (!initPromise) {
    initPromise = init()
      .then((mod) => {
        wasmModule = mod;
        return mod;
      })
      .catch((err) => {
        initPromise = null;
        throw err;
      });
  }
  return initPromise;
}

function createOrReuseProcessor(width, height) {
  if (processor) {
    if (processor.width() !== width || processor.height() !== height) {
      processor.free();
      processor = new ImageProcessor(width, height);
    }
  } else {
    processor = new ImageProcessor(width, height);
  }
  return processor;
}

function postCurrentFrame(elapsed = "0.00") {
  if (!processor) return;
  const hist = processor.get_histogram();
  const width = processor.width();
  const height = processor.height();

  if (offscreenCanvas && offscreenCtx) {
    offscreenCanvas.width = width;
    offscreenCanvas.height = height;
    const pixelPtr = processor.pixel_ptr();
    const pixelLen = processor.pixel_len();
    const wasmMemory = new Uint8ClampedArray(wasmModule.memory.buffer, pixelPtr, pixelLen);
    const imgData = new ImageData(wasmMemory, width, height);
    offscreenCtx.putImageData(imgData, 0, 0);

    self.postMessage({
      type: "RENDER_COMPLETE",
      duration: elapsed,
      histogram: Array.from(hist)
    });
  } else {
    const pixels = processor.get_pixels();
    self.postMessage({
      type: "RENDER_COMPLETE",
      duration: elapsed,
      pixels: pixels.buffer,
      width,
      height,
      histogram: Array.from(hist)
    }, [pixels.buffer]);
  }
}

function renderPipeline(state, curves) {
  if (!processor) return;
  const t0 = performance.now();

  if (curves) {
    updateChannelLut(curves.master, "master");
    updateChannelLut(curves.r, "r");
    updateChannelLut(curves.g, "g");
    updateChannelLut(curves.b, "b");
  }

  processor.set_simd_enabled(state.simdEnabled ?? useSimd);
  if (state.lut3dIntensity !== undefined) {
    processor.set_3d_lut_intensity(state.lut3dIntensity);
  }
  if (state.lut3dPreset !== undefined && state.lut3dPreset !== null) {
    processor.set_3d_lut_preset(state.lut3dPreset);
  }
  processor.apply_pipeline(
    state.brightness,
    state.contrast,
    state.saturation,
    state.hue,
    state.gamma,
    state.blur,
    state.sharpen,
    state.unsharpAmount,
    state.unsharpRadius,
    state.bilateralSpatial,
    state.bilateralRange,
    state.sepia,
    state.invert,
    state.grayscale,
    state.vignette,
    luts.master,
    luts.r,
    luts.g,
    luts.b,
    state.lensK1 ?? 0,
    state.chromaticAberration ?? 0,
    state.caAngle ?? 0
  );

  // OKLCH Perceptual Color Adjustments (post-pipeline pass)
  const oklchLightness    = state.oklchLightness    ?? 0.0;
  const oklchChroma       = state.oklchChroma       ?? 1.0;
  const oklchHueRotation  = state.oklchHueRotation  ?? 0.0;
  const oklchSelCenter    = state.oklchSelHueCenter ?? 0.0;
  const oklchSelRange     = state.oklchSelHueRange  ?? 30.0;
  const oklchSelBoost     = state.oklchSelChromaBoost ?? 1.0;
  const oklchActive = oklchLightness !== 0.0 || oklchChroma !== 1.0 ||
                      oklchHueRotation !== 0.0 || oklchSelBoost !== 1.0;
  if (oklchActive) {
    processor.apply_oklch_adjustments(
      oklchLightness,
      oklchChroma,
      oklchHueRotation,
      oklchSelCenter,
      oklchSelRange,
      oklchSelBoost
    );
  }

  const elapsed = (performance.now() - t0).toFixed(2);
  postCurrentFrame(elapsed);
}

function updateChannelLut(pts, channel) {
  const flat = [];
  pts.forEach(p => { flat.push(p.x); flat.push(p.y); });
  if (generate_spline_lut) {
    luts[channel] = generate_spline_lut(new Float32Array(flat));
  } else {
    for (let i = 0; i < 256; i++) luts[channel][i] = i;
  }
}

function postHistoryState() {
  if (!processor) return;
  self.postMessage({
    type: "HISTORY_UPDATED",
    canUndo: processor.can_undo(),
    canRedo: processor.can_redo(),
    count: processor.history_count(),
    cursor: processor.history_cursor(),
    historyJson: processor.history_json()
  });
}

function sendRestoredState() {
  if (!processor) return;
  const width = processor.width();
  const height = processor.height();
  const hist = processor.get_histogram();
  const maskBytes = processor.get_mask();
  const transferables = [maskBytes.buffer];
  let pixelsBuffer = null;

  if (offscreenCanvas && offscreenCtx) {
    offscreenCanvas.width = width;
    offscreenCanvas.height = height;
    const pixelPtr = processor.pixel_ptr();
    const pixelLen = processor.pixel_len();
    const wasmMemory = new Uint8ClampedArray(wasmModule.memory.buffer, pixelPtr, pixelLen);
    const imgData = new ImageData(wasmMemory, width, height);
    offscreenCtx.putImageData(imgData, 0, 0);
  } else {
    const pixels = processor.get_pixels();
    pixelsBuffer = pixels.buffer;
    transferables.push(pixelsBuffer);
  }

  self.postMessage({
    type: "HISTORY_RESTORED",
    width,
    height,
    pixels: pixelsBuffer,
    histogram: Array.from(hist),
    hasActiveMask: processor.is_mask_enabled(),
    mask: maskBytes.buffer,
    canUndo: processor.can_undo(),
    canRedo: processor.can_redo(),
    count: processor.history_count(),
    cursor: processor.history_cursor(),
    historyJson: processor.history_json()
  }, transferables);
}

self.onmessage = (e) => {
  messageQueue = messageQueue
    .then(() => handleMessage(e))
    .catch((err) => {
      console.error("Worker message error:", err);
      self.postMessage({
        type: "WORKER_ERROR",
        messageType: e?.data?.type ?? "UNKNOWN",
        error: err instanceof Error ? err.message : String(err),
      });
    });
};

async function handleMessage(e) {
  const { type, payload } = e.data || {};

  try {
    switch (type) {
      case "INIT_WASM": {
        try {
          await ensureWasmInitialized();
          const simdActive = typeof is_simd_available === "function" ? is_simd_available() : false;
          useSimd = simdActive;
          self.postMessage({ type: "INIT_SUCCESS", isSimd: simdActive });
        } catch (err) {
          self.postMessage({ type: "INIT_ERROR", error: err instanceof Error ? err.message : String(err) });
        }
        break;
      }

      case "ATTACH_OFFSCREEN_CANVAS": {
        offscreenCanvas = payload.canvas;
        offscreenCtx = offscreenCanvas.getContext("2d", { willReadFrequently: true });
        self.postMessage({ type: "OFFSCREEN_ATTACHED" });
        break;
      }

      case "LOAD_IMAGE": {
        const { data, width, height } = payload;
        await ensureWasmInitialized();

        const proc = createOrReuseProcessor(width, height);
        proc.load_image(data, width, height);
        proc.set_simd_enabled(useSimd);

        if (offscreenCanvas && offscreenCtx) {
          offscreenCanvas.width = width;
          offscreenCanvas.height = height;
          const imgData = new ImageData(new Uint8ClampedArray(data), width, height);
          offscreenCtx.putImageData(imgData, 0, 0);
        }

        self.postMessage({
          type: "IMAGE_LOADED",
          width,
          height,
          histogram: Array.from(proc.get_histogram())
        });
        postHistoryState();
        break;
      }

      case "RENDER": {
        if (!processor) return;
        const { state, curves, historyLabel } = payload;
        renderPipeline(state, curves);
        if (historyLabel) {
          processor.push_history(historyLabel);
          postHistoryState();
        }
        break;
      }

      case "BRUSH_STROKE": {
        if (!processor) return;
        const { x0, y0, x1, y1, radius, feather, opacity, erase, state, curves } = payload;
        processor.draw_brush_stroke(x0, y0, x1, y1, radius, feather, opacity, erase);

        if (state) {
          renderPipeline(state, curves);
        } else {
          postCurrentFrame();
        }

        const maskBytes = processor.get_mask();
        self.postMessage({
          type: "MASK_UPDATED",
          mask: maskBytes.buffer,
          width: processor.width(),
          height: processor.height(),
          hasActiveMask: processor.is_mask_enabled(),
          needsRender: false
        }, [maskBytes.buffer]);
        break;
      }

      case "CLEAR_MASK": {
        if (!processor) return;
        processor.clear_mask();
        processor.set_mask_enabled(false);
        self.postMessage({ type: "MASK_CLEARED" });
        break;
      }

      case "INVERT_MASK": {
        if (!processor) return;
        processor.invert_mask();
        const maskBytes = processor.get_mask();
        self.postMessage({
          type: "MASK_UPDATED",
          mask: maskBytes.buffer,
          width: processor.width(),
          height: processor.height(),
          hasActiveMask: processor.is_mask_enabled(),
          needsRender: true
        }, [maskBytes.buffer]);
        break;
      }

      case "TOGGLE_MASK": {
        if (!processor) return;
        processor.set_mask_enabled(payload.enabled);
        self.postMessage({ type: "MASK_TOGGLED", enabled: payload.enabled });
        break;
      }

      case "LOAD_3D_LUT": {
        if (!processor) return;
        const { content, filename } = payload;
        const success = processor.load_3d_lut_cube(content);
        self.postMessage({ type: "3D_LUT_LOADED", success, filename });
        break;
      }

      case "SET_3D_LUT_PRESET": {
        if (!processor) return;
        const { preset } = payload;
        const success = processor.set_3d_lut_preset(preset);
        self.postMessage({ type: "3D_LUT_PRESET_SET", preset, success });
        break;
      }

      case "SET_3D_LUT_INTENSITY": {
        if (!processor) return;
        const { intensity } = payload;
        processor.set_3d_lut_intensity(intensity);
        break;
      }

      case "CLEAR_3D_LUT": {
        if (!processor) return;
        processor.clear_3d_lut();
        self.postMessage({ type: "3D_LUT_CLEARED" });
        break;
      }

      case "LENS_OPTICS": {
        if (!processor) return;
        const { k1, k2, caAmount, caAngle } = payload;
        processor.lens_optics(k1 ?? 0, k2 ?? 0, caAmount ?? 0, caAngle ?? 0);
        self.postMessage({ type: "LENS_OPTICS_APPLIED" });
        break;
      }

      case "SOBEL": {
        if (!processor) return;
        processor.sobel_edges();
        processor.commit_as_base_with_label("Sobel Edges");
        postCurrentFrame();
        postHistoryState();
        break;
      }

      case "EMBOSS": {
        if (!processor) return;
        processor.emboss();
        processor.commit_as_base_with_label("Emboss");
        postCurrentFrame();
        postHistoryState();
        break;
      }

      case "SOLARIZE": {
        if (!processor) return;
        const threshold = payload?.threshold ?? 128;
        processor.solarize(threshold);
        processor.commit_as_base_with_label("Solarize");
        postCurrentFrame();
        postHistoryState();
        break;
      }

      case "TRANSFORM": {
        if (!processor) return;
        const { action } = payload;
        let label = "Transform";
        if (action === "FLIP_H") {
          processor.flip_horizontal();
          label = "Flip Horizontal";
        } else if (action === "FLIP_V") {
          processor.flip_vertical();
          label = "Flip Vertical";
        } else if (action === "ROTATE_90") {
          processor.rotate_90();
          label = "Rotate 90° CW";
          if (offscreenCanvas) {
            offscreenCanvas.width = processor.width();
            offscreenCanvas.height = processor.height();
          }
        } else if (action === "ROTATE_270") {
          processor.rotate_270();
          label = "Rotate 270° CW";
          if (offscreenCanvas) {
            offscreenCanvas.width = processor.width();
            offscreenCanvas.height = processor.height();
          }
        }

        processor.push_history(label);

        if (offscreenCanvas && offscreenCtx) {
          const pixelPtr = processor.pixel_ptr();
          const pixelLen = processor.pixel_len();
          const wasmMemory = new Uint8ClampedArray(wasmModule.memory.buffer, pixelPtr, pixelLen);
          const imgData = new ImageData(wasmMemory, processor.width(), processor.height());
          offscreenCtx.putImageData(imgData, 0, 0);
        }

        const maskBytes = processor.is_mask_enabled() ? processor.get_mask() : null;
        const transferables = maskBytes ? [maskBytes.buffer] : [];
        self.postMessage({
          type: "TRANSFORM_COMPLETE",
          action,
          width: processor.width(),
          height: processor.height(),
          mask: maskBytes ? maskBytes.buffer : null
        }, transferables);
        postHistoryState();
        break;
      }

      case "EXPORT_STATE": {
        if (!processor) {
          self.postMessage({ type: "STATE_EXPORTED", hasProcessor: false });
          break;
        }
        const width = processor.width();
        const height = processor.height();
        const currentPixels = new Uint8ClampedArray(processor.get_pixels());
        processor.reset_to_base();
        const basePixels = new Uint8ClampedArray(processor.get_pixels());
        new Uint8ClampedArray(
          wasmModule.memory.buffer,
          processor.pixel_ptr(),
          processor.pixel_len()
        ).set(currentPixels);
        const maskBytes = new Uint8Array(processor.get_mask());
        const maskEnabled = processor.is_mask_enabled();

        self.postMessage({
          type: "STATE_EXPORTED",
          hasProcessor: true,
          width,
          height,
          basePixels: basePixels.buffer,
          currentPixels: currentPixels.buffer,
          maskBytes: maskBytes.buffer,
          maskEnabled
        }, [basePixels.buffer, currentPixels.buffer, maskBytes.buffer]);
        break;
      }

      case "SYNC_STATE": {
        await ensureWasmInitialized();
        const {
          width,
          height,
          basePixels,
          currentPixels,
          maskBytes,
          maskEnabled,
          simdEnabled,
          lut3dCustomLoaded,
          lut3dCubeContent,
          lut3dPreset,
          lut3dIntensity
        } = payload;

        const proc = createOrReuseProcessor(width, height);
        proc.load_image(new Uint8ClampedArray(basePixels), width, height);

        if (maskBytes) {
          new Uint8Array(
            wasmModule.memory.buffer,
            proc.mask_ptr(),
            proc.mask_len()
          ).set(new Uint8Array(maskBytes));
        }
        proc.set_mask_enabled(!!maskEnabled);

        if (currentPixels) {
          new Uint8ClampedArray(
            wasmModule.memory.buffer,
            proc.pixel_ptr(),
            proc.pixel_len()
          ).set(new Uint8ClampedArray(currentPixels));
        }

        if (lut3dCustomLoaded && lut3dCubeContent) {
          proc.load_3d_lut_cube(lut3dCubeContent);
        } else if (lut3dPreset && lut3dPreset !== "none") {
          proc.set_3d_lut_preset(lut3dPreset);
        } else {
          proc.clear_3d_lut();
        }
        if (lut3dIntensity !== undefined) {
          proc.set_3d_lut_intensity(lut3dIntensity);
        }
        proc.set_simd_enabled(simdEnabled ?? useSimd);

        postHistoryState();
        self.postMessage({ type: "STATE_SYNCED" });
        break;
      }

      case "UNDO": {
        if (!processor) return;
        const success = processor.undo();
        if (success) {
          sendRestoredState();
        }
        break;
      }

      case "REDO": {
        if (!processor) return;
        const success = processor.redo();
        if (success) {
          sendRestoredState();
        }
        break;
      }

      case "JUMP_TO_HISTORY": {
        if (!processor) return;
        const { index } = payload;
        const success = processor.jump_to_history(index);
        if (success) {
          sendRestoredState();
        }
        break;
      }

      case "PUSH_HISTORY": {
        if (!processor) return;
        const { label } = payload;
        processor.push_history(label || "Action");
        postHistoryState();
        break;
      }

      case "COMMIT_AS_BASE": {
        if (!processor) return;
        const { label } = payload;
        processor.commit_as_base_with_label(label || "Commit Changes");
        postHistoryState();
        break;
      }

      case "RUN_BENCHMARK": {
        if (!processor) return;
        const { originalData, width, height, iterations = 5 } = payload;

        // 1. Pure JavaScript Benchmark (Convolution Loop)
        const jsData = new Uint8ClampedArray(originalData);
        const tJsStart = performance.now();
        for (let iter = 0; iter < iterations; iter++) {
          for (let y = 1; y < height - 1; y++) {
            for (let x = 1; x < width - 1; x++) {
              let idx = (y * width + x) * 4;
              let lum = 0.299 * jsData[idx] + 0.587 * jsData[idx + 1] + 0.114 * jsData[idx + 2];
              jsData[idx] = lum;
              jsData[idx + 1] = lum;
              jsData[idx + 2] = lum;
            }
          }
        }
        const jsTotal = performance.now() - tJsStart;
        const jsAvg = (jsTotal / iterations).toFixed(2);

        // 2. Rust Scalar Benchmark (SIMD off)
        processor.set_simd_enabled(false);
        const tScalarStart = performance.now();
        for (let i = 0; i < iterations; i++) {
          processor.apply_tone_curves(luts.master, luts.r, luts.g, luts.b);
          processor.unsharp_mask(1.5, 1.2, 2);
          processor.grayscale();
          processor.invert();
          processor.reset_to_base();
        }
        const scalarTotal = performance.now() - tScalarStart;
        const scalarAvg = (scalarTotal / iterations).toFixed(2);

        // 3. Rust SIMD128 Benchmark (SIMD on)
        processor.set_simd_enabled(true);
        const tSimdStart = performance.now();
        for (let i = 0; i < iterations; i++) {
          processor.apply_tone_curves(luts.master, luts.r, luts.g, luts.b);
          processor.unsharp_mask(1.5, 1.2, 2);
          processor.grayscale();
          processor.invert();
          processor.reset_to_base();
        }
        const simdTotal = performance.now() - tSimdStart;
        const simdAvg = (simdTotal / iterations).toFixed(2);

        const speedup = (jsTotal / simdTotal).toFixed(1);

        self.postMessage({
          type: "BENCHMARK_COMPLETE",
          jsAvg,
          scalarAvg,
          simdAvg,
          speedup
        });
        break;
      }
    }
  } catch (err) {
    console.error(`Worker failed handling ${type}:`, err);
    self.postMessage({
      type: "WORKER_ERROR",
      messageType: type ?? "UNKNOWN",
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
