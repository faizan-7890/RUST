import init, { ImageProcessor, generate_spline_lut, is_simd_available } from "./pkg/wasm_image_processor.js";
import { initCloudSync } from "./api/cloudUi.js";

// Global Application State
let wasmModule = null;
let mainThreadProcessor = null;
let worker = null;
let workerReady = false;
let offscreenTransferred = false;
let originalImage = null;
let originalRawData = null;
let latestMaskBytes = null;
let latestMaskActive = false;

let canvas = document.getElementById("mainCanvas");
let ctx = canvas.getContext("2d", { willReadFrequently: true });
let maskCanvas = document.getElementById("maskCanvas");
let maskCtx = maskCanvas ? maskCanvas.getContext("2d") : null;
let brushCursor = document.getElementById("brushCursor");
let splitCanvas = document.getElementById("splitCanvas");
let splitCtx = splitCanvas.getContext("2d");
let histCanvas = document.getElementById("histogramCanvas");
let histCtx = histCanvas.getContext("2d");

// Curve State
let activeChannel = "master";
const curves = {
  master: [{ x: 0, y: 0 }, { x: 255, y: 255 }],
  r: [{ x: 0, y: 0 }, { x: 255, y: 255 }],
  g: [{ x: 0, y: 0 }, { x: 255, y: 255 }],
  b: [{ x: 0, y: 0 }, { x: 255, y: 255 }],
};

const luts = {
  master: new Uint8Array(256),
  r: new Uint8Array(256),
  g: new Uint8Array(256),
  b: new Uint8Array(256),
};

// Selective Brush State
const brush = {
  active: false,
  radius: 40,
  feather: 0.5,
  opacity: 0.8,
  erase: false,
  showOverlay: true,
  drawing: false,
  lastX: null,
  lastY: null,
};

// Filter State
const state = {
  brightness: 0,
  contrast: 0,
  saturation: 1.0,
  hue: 0,
  gamma: 1.0,
  vignette: 0.0,
  blur: 0.0,
  sharpen: 0.0,
  unsharpAmount: 0.0,
  unsharpRadius: 1.0,
  bilateralSpatial: 0.0,
  bilateralRange: 30.0,
  lut3dPreset: "none",
  lut3dIntensity: 1.0,
  lut3dActive: false,
  lut3dCustomLoaded: false,
  lut3dCustomName: null,
  lensK1: 0.0,
  chromaticAberration: 0.0,
  caAngle: 0.0,
  simdEnabled: true,
  workerEnabled: true,
  sepia: false,
  invert: false,
  grayscale: false,
  splitView: false,
  splitPos: 0.5,
  // OKLCH Perceptual Color
  oklchLightness: 0.0,
  oklchChroma: 1.0,
  oklchHueRotation: 0.0,
  oklchSelHueCenter: 0.0,
  oklchSelHueRange: 30.0,
  oklchSelChromaBoost: 1.0,
};

// UI Elements
const els = {
  threadStatus: document.getElementById("threadStatus"),
  uiFps: document.getElementById("uiFps"),
  wasmExecTime: document.getElementById("wasmExecTime"),
  imageDimensions: document.getElementById("imageDimensions"),
  simdStatus: document.getElementById("simdStatus"),
  toggleWorker: document.getElementById("toggleWorker"),
  toggleSimd: document.getElementById("toggleSimd"),
  dropZone: document.getElementById("dropZone"),
  dropHint: document.getElementById("dropHint"),
  imageUpload: document.getElementById("imageUpload"),
  btnSample: document.getElementById("btnSample"),
  btnBenchmark: document.getElementById("btnBenchmark"),
  btnUndo: document.getElementById("btnUndo"),
  btnRedo: document.getElementById("btnRedo"),
  historyBadge: document.getElementById("historyBadge"),
  historyStateBadge: document.getElementById("historyStateBadge"),
  historyList: document.getElementById("historyList"),
  btnReset: document.getElementById("btnReset"),
  btnResetCurve: document.getElementById("btnResetCurve"),
  btnDownload: document.getElementById("btnDownload"),
  btnFlipH: document.getElementById("btnFlipH"),
  btnFlipV: document.getElementById("btnFlipV"),
  btnRotate90: document.getElementById("btnRotate90"),
  btnGrayscale: document.getElementById("btnGrayscale"),
  btnSepia: document.getElementById("btnSepia"),
  btnInvert: document.getElementById("btnInvert"),
  btnSobel: document.getElementById("btnSobel"),
  btnEmboss: document.getElementById("btnEmboss"),
  btnSolarize: document.getElementById("btnSolarize"),
  toggleSplitView: document.getElementById("toggleSplitView"),
  splitContainer: document.getElementById("splitContainer"),
  splitDivider: document.getElementById("splitDivider"),
  benchScalar: document.getElementById("benchScalar"),
  benchSimd: document.getElementById("benchSimd"),
  benchJs: document.getElementById("benchJs"),
  benchSpeedup: document.getElementById("benchSpeedup"),
  // Selective Adjustment Brush Elements
  btnToggleBrush: document.getElementById("btnToggleBrush"),
  maskStatusBadge: document.getElementById("maskStatusBadge"),
  btnBrushPaint: document.getElementById("btnBrushPaint"),
  btnBrushErase: document.getElementById("btnBrushErase"),
  sliderBrushSize: document.getElementById("sliderBrushSize"),
  valBrushSize: document.getElementById("valBrushSize"),
  sliderBrushFeather: document.getElementById("sliderBrushFeather"),
  valBrushFeather: document.getElementById("valBrushFeather"),
  sliderBrushOpacity: document.getElementById("sliderBrushOpacity"),
  valBrushOpacity: document.getElementById("valBrushOpacity"),
  toggleMaskOverlay: document.getElementById("toggleMaskOverlay"),
  btnClearMask: document.getElementById("btnClearMask"),
  btnInvertMask: document.getElementById("btnInvertMask"),
  // 3D LUT Elements
  lut3dStatusBadge: document.getElementById("lut3dStatusBadge"),
  sliderLutIntensity: document.getElementById("sliderLutIntensity"),
  valLutIntensity: document.getElementById("valLutIntensity"),
  lutUpload: document.getElementById("lutUpload"),
  btnClearLut: document.getElementById("btnClearLut"),
  // Tone Curve Elements
  curveSvg: document.getElementById("curveSvg"),
  curvePath: document.getElementById("curvePath"),
  curvePointsGroup: document.getElementById("curvePoints"),
  // Sliders
  sliderBrightness: document.getElementById("sliderBrightness"),
  valBrightness: document.getElementById("valBrightness"),
  sliderContrast: document.getElementById("sliderContrast"),
  valContrast: document.getElementById("valContrast"),
  sliderSaturation: document.getElementById("sliderSaturation"),
  valSaturation: document.getElementById("valSaturation"),
  sliderHue: document.getElementById("sliderHue"),
  valHue: document.getElementById("valHue"),
  sliderGamma: document.getElementById("sliderGamma"),
  valGamma: document.getElementById("valGamma"),
  sliderVignette: document.getElementById("sliderVignette"),
  valVignette: document.getElementById("valVignette"),
  sliderBlur: document.getElementById("sliderBlur"),
  valBlur: document.getElementById("valBlur"),
  sliderSharpen: document.getElementById("sliderSharpen"),
  valSharpen: document.getElementById("valSharpen"),
  sliderUnsharpAmount: document.getElementById("sliderUnsharpAmount"),
  valUnsharpAmount: document.getElementById("valUnsharpAmount"),
  sliderUnsharpRadius: document.getElementById("sliderUnsharpRadius"),
  valUnsharpRadius: document.getElementById("valUnsharpRadius"),
  sliderBilateralSpatial: document.getElementById("sliderBilateralSpatial"),
  valBilateralSpatial: document.getElementById("valBilateralSpatial"),
  sliderBilateralRange: document.getElementById("sliderBilateralRange"),
  valBilateralRange: document.getElementById("valBilateralRange"),
  // Lens Optics & Chromatic Aberration Elements
  btnResetOptics: document.getElementById("btnResetOptics"),
  opticsFisheye: document.getElementById("opticsFisheye"),
  opticsPincushion: document.getElementById("opticsPincushion"),
  opticsAnamorphic: document.getElementById("opticsAnamorphic"),
  opticsRetroLens: document.getElementById("opticsRetroLens"),
  sliderLensDistortion: document.getElementById("sliderLensDistortion"),
  valLensDistortion: document.getElementById("valLensDistortion"),
  sliderChromaticAberration: document.getElementById("sliderChromaticAberration"),
  valChromaticAberration: document.getElementById("valChromaticAberration"),
  sliderCaAngle: document.getElementById("sliderCaAngle"),
  valCaAngle: document.getElementById("valCaAngle"),
  // OKLCH Perceptual Color Elements
  oklchLightness: document.getElementById("oklchLightness"),
  oklchLightnessVal: document.getElementById("oklchLightnessVal"),
  oklchChroma: document.getElementById("oklchChroma"),
  oklchChromaVal: document.getElementById("oklchChromaVal"),
  oklchHueRotation: document.getElementById("oklchHueRotation"),
  oklchHueRotationVal: document.getElementById("oklchHueRotationVal"),
  oklchSelHueCenter: document.getElementById("oklchSelHueCenter"),
  oklchSelHueCenterVal: document.getElementById("oklchSelHueCenterVal"),
  oklchSelHueRange: document.getElementById("oklchSelHueRange"),
  oklchSelHueRangeVal: document.getElementById("oklchSelHueRangeVal"),
  oklchSelChromaBoost: document.getElementById("oklchSelChromaBoost"),
  oklchSelChromaBoostVal: document.getElementById("oklchSelChromaBoostVal"),
  resetOklch: document.getElementById("resetOklch"),
};

// 1. Live UI FPS Meter
let frameCount = 0;
let lastFpsUpdate = performance.now();
function updateFpsLoop() {
  frameCount++;
  const now = performance.now();
  if (now - lastFpsUpdate >= 500) {
    const fps = Math.round((frameCount * 1000) / (now - lastFpsUpdate));
    frameCount = 0;
    lastFpsUpdate = now;
    if (els.uiFps) {
      els.uiFps.textContent = `${fps} FPS`;
      els.uiFps.className = `metric-val ${fps >= 55 ? "fps-high" : fps >= 30 ? "fps-med" : "fps-low"}`;
    }
  }
  requestAnimationFrame(updateFpsLoop);
}
requestAnimationFrame(updateFpsLoop);

// 2. Initialize Web Worker & Main Thread Engine
async function bootstrap() {
  try {
    wasmModule = await init();
    const simdActive = typeof is_simd_available === "function" ? is_simd_available() : false;
    state.simdEnabled = simdActive;

    if (els.simdStatus) {
      els.simdStatus.textContent = simdActive ? "SIMD128 ⚡" : "Scalar Mode";
      els.simdStatus.className = simdActive ? "metric-val status-online" : "metric-val";
      els.toggleSimd.checked = simdActive;
    }

    // Initialize Web Worker
    initWorker();
    updateAllLuts();
    loadSampleProceduralImage();
  } catch (err) {
    console.warn("Bootstrap error:", err);
  }
}

function initWorker() {
  try {
    worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

    worker.onmessage = (e) => {
      const { type, duration, histogram, pixels, width, height, jsAvg, scalarAvg, simdAvg, speedup } = e.data;

      if (type === "INIT_SUCCESS") {
        workerReady = true;
        updateThreadStatus();
      } else if (type === "IMAGE_LOADED") {
        if (histogram) updateHistogram(histogram);
      } else if (type === "RENDER_COMPLETE") {
        if (duration && els.wasmExecTime) {
          els.wasmExecTime.textContent = `${duration} ms`;
        }
        if (histogram) updateHistogram(histogram);
        if (pixels && !offscreenTransferred) {
          const imgData = new ImageData(new Uint8ClampedArray(pixels), width, height);
          ctx.putImageData(imgData, 0, 0);
        }
        updateSplitView();
      } else if (type === "TRANSFORM_COMPLETE") {
        canvas.width = width;
        canvas.height = height;
        splitCanvas.width = width;
        splitCanvas.height = height;
        els.imageDimensions.textContent = `${width} × ${height}`;
        requestRender();
      } else if (type === "BENCHMARK_COMPLETE") {
        els.benchJs.textContent = `${jsAvg} ms`;
        els.benchScalar.textContent = `${scalarAvg} ms`;
        els.benchSimd.textContent = `${simdAvg} ms`;
        els.benchSpeedup.textContent = `${speedup}x vs JS`;
        requestRender();
      } else if (type === "MASK_UPDATED") {
        latestMaskActive = Boolean(e.data.hasActiveMask);
        latestMaskBytes = e.data.mask ? new Uint8Array(e.data.mask) : null;
        updateMaskStatus(e.data.hasActiveMask);
        if (e.data.mask) {
          renderMaskOverlay(e.data.mask, e.data.width, e.data.height);
        }
      } else if (type === "MASK_CLEARED") {
        latestMaskActive = false;
        latestMaskBytes = null;
        updateMaskStatus(false);
        if (maskCtx && maskCanvas) maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
        requestRender();
      } else if (type === "3D_LUT_LOADED") {
        if (e.data.success) {
          requestRender();
        } else {
          alert("Failed to parse .cube LUT file in Web Worker.");
        }
      } else if (type === "3D_LUT_PRESET_SET" || type === "3D_LUT_CLEARED") {
        requestRender();
      } else if (type === "HISTORY_UPDATED") {
        updateHistoryUI(e.data.canUndo, e.data.canRedo, e.data.count, e.data.cursor, e.data.historyJson);
      } else if (type === "HISTORY_RESTORED") {
        const { width, height, pixels, histogram, hasActiveMask, mask, canUndo, canRedo, count, cursor, historyJson } = e.data;
        latestMaskActive = Boolean(hasActiveMask);
        latestMaskBytes = mask ? new Uint8Array(mask) : null;
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          splitCanvas.width = width;
          splitCanvas.height = height;
          els.imageDimensions.textContent = `${width} × ${height}`;
        }
        if (pixels && !offscreenTransferred) {
          ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
        }
        if (histogram) updateHistogram(histogram);
        if (mask) renderMaskOverlay(mask, width, height);
        updateMaskStatus(hasActiveMask);
        updateHistoryUI(canUndo, canRedo, count, cursor, historyJson);
        updateSplitView();
      }
    };

    worker.postMessage({ type: "INIT_WASM" });
  } catch (err) {
    console.warn("Web Worker initialization failed, falling back to Main Thread:", err);
    state.workerEnabled = false;
    updateThreadStatus();
  }
}

function updateThreadStatus() {
  if (els.threadStatus) {
    if (state.workerEnabled && workerReady) {
      els.threadStatus.textContent = offscreenTransferred ? "Offscreen ⚡" : "Worker 🧵";
      els.threadStatus.className = "metric-val status-online";
    } else {
      els.threadStatus.textContent = "Main Thread";
      els.threadStatus.className = "metric-val";
    }
  }
}

// 3. Tone Curve Spline & LUT Generation
function updateChannelLut(channel) {
  const pts = curves[channel];
  const flat = [];
  pts.forEach(p => { flat.push(p.x); flat.push(p.y); });
  
  if (wasmModule && generate_spline_lut) {
    luts[channel] = generate_spline_lut(new Float32Array(flat));
  } else {
    for (let i = 0; i < 256; i++) luts[channel][i] = i;
  }
}

function updateAllLuts() {
  ["master", "r", "g", "b"].forEach(ch => updateChannelLut(ch));
  renderCurveSvg();
}

function renderCurveSvg() {
  const pts = curves[activeChannel];
  const lut = luts[activeChannel];
  
  let d = `M 0 ${256 - lut[0]}`;
  for (let x = 1; x < 256; x += 2) {
    d += ` L ${x} ${256 - lut[x]}`;
  }
  els.curvePath.setAttribute("d", d);

  const colors = {
    master: "var(--accent)",
    r: "#f87171",
    g: "#4ade80",
    b: "#60a5fa"
  };
  els.curvePath.setAttribute("stroke", colors[activeChannel]);

  els.curvePointsGroup.innerHTML = "";
  pts.forEach((p, idx) => {
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", p.x);
    circle.setAttribute("cy", 256 - p.y);
    circle.setAttribute("r", "5");
    circle.setAttribute("class", "curve-point");
    circle.setAttribute("data-index", idx);
    els.curvePointsGroup.appendChild(circle);
  });
}

// 4. Image Loading and Processor Setup
function setupImage(img) {
  originalImage = img;
  els.dropHint.style.display = "none";

  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  canvas.width = w;
  canvas.height = h;
  splitCanvas.width = w;
  splitCanvas.height = h;

  els.imageDimensions.textContent = `${w} × ${h}`;

  ctx.drawImage(img, 0, 0);
  const imgData = ctx.getImageData(0, 0, w, h);
  originalRawData = new Uint8ClampedArray(imgData.data);

  // Main Thread Processor Fallback
  mainThreadProcessor = new ImageProcessor(w, h);
  mainThreadProcessor.load_image(originalRawData, w, h);
  mainThreadProcessor.set_simd_enabled(state.simdEnabled);
  updateHistoryUI(
    mainThreadProcessor.can_undo(),
    mainThreadProcessor.can_redo(),
    mainThreadProcessor.history_count(),
    mainThreadProcessor.history_cursor(),
    mainThreadProcessor.history_json()
  );

  // Offload to Web Worker
  if (worker && workerReady) {
    worker.postMessage({
      type: "LOAD_IMAGE",
      payload: {
        data: originalRawData,
        width: w,
        height: h
      }
    });
  }

  if (maskCanvas) {
    maskCanvas.width = w;
    maskCanvas.height = h;
    if (maskCtx) maskCtx.clearRect(0, 0, w, h);
  }
  latestMaskActive = false;
  latestMaskBytes = null;
  updateMaskStatus(false);

  splitCtx.drawImage(img, 0, 0);
  requestRender();
}

function updateMaskStatus(hasActiveMask) {
  if (!els.maskStatusBadge) return;
  if (hasActiveMask) {
    els.maskStatusBadge.textContent = "Mask Active";
    els.maskStatusBadge.className = "badge-micro active-mask";
  } else {
    els.maskStatusBadge.textContent = "Global Mode";
    els.maskStatusBadge.className = "badge-micro";
  }
}

function renderMaskOverlay(maskBuffer, width, height) {
  if (!maskCanvas || !maskCtx || !brush.showOverlay) {
    if (maskCtx && maskCanvas) maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
    return;
  }
  if (maskCanvas.width !== width || maskCanvas.height !== height) {
    maskCanvas.width = width;
    maskCanvas.height = height;
  }
  const maskBytes = new Uint8Array(maskBuffer);
  const imgData = maskCtx.createImageData(width, height);
  const data = imgData.data;
  for (let i = 0; i < maskBytes.length; i++) {
    const m = maskBytes[i];
    if (m > 0) {
      const idx = i * 4;
      data[idx] = 244;
      data[idx + 1] = 63;
      data[idx + 2] = 94;
      data[idx + 3] = Math.round(m * 0.55);
    }
  }
  maskCtx.putImageData(imgData, 0, 0);
  maskCanvas.style.display = "block";
}

function dispatchBrushStroke(x0, y0, x1, y1) {
  if (state.workerEnabled && worker && workerReady) {
    worker.postMessage({
      type: "BRUSH_STROKE",
      payload: {
        x0, y0, x1, y1,
        radius: brush.radius,
        feather: brush.feather,
        opacity: brush.opacity,
        erase: brush.erase,
        state,
        curves
      }
    });
  } else if (mainThreadProcessor) {
    mainThreadProcessor.draw_brush_stroke(x0, y0, x1, y1, brush.radius, brush.feather, brush.opacity, brush.erase);
    applyFilters();
    renderMaskOverlay(mainThreadProcessor.get_mask(), mainThreadProcessor.width(), mainThreadProcessor.height());
    updateMaskStatus(true);
  }
}

// --- In-Wasm History Management & Timeline UI ---
function updateHistoryUI(canUndo, canRedo, count, cursor, historyJson) {
  if (els.btnUndo) els.btnUndo.disabled = !canUndo;
  if (els.btnRedo) els.btnRedo.disabled = !canRedo;
  if (els.historyBadge) els.historyBadge.textContent = `${(cursor ?? 0) + 1} / ${count || 1}`;

  if (!els.historyList) return;

  let entries = [];
  try {
    if (typeof historyJson === "string") {
      entries = JSON.parse(historyJson);
    } else if (Array.isArray(historyJson)) {
      entries = historyJson;
    }
  } catch (err) {
    console.error("Failed to parse historyJson:", err);
  }

  if (entries.length === 0) {
    els.historyList.innerHTML = `<div class="history-empty text-muted">No history steps recorded</div>`;
    if (els.historyStateBadge) els.historyStateBadge.textContent = "Original Image";
    return;
  }

  const activeEntry = entries.find(e => e.active) || entries[entries.length - 1];
  if (els.historyStateBadge && activeEntry) {
    els.historyStateBadge.textContent = activeEntry.label;
  }

  els.historyList.innerHTML = entries.map((entry) => `
    <div class="history-item ${entry.active ? 'active' : ''}" data-index="${entry.index}">
      <span>${escapeHtml(entry.label)}</span>
      <span class="history-item-badge">#${entry.index + 1}</span>
    </div>
  `).join("");

  // Attach jump-to click handlers
  els.historyList.querySelectorAll(".history-item").forEach(item => {
    item.addEventListener("click", () => {
      const idx = parseInt(item.dataset.index, 10);
      if (!Number.isNaN(idx)) {
        dispatchJumpToHistory(idx);
      }
    });
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function dispatchUndo() {
  if (state.workerEnabled && worker && workerReady) {
    worker.postMessage({ type: "UNDO" });
  } else if (mainThreadProcessor) {
    const ok = mainThreadProcessor.undo();
    if (ok) {
      restoreMainThreadState();
    }
  }
}

function dispatchRedo() {
  if (state.workerEnabled && worker && workerReady) {
    worker.postMessage({ type: "REDO" });
  } else if (mainThreadProcessor) {
    const ok = mainThreadProcessor.redo();
    if (ok) {
      restoreMainThreadState();
    }
  }
}

function dispatchJumpToHistory(index) {
  if (state.workerEnabled && worker && workerReady) {
    worker.postMessage({ type: "JUMP_TO_HISTORY", payload: { index } });
  } else if (mainThreadProcessor) {
    const ok = mainThreadProcessor.jump_to_history(index);
    if (ok) {
      restoreMainThreadState();
    }
  }
}

function restoreMainThreadState() {
  if (!mainThreadProcessor) return;
  const w = mainThreadProcessor.width();
  const h = mainThreadProcessor.height();
  canvas.width = w;
  canvas.height = h;
  splitCanvas.width = w;
  splitCanvas.height = h;
  els.imageDimensions.textContent = `${w} × ${h}`;

  const ptr = mainThreadProcessor.pixel_ptr();
  const len = mainThreadProcessor.pixel_len();
  const wasmMemory = new Uint8ClampedArray(wasmModule.memory.buffer, ptr, len);
  ctx.putImageData(new ImageData(wasmMemory, w, h), 0, 0);

  updateHistogram(mainThreadProcessor.get_histogram());
  updateMaskStatus(mainThreadProcessor.is_mask_enabled());
  renderMaskOverlay(mainThreadProcessor.get_mask(), w, h);
  updateHistoryUI(
    mainThreadProcessor.can_undo(),
    mainThreadProcessor.can_redo(),
    mainThreadProcessor.history_count(),
    mainThreadProcessor.history_cursor(),
    mainThreadProcessor.history_json()
  );
  updateSplitView();
}

// 5. Render Request Loop
let renderPending = false;
function requestRender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(() => {
    applyFilters();
    renderPending = false;
  });
}

function applyFilters() {
  if (state.workerEnabled && worker && workerReady) {
    // Background Worker Pipeline (Non-blocking)
    worker.postMessage({
      type: "RENDER",
      payload: {
        state,
        curves
      }
    });
  } else if (mainThreadProcessor) {
    // Main Thread Pipeline (Fallback)
    const t0 = performance.now();

    mainThreadProcessor.set_simd_enabled(state.simdEnabled);
    if (state.lut3dIntensity !== undefined) {
      mainThreadProcessor.set_3d_lut_intensity(state.lut3dIntensity);
    }
    if (state.lut3dPreset !== undefined && state.lut3dPreset !== null) {
      mainThreadProcessor.set_3d_lut_preset(state.lut3dPreset);
    }
    mainThreadProcessor.apply_pipeline(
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
      state.lensK1,
      state.chromaticAberration,
      state.caAngle
    );

    // OKLCH Perceptual Color Adjustments (post-pipeline pass)
    const oklchActive = state.oklchLightness !== 0.0 || state.oklchChroma !== 1.0 ||
                        state.oklchHueRotation !== 0.0 || state.oklchSelChromaBoost !== 1.0;
    if (oklchActive) {
      mainThreadProcessor.apply_oklch_adjustments(
        state.oklchLightness,
        state.oklchChroma,
        state.oklchHueRotation,
        state.oklchSelHueCenter,
        state.oklchSelHueRange,
        state.oklchSelChromaBoost
      );
    }

    const pixelPtr = mainThreadProcessor.pixel_ptr();
    const pixelLen = mainThreadProcessor.pixel_len();
    const wasmMemory = new Uint8ClampedArray(wasmModule.memory.buffer, pixelPtr, pixelLen);
    const imgData = new ImageData(wasmMemory, mainThreadProcessor.width(), mainThreadProcessor.height());
    ctx.putImageData(imgData, 0, 0);

    const t1 = performance.now();
    const elapsed = (t1 - t0).toFixed(2);
    els.wasmExecTime.textContent = `${elapsed} ms`;

    updateHistogram(mainThreadProcessor.get_histogram());
    updateSplitView();
  }
}

// 6. Histogram Waveform Renderer
function updateHistogram(histData) {
  if (!histData || histData.length < 1024) return;
  const w = histCanvas.width;
  const h = histCanvas.height;
  histCtx.clearRect(0, 0, w, h);

  let maxCount = 1;
  for (let i = 0; i < 1024; i++) {
    if (histData[i] > maxCount) maxCount = histData[i];
  }

  const channels = [
    { offset: 0, color: "rgba(239, 68, 68, 0.6)" },
    { offset: 256, color: "rgba(34, 197, 94, 0.6)" },
    { offset: 512, color: "rgba(59, 130, 246, 0.6)" },
  ];

  channels.forEach(({ offset, color }) => {
    histCtx.fillStyle = color;
    histCtx.beginPath();
    histCtx.moveTo(0, h);
    for (let x = 0; x < 256; x++) {
      const val = histData[offset + x];
      const normH = (val / maxCount) * h;
      histCtx.lineTo((x / 256) * w, h - normH);
    }
    histCtx.lineTo(w, h);
    histCtx.closePath();
    histCtx.fill();
  });
}

// 7. 3-Way Benchmark Runner
function runBenchmark() {
  if (!originalRawData || !originalImage) return;

  if (state.workerEnabled && worker && workerReady) {
    worker.postMessage({
      type: "RUN_BENCHMARK",
      payload: {
        originalData: originalRawData,
        width: canvas.width,
        height: canvas.height,
        iterations: 5
      }
    });
  } else if (mainThreadProcessor) {
    const iterations = 5;
    const w = canvas.width;
    const h = canvas.height;

    // JS Loop
    const jsData = new Uint8ClampedArray(originalRawData);
    const tJsStart = performance.now();
    for (let iter = 0; iter < iterations; iter++) {
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          let idx = (y * w + x) * 4;
          let lum = 0.299 * jsData[idx] + 0.587 * jsData[idx + 1] + 0.114 * jsData[idx + 2];
          jsData[idx] = lum; jsData[idx + 1] = lum; jsData[idx + 2] = lum;
        }
      }
    }
    const jsAvg = ((performance.now() - tJsStart) / iterations).toFixed(2);

    // Scalar Wasm
    mainThreadProcessor.set_simd_enabled(false);
    const tScalarStart = performance.now();
    for (let i = 0; i < iterations; i++) {
      mainThreadProcessor.apply_tone_curves(luts.master, luts.r, luts.g, luts.b);
      mainThreadProcessor.unsharp_mask(1.5, 1.2, 2);
      mainThreadProcessor.grayscale();
      mainThreadProcessor.invert();
      mainThreadProcessor.reset_to_base();
    }
    const scalarAvg = ((performance.now() - tScalarStart) / iterations).toFixed(2);

    // SIMD Wasm
    mainThreadProcessor.set_simd_enabled(true);
    const tSimdStart = performance.now();
    for (let i = 0; i < iterations; i++) {
      mainThreadProcessor.apply_tone_curves(luts.master, luts.r, luts.g, luts.b);
      mainThreadProcessor.unsharp_mask(1.5, 1.2, 2);
      mainThreadProcessor.grayscale();
      mainThreadProcessor.invert();
      mainThreadProcessor.reset_to_base();
    }
    const simdTotal = performance.now() - tSimdStart;
    const simdAvg = (simdTotal / iterations).toFixed(2);

    const speedup = (parseFloat(jsAvg) / parseFloat(simdAvg)).toFixed(1);

    els.benchJs.textContent = `${jsAvg} ms`;
    els.benchScalar.textContent = `${scalarAvg} ms`;
    els.benchSimd.textContent = `${simdAvg} ms`;
    els.benchSpeedup.textContent = `${speedup}x vs JS`;

    mainThreadProcessor.set_simd_enabled(state.simdEnabled);
    requestRender();
  }
}

// 8. Sample Procedural Image Generator
function loadSampleProceduralImage() {
  const tempCanvas = document.createElement("canvas");
  tempCanvas.width = 1280;
  tempCanvas.height = 720;
  const tCtx = tempCanvas.getContext("2d");

  const grad = tCtx.createLinearGradient(0, 0, 1280, 720);
  grad.addColorStop(0, "#0f172a");
  grad.addColorStop(0.4, "#1e1b4b");
  grad.addColorStop(0.7, "#f43f5e");
  grad.addColorStop(1, "#fbbf24");
  tCtx.fillStyle = grad;
  tCtx.fillRect(0, 0, 1280, 720);

  tCtx.beginPath();
  tCtx.arc(640, 360, 160, 0, Math.PI * 2);
  tCtx.fillStyle = "rgba(255, 230, 120, 0.9)";
  tCtx.shadowColor = "#f59e0b";
  tCtx.shadowBlur = 40;
  tCtx.fill();

  const img = new Image();
  img.onload = () => setupImage(img);
  img.src = tempCanvas.toDataURL();
}

// 9. Event Listeners & Interactive Curve Editor
function setupEventListeners() {
  // Undo / Redo Toolbar Button Listeners
  if (els.btnUndo) {
    els.btnUndo.addEventListener("click", dispatchUndo);
  }
  if (els.btnRedo) {
    els.btnRedo.addEventListener("click", dispatchRedo);
  }

  // Global Keyboard Shortcuts (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z, Cmd+Z, Cmd+Shift+Z)
  window.addEventListener("keydown", (e) => {
    const tag = e.target?.tagName;
    const type = e.target?.type;
    if (tag === "TEXTAREA" || (tag === "INPUT" && ["text", "email", "password", "search"].includes(type))) {
      return;
    }
    const isMac = navigator.platform.toUpperCase().indexOf("MAC") >= 0;
    const cmdOrCtrl = isMac ? e.metaKey : e.ctrlKey;

    if (cmdOrCtrl && !e.altKey) {
      if (e.key === "z" || e.key === "Z") {
        e.preventDefault();
        if (e.shiftKey) {
          dispatchRedo();
        } else {
          dispatchUndo();
        }
      } else if (e.key === "y" || e.key === "Y") {
        e.preventDefault();
        dispatchRedo();
      }
    }
  });

  // Web Worker Hardware Toggle
  if (els.toggleWorker) {
    els.toggleWorker.addEventListener("change", (e) => {
      state.workerEnabled = e.target.checked;
      updateThreadStatus();
      requestRender();
    });
  }

  // SIMD Hardware Toggle
  if (els.toggleSimd) {
    els.toggleSimd.addEventListener("change", (e) => {
      state.simdEnabled = e.target.checked;
      if (els.simdStatus) {
        els.simdStatus.textContent = state.simdEnabled ? "SIMD128 ⚡" : "Scalar Mode";
        els.simdStatus.className = state.simdEnabled ? "metric-val status-online" : "metric-val";
      }
      if (mainThreadProcessor) {
        mainThreadProcessor.set_simd_enabled(state.simdEnabled);
      }
      requestRender();
    });
  }

  // Selective Adjustment Brush Controls
  if (els.btnToggleBrush) {
    els.btnToggleBrush.addEventListener("click", () => {
      brush.active = !brush.active;
      els.btnToggleBrush.classList.toggle("active", brush.active);
      if (brushCursor) {
        brushCursor.style.display = brush.active ? "block" : "none";
      }
      canvas.style.cursor = brush.active ? "none" : "default";
      if (maskCanvas) maskCanvas.style.cursor = brush.active ? "none" : "default";
    });
  }

  if (els.btnBrushPaint) {
    els.btnBrushPaint.addEventListener("click", () => {
      brush.erase = false;
      els.btnBrushPaint.classList.add("active");
      if (els.btnBrushErase) els.btnBrushErase.classList.remove("active");
    });
  }

  if (els.btnBrushErase) {
    els.btnBrushErase.addEventListener("click", () => {
      brush.erase = true;
      els.btnBrushErase.classList.add("active");
      if (els.btnBrushPaint) els.btnBrushPaint.classList.remove("active");
    });
  }

  if (els.sliderBrushSize) {
    els.sliderBrushSize.addEventListener("input", (e) => {
      brush.radius = parseFloat(e.target.value);
      if (els.valBrushSize) els.valBrushSize.textContent = `${brush.radius} px`;
      updateBrushCursorMetrics();
    });
  }

  if (els.sliderBrushFeather) {
    els.sliderBrushFeather.addEventListener("input", (e) => {
      brush.feather = parseFloat(e.target.value);
      if (els.valBrushFeather) els.valBrushFeather.textContent = `${Math.round(brush.feather * 100)}%`;
      updateBrushCursorMetrics();
    });
  }

  if (els.sliderBrushOpacity) {
    els.sliderBrushOpacity.addEventListener("input", (e) => {
      brush.opacity = parseFloat(e.target.value);
      if (els.valBrushOpacity) els.valBrushOpacity.textContent = `${Math.round(brush.opacity * 100)}%`;
    });
  }

  if (els.toggleMaskOverlay) {
    els.toggleMaskOverlay.addEventListener("change", (e) => {
      brush.showOverlay = e.target.checked;
      if (maskCanvas) maskCanvas.style.display = brush.showOverlay ? "block" : "none";
    });
  }

  if (els.btnClearMask) {
    els.btnClearMask.addEventListener("click", () => {
      if (state.workerEnabled && worker && workerReady) {
        worker.postMessage({ type: "CLEAR_MASK" });
      } else if (mainThreadProcessor) {
        mainThreadProcessor.clear_mask();
        mainThreadProcessor.set_mask_enabled(false);
        updateMaskStatus(false);
        if (maskCtx && maskCanvas) maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
        applyFilters();
      }
    });
  }

  if (els.btnInvertMask) {
    els.btnInvertMask.addEventListener("click", () => {
      if (state.workerEnabled && worker && workerReady) {
        worker.postMessage({ type: "INVERT_MASK" });
      } else if (mainThreadProcessor) {
        mainThreadProcessor.invert_mask();
        updateMaskStatus(true);
        renderMaskOverlay(mainThreadProcessor.get_mask(), mainThreadProcessor.width(), mainThreadProcessor.height());
        applyFilters();
      }
    });
  }

  function updateBrushCursorMetrics() {
    if (!brushCursor) return;
    const diameter = brush.radius * 2;
    brushCursor.style.width = `${diameter}px`;
    brushCursor.style.height = `${diameter}px`;
    const innerPct = Math.round((1 - brush.feather) * 100);
    brushCursor.style.setProperty("--inner-size", `${innerPct}%`);
  }
  updateBrushCursorMetrics();

  // Canvas Viewport Pointer Events for Brush Painting
  const canvasViewEl = document.getElementById("canvasView");
  if (canvasViewEl) {
    const getImageCoords = (e) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY,
      };
    };

    canvasViewEl.addEventListener("pointerdown", (e) => {
      if (!brush.active) return;
      canvasViewEl.setPointerCapture(e.pointerId);
      brush.drawing = true;
      const { x, y } = getImageCoords(e);
      brush.lastX = x;
      brush.lastY = y;
      dispatchBrushStroke(x, y, x, y);
    });

    window.addEventListener("pointermove", (e) => {
      if (brush.active && brushCursor) {
        brushCursor.style.left = `${e.clientX}px`;
        brushCursor.style.top = `${e.clientY}px`;
        brushCursor.style.display = "block";
      }

      if (!brush.active || !brush.drawing) return;
      const { x, y } = getImageCoords(e);
      dispatchBrushStroke(brush.lastX ?? x, brush.lastY ?? y, x, y);
      brush.lastX = x;
      brush.lastY = y;
    });

    window.addEventListener("pointerup", () => {
      if (brush.drawing) {
        brush.drawing = false;
        brush.lastX = null;
        brush.lastY = null;
        const label = brush.erase ? "Brush Erase" : "Brush Mask";
        if (state.workerEnabled && worker && workerReady) {
          worker.postMessage({ type: "PUSH_HISTORY", payload: { label } });
        } else if (mainThreadProcessor) {
          mainThreadProcessor.push_history(label);
          updateHistoryUI(
            mainThreadProcessor.can_undo(),
            mainThreadProcessor.can_redo(),
            mainThreadProcessor.history_count(),
            mainThreadProcessor.history_cursor(),
            mainThreadProcessor.history_json()
          );
        }
      }
    });

    canvasViewEl.addEventListener("pointerleave", () => {
      if (brushCursor) brushCursor.style.display = "none";
    });

    canvasViewEl.addEventListener("pointerenter", () => {
      if (brush.active && brushCursor) brushCursor.style.display = "block";
    });
  }

  // SVG Curve Dragging & Manipulation
  let draggedPointIdx = null;

  const getSvgCoordinates = (e) => {
    const rect = els.curveSvg.getBoundingClientRect();
    const clientX = e.clientX || (e.touches && e.touches[0].clientX);
    const clientY = e.clientY || (e.touches && e.touches[0].clientY);
    const x = Math.round(Math.max(0, Math.min(255, ((clientX - rect.left) / rect.width) * 256)));
    const y = Math.round(Math.max(0, Math.min(255, 256 - ((clientY - rect.top) / rect.height) * 256)));
    return { x, y };
  };

  els.curveSvg.addEventListener("pointerdown", (e) => {
    const coords = getSvgCoordinates(e);
    const pts = curves[activeChannel];

    let foundIdx = null;
    pts.forEach((p, idx) => {
      const dist = Math.hypot(p.x - coords.x, p.y - coords.y);
      if (dist < 15) foundIdx = idx;
    });

    if (e.button === 2) {
      if (foundIdx !== null && foundIdx !== 0 && foundIdx !== pts.length - 1) {
        pts.splice(foundIdx, 1);
        updateChannelLut(activeChannel);
        requestRender();
      }
      return;
    }

    if (foundIdx !== null) {
      draggedPointIdx = foundIdx;
    } else {
      pts.push({ x: coords.x, y: coords.y });
      pts.sort((a, b) => a.x - b.x);
      draggedPointIdx = pts.findIndex(p => p.x === coords.x && p.y === coords.y);
      updateChannelLut(activeChannel);
      requestRender();
    }
  });

  window.addEventListener("pointermove", (e) => {
    if (draggedPointIdx === null) return;
    const coords = getSvgCoordinates(e);
    const pts = curves[activeChannel];

    if (draggedPointIdx === 0) {
      pts[0].y = coords.y;
    } else if (draggedPointIdx === pts.length - 1) {
      pts[pts.length - 1].y = coords.y;
    } else {
      const prevX = pts[draggedPointIdx - 1].x + 2;
      const nextX = pts[draggedPointIdx + 1].x - 2;
      pts[draggedPointIdx].x = Math.max(prevX, Math.min(nextX, coords.x));
      pts[draggedPointIdx].y = coords.y;
    }

    updateChannelLut(activeChannel);
    requestRender();
  });

  window.addEventListener("pointerup", () => {
    draggedPointIdx = null;
  });

  els.curveSvg.addEventListener("contextmenu", e => e.preventDefault());

  // Channel Tabs
  document.querySelectorAll(".channel-tab").forEach(tab => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".channel-tab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      activeChannel = tab.dataset.channel;
      renderCurveSvg();
    });
  });

  // Reset Tone Curve
  els.btnResetCurve.addEventListener("click", () => {
    curves[activeChannel] = [{ x: 0, y: 0 }, { x: 255, y: 255 }];
    updateChannelLut(activeChannel);
    requestRender();
  });

  // Standard Sliders
  const bindSlider = (el, valEl, key, suffix = "") => {
    if (!el) return;
    el.addEventListener("input", (e) => {
      state[key] = parseFloat(e.target.value);
      if (valEl) valEl.textContent = `${e.target.value}${suffix}`;
      requestRender();
    });
  };

  bindSlider(els.sliderBrightness, els.valBrightness, "brightness");
  bindSlider(els.sliderContrast, els.valContrast, "contrast");
  bindSlider(els.sliderSaturation, els.valSaturation, "saturation");
  bindSlider(els.sliderHue, els.valHue, "hue", "°");
  bindSlider(els.sliderGamma, els.valGamma, "gamma");
  bindSlider(els.sliderVignette, els.valVignette, "vignette");
  bindSlider(els.sliderBlur, els.valBlur, "blur");
  bindSlider(els.sliderSharpen, els.valSharpen, "sharpen");
  bindSlider(els.sliderUnsharpAmount, els.valUnsharpAmount, "unsharpAmount");
  bindSlider(els.sliderUnsharpRadius, els.valUnsharpRadius, "unsharpRadius");
  bindSlider(els.sliderBilateralSpatial, els.valBilateralSpatial, "bilateralSpatial");
  bindSlider(els.sliderBilateralRange, els.valBilateralRange, "bilateralRange");

  // Lens Optics & Chromatic Aberration Sliders
  bindSlider(els.sliderLensDistortion, els.valLensDistortion, "lensK1");
  bindSlider(els.sliderChromaticAberration, els.valChromaticAberration, "chromaticAberration");
  bindSlider(els.sliderCaAngle, els.valCaAngle, "caAngle", "°");

  // Lens Optics Presets
  if (els.opticsFisheye) {
    els.opticsFisheye.addEventListener("click", () => {
      state.lensK1 = -0.25;
      state.chromaticAberration = 0.008;
      state.caAngle = 0.0;
      syncControls();
      requestRender();
    });
  }
  if (els.opticsPincushion) {
    els.opticsPincushion.addEventListener("click", () => {
      state.lensK1 = 0.22;
      state.chromaticAberration = 0.004;
      state.caAngle = 0.0;
      syncControls();
      requestRender();
    });
  }
  if (els.opticsAnamorphic) {
    els.opticsAnamorphic.addEventListener("click", () => {
      state.lensK1 = -0.06;
      state.chromaticAberration = 0.015;
      state.caAngle = 90.0;
      syncControls();
      requestRender();
    });
  }
  if (els.opticsRetroLens) {
    els.opticsRetroLens.addEventListener("click", () => {
      state.lensK1 = -0.15;
      state.chromaticAberration = 0.020;
      state.caAngle = 45.0;
      syncControls();
      requestRender();
    });
  }
  if (els.btnResetOptics) {
    els.btnResetOptics.addEventListener("click", () => {
      state.lensK1 = 0.0;
      state.chromaticAberration = 0.0;
      state.caAngle = 0.0;
      syncControls();
      requestRender();
    });
  }

  // ── OKLCH Perceptual Color Sliders ──────────────────────────────────────
  // Lightness: slider -100..100  → state -1.0..1.0
  if (els.oklchLightness) {
    els.oklchLightness.addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      state.oklchLightness = v / 100.0;
      if (els.oklchLightnessVal) els.oklchLightnessVal.textContent = v;
      requestRender();
    });
  }
  // Chroma: slider 0..300  → state 0.0..3.0
  if (els.oklchChroma) {
    els.oklchChroma.addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      state.oklchChroma = v / 100.0;
      if (els.oklchChromaVal) els.oklchChromaVal.textContent = (v / 100).toFixed(2);
      requestRender();
    });
  }
  // Hue Rotation: slider -180..180 → state degrees
  if (els.oklchHueRotation) {
    els.oklchHueRotation.addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      state.oklchHueRotation = v;
      if (els.oklchHueRotationVal) els.oklchHueRotationVal.textContent = `${v}°`;
      requestRender();
    });
  }
  // Selective Hue Center: slider 0..360 → state degrees
  if (els.oklchSelHueCenter) {
    els.oklchSelHueCenter.addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      state.oklchSelHueCenter = v;
      if (els.oklchSelHueCenterVal) els.oklchSelHueCenterVal.textContent = `${v}°`;
      requestRender();
    });
  }
  // Selective Hue Range: slider 0..90 → state degrees
  if (els.oklchSelHueRange) {
    els.oklchSelHueRange.addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      state.oklchSelHueRange = v;
      if (els.oklchSelHueRangeVal) els.oklchSelHueRangeVal.textContent = `${v}°`;
      requestRender();
    });
  }
  // Selective Chroma Boost: slider 0..300 → state 0.0..3.0
  if (els.oklchSelChromaBoost) {
    els.oklchSelChromaBoost.addEventListener("input", (e) => {
      const v = parseFloat(e.target.value);
      state.oklchSelChromaBoost = v / 100.0;
      if (els.oklchSelChromaBoostVal) els.oklchSelChromaBoostVal.textContent = (v / 100).toFixed(2);
      requestRender();
    });
  }
  // Reset OKLCH button
  if (els.resetOklch) {
    els.resetOklch.addEventListener("click", () => {
      state.oklchLightness = 0.0;
      state.oklchChroma = 1.0;
      state.oklchHueRotation = 0.0;
      state.oklchSelHueCenter = 0.0;
      state.oklchSelHueRange = 30.0;
      state.oklchSelChromaBoost = 1.0;
      syncControls();
      requestRender();
    });
  }

  // Toggles
  const bindToggle = (btn, key) => {
    if (!btn) return;
    btn.addEventListener("click", () => {
      state[key] = !state[key];
      btn.classList.toggle("active", state[key]);
      requestRender();
    });
  };

  bindToggle(els.btnGrayscale, "grayscale");
  bindToggle(els.btnSepia, "sepia");
  bindToggle(els.btnInvert, "invert");

  // Instant Kernels
  els.btnSobel.addEventListener("click", () => {
    if (mainThreadProcessor) {
      mainThreadProcessor.sobel_edges();
      mainThreadProcessor.commit_as_base_with_label("Sobel Edges");
      const ptr = mainThreadProcessor.pixel_ptr();
      const len = mainThreadProcessor.pixel_len();
      ctx.putImageData(new ImageData(new Uint8ClampedArray(wasmModule.memory.buffer, ptr, len), canvas.width, canvas.height), 0, 0);
      updateHistoryUI(
        mainThreadProcessor.can_undo(),
        mainThreadProcessor.can_redo(),
        mainThreadProcessor.history_count(),
        mainThreadProcessor.history_cursor(),
        mainThreadProcessor.history_json()
      );
    }
  });

  els.btnEmboss.addEventListener("click", () => {
    if (mainThreadProcessor) {
      mainThreadProcessor.emboss();
      mainThreadProcessor.commit_as_base_with_label("Emboss");
      const ptr = mainThreadProcessor.pixel_ptr();
      const len = mainThreadProcessor.pixel_len();
      ctx.putImageData(new ImageData(new Uint8ClampedArray(wasmModule.memory.buffer, ptr, len), canvas.width, canvas.height), 0, 0);
      updateHistoryUI(
        mainThreadProcessor.can_undo(),
        mainThreadProcessor.can_redo(),
        mainThreadProcessor.history_count(),
        mainThreadProcessor.history_cursor(),
        mainThreadProcessor.history_json()
      );
    }
  });

  // Geometry
  els.btnFlipH.addEventListener("click", () => {
    if (state.workerEnabled && worker && workerReady) {
      worker.postMessage({ type: "TRANSFORM", payload: { action: "FLIP_H" } });
    } else if (mainThreadProcessor) {
      mainThreadProcessor.flip_horizontal();
      mainThreadProcessor.push_history("Flip Horizontal");
      applyFilters();
      updateHistoryUI(
        mainThreadProcessor.can_undo(),
        mainThreadProcessor.can_redo(),
        mainThreadProcessor.history_count(),
        mainThreadProcessor.history_cursor(),
        mainThreadProcessor.history_json()
      );
    }
  });

  els.btnFlipV.addEventListener("click", () => {
    if (state.workerEnabled && worker && workerReady) {
      worker.postMessage({ type: "TRANSFORM", payload: { action: "FLIP_V" } });
    } else if (mainThreadProcessor) {
      mainThreadProcessor.flip_vertical();
      mainThreadProcessor.push_history("Flip Vertical");
      applyFilters();
      updateHistoryUI(
        mainThreadProcessor.can_undo(),
        mainThreadProcessor.can_redo(),
        mainThreadProcessor.history_count(),
        mainThreadProcessor.history_cursor(),
        mainThreadProcessor.history_json()
      );
    }
  });

  els.btnRotate90.addEventListener("click", () => {
    if (state.workerEnabled && worker && workerReady) {
      worker.postMessage({ type: "TRANSFORM", payload: { action: "ROTATE_90" } });
    } else if (mainThreadProcessor) {
      mainThreadProcessor.rotate_90();
      mainThreadProcessor.push_history("Rotate 90° CW");
      canvas.width = mainThreadProcessor.width();
      canvas.height = mainThreadProcessor.height();
      splitCanvas.width = canvas.width;
      splitCanvas.height = canvas.height;
      els.imageDimensions.textContent = `${canvas.width} × ${canvas.height}`;
      applyFilters();
      updateHistoryUI(
        mainThreadProcessor.can_undo(),
        mainThreadProcessor.can_redo(),
        mainThreadProcessor.history_count(),
        mainThreadProcessor.history_cursor(),
        mainThreadProcessor.history_json()
      );
    }
  });

  // 3D LUT File Loading & Preset Selection
  function loadCubeContent(content, filename = "Custom .CUBE") {
    if (state.workerEnabled && worker && workerReady) {
      worker.postMessage({ type: "LOAD_3D_LUT", payload: { content } });
    } else if (mainThreadProcessor) {
      const success = mainThreadProcessor.load_3d_lut_cube(content);
      if (!success) {
        alert("Failed to parse .cube LUT file.");
        return;
      }
    }
    state.lut3dActive = true;
    state.lut3dCustomLoaded = true;
    state.lut3dPreset = null;
    state.lut3dCustomName = filename;

    document.querySelectorAll("[data-lut]").forEach((b) => b.classList.remove("active"));
    if (els.lut3dStatusBadge) {
      els.lut3dStatusBadge.textContent = filename.replace(/\.cube$/i, "");
      els.lut3dStatusBadge.classList.add("active-lut");
    }
    if (els.btnClearLut) {
      els.btnClearLut.style.display = "block";
      els.btnClearLut.textContent = `Clear ${filename}`;
    }
    requestRender();
  }

  // 3D LUT Preset Pills
  document.querySelectorAll("[data-lut]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-lut]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const lut = btn.dataset.lut;
      state.lut3dPreset = lut;
      state.lut3dCustomLoaded = false;
      if (els.btnClearLut) els.btnClearLut.style.display = "none";

      if (lut === "none") {
        state.lut3dActive = false;
        if (els.lut3dStatusBadge) {
          els.lut3dStatusBadge.textContent = "Inactive";
          els.lut3dStatusBadge.classList.remove("active-lut");
        }
        if (state.workerEnabled && worker && workerReady) {
          worker.postMessage({ type: "CLEAR_3D_LUT" });
        } else if (mainThreadProcessor) {
          mainThreadProcessor.clear_3d_lut();
        }
      } else {
        state.lut3dActive = true;
        if (els.lut3dStatusBadge) {
          els.lut3dStatusBadge.textContent = btn.textContent;
          els.lut3dStatusBadge.classList.add("active-lut");
        }
        if (state.workerEnabled && worker && workerReady) {
          worker.postMessage({ type: "SET_3D_LUT_PRESET", payload: { preset: lut } });
        } else if (mainThreadProcessor) {
          mainThreadProcessor.set_3d_lut_preset(lut);
        }
      }
      requestRender();
    });
  });

  // 3D LUT Intensity Slider
  if (els.sliderLutIntensity) {
    els.sliderLutIntensity.addEventListener("input", (e) => {
      const val = parseFloat(e.target.value);
      state.lut3dIntensity = val;
      if (els.valLutIntensity) els.valLutIntensity.textContent = `${Math.round(val * 100)}%`;
      if (state.workerEnabled && worker && workerReady) {
        worker.postMessage({ type: "SET_3D_LUT_INTENSITY", payload: { intensity: val } });
      } else if (mainThreadProcessor) {
        mainThreadProcessor.set_3d_lut_intensity(val);
      }
      requestRender();
    });
  }

  // 3D LUT Upload
  if (els.lutUpload) {
    els.lutUpload.addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (evt) => {
        loadCubeContent(evt.target.result, file.name);
      };
      reader.readAsText(file);
      e.target.value = "";
    });
  }

  // 3D LUT Clear Button
  if (els.btnClearLut) {
    els.btnClearLut.addEventListener("click", () => {
      state.lut3dActive = false;
      state.lut3dCustomLoaded = false;
      state.lut3dPreset = "none";
      state.lut3dCustomName = null;
      els.btnClearLut.style.display = "none";

      const noneBtn = document.querySelector('[data-lut="none"]');
      if (noneBtn) {
        document.querySelectorAll("[data-lut]").forEach((b) => b.classList.remove("active"));
        noneBtn.classList.add("active");
      }
      if (els.lut3dStatusBadge) {
        els.lut3dStatusBadge.textContent = "Inactive";
        els.lut3dStatusBadge.classList.remove("active-lut");
      }
      if (state.workerEnabled && worker && workerReady) {
        worker.postMessage({ type: "CLEAR_3D_LUT" });
      } else if (mainThreadProcessor) {
        mainThreadProcessor.clear_3d_lut();
      }
      requestRender();
    });
  }

  // Presets
  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.preset;
      if (!p) return;
      resetState();
      switch (p) {
        case "s-curve":
          curves.master = [{ x: 0, y: 0 }, { x: 64, y: 40 }, { x: 192, y: 215 }, { x: 255, y: 255 }];
          state.saturation = 1.15;
          break;
        case "matte-fade":
          curves.master = [{ x: 0, y: 35 }, { x: 75, y: 70 }, { x: 180, y: 190 }, { x: 255, y: 220 }];
          state.contrast = 10;
          state.saturation = 0.9;
          break;
        case "portrait-soft":
          state.bilateralSpatial = 2.4;
          state.bilateralRange = 45.0;
          state.contrast = 8;
          state.brightness = 6;
          state.saturation = 1.15;
          break;
        case "cinema-punch":
          curves.master = [{ x: 0, y: 0 }, { x: 70, y: 45 }, { x: 185, y: 210 }, { x: 255, y: 255 }];
          state.unsharpAmount = 1.8;
          state.unsharpRadius = 1.6;
          state.saturation = 1.35;
          state.vignette = 0.45;
          break;
        case "cyberpunk":
          curves.r = [{ x: 0, y: 0 }, { x: 128, y: 90 }, { x: 255, y: 255 }];
          curves.b = [{ x: 0, y: 20 }, { x: 128, y: 160 }, { x: 255, y: 255 }];
          state.contrast = 25;
          state.saturation = 1.8;
          state.hue = 290;
          state.vignette = 0.4;
          break;
        case "vintage":
          state.sepia = true;
          state.contrast = 15;
          state.gamma = 1.2;
          state.vignette = 0.5;
          break;
        case "dramatic-bw":
          state.grayscale = true;
          state.contrast = 40;
          state.unsharpAmount = 1.4;
          state.vignette = 0.6;
          break;
        case "crisp-hdr":
          state.contrast = 20;
          state.saturation = 1.4;
          state.unsharpAmount = 1.6;
          state.unsharpRadius = 1.2;
          break;
      }
      updateAllLuts();
      syncControls();
      requestRender();
      const label = `Preset: ${p}`;
      if (state.workerEnabled && worker && workerReady) {
        worker.postMessage({ type: "PUSH_HISTORY", payload: { label } });
      } else if (mainThreadProcessor) {
        mainThreadProcessor.push_history(label);
        updateHistoryUI(
          mainThreadProcessor.can_undo(),
          mainThreadProcessor.can_redo(),
          mainThreadProcessor.history_count(),
          mainThreadProcessor.history_cursor(),
          mainThreadProcessor.history_json()
        );
      }
    });
  });

  // Reset
  els.btnReset.addEventListener("click", () => {
    resetState();
    updateAllLuts();
    syncControls();
    if (mainThreadProcessor) mainThreadProcessor.reset_to_base();
    requestRender();
    const label = "Reset Parameters";
    if (state.workerEnabled && worker && workerReady) {
      worker.postMessage({ type: "PUSH_HISTORY", payload: { label } });
    } else if (mainThreadProcessor) {
      mainThreadProcessor.push_history(label);
      updateHistoryUI(
        mainThreadProcessor.can_undo(),
        mainThreadProcessor.can_redo(),
        mainThreadProcessor.history_count(),
        mainThreadProcessor.history_cursor(),
        mainThreadProcessor.history_json()
      );
    }
  });

  // Export
  els.btnDownload.addEventListener("click", () => {
    const link = document.createElement("a");
    link.download = `rust-filtered-${Date.now()}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
  });

  // Benchmark
  els.btnBenchmark.addEventListener("click", runBenchmark);
  els.btnSample.addEventListener("click", loadSampleProceduralImage);

  // File Upload & Drag-and-Drop
  els.imageUpload.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (file) handleImageFile(file);
  });

  els.dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    els.dropZone.classList.add("drag-hover");
  });

  els.dropZone.addEventListener("dragleave", () => {
    els.dropZone.classList.remove("drag-hover");
  });

  els.dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    els.dropZone.classList.remove("drag-hover");
    const file = e.dataTransfer.files[0];
    if (file) {
      if (file.name.endsWith(".cube") || file.name.endsWith(".3dl")) {
        const reader = new FileReader();
        reader.onload = (evt) => loadCubeContent(evt.target.result, file.name);
        reader.readAsText(file);
      } else if (file.type.startsWith("image/")) {
        handleImageFile(file);
      }
    }
  });

  // Split View Divider
  els.toggleSplitView.addEventListener("change", (e) => {
    state.splitView = e.target.checked;
    els.splitContainer.style.display = state.splitView ? "block" : "none";
    updateSplitView();
  });
}

function updateSplitView() {
  if (!state.splitView) return;
  const w = canvas.width;
  const clipWidth = w * state.splitPos;
  splitCanvas.style.clipPath = `polygon(0 0, ${clipWidth}px 0, ${clipWidth}px 100%, 0 100%)`;
  els.splitDivider.style.left = `${state.splitPos * 100}%`;
}

function handleImageFile(file) {
  const reader = new FileReader();
  reader.onload = (event) => {
    const img = new Image();
    img.onload = () => setupImage(img);
    img.src = event.target.result;
  };
  reader.readAsDataURL(file);
}

function resetState() {
  state.brightness = 0;
  state.contrast = 0;
  state.saturation = 1.0;
  state.hue = 0;
  state.gamma = 1.0;
  state.vignette = 0.0;
  state.blur = 0.0;
  state.sharpen = 0.0;
  state.unsharpAmount = 0.0;
  state.unsharpRadius = 1.0;
  state.bilateralSpatial = 0.0;
  state.bilateralRange = 30.0;
  state.lut3dPreset = "none";
  state.lut3dIntensity = 1.0;
  state.lut3dActive = false;
  state.lut3dCustomLoaded = false;
  state.lut3dCustomName = null;
  state.sepia = false;
  state.invert = false;
  state.grayscale = false;
  state.lensK1 = 0.0;
  state.chromaticAberration = 0.0;
  state.caAngle = 0.0;
  state.oklchLightness = 0.0;
  state.oklchChroma = 1.0;
  state.oklchHueRotation = 0.0;
  state.oklchSelHueCenter = 0.0;
  state.oklchSelHueRange = 30.0;
  state.oklchSelChromaBoost = 1.0;

  curves.master = [{ x: 0, y: 0 }, { x: 255, y: 255 }];
  curves.r = [{ x: 0, y: 0 }, { x: 255, y: 255 }];
  curves.g = [{ x: 0, y: 0 }, { x: 255, y: 255 }];
  curves.b = [{ x: 0, y: 0 }, { x: 255, y: 255 }];
}

function syncControls() {
  els.sliderBrightness.value = state.brightness;
  els.valBrightness.textContent = state.brightness;
  els.sliderContrast.value = state.contrast;
  els.valContrast.textContent = state.contrast;
  els.sliderSaturation.value = state.saturation;
  els.valSaturation.textContent = state.saturation;
  els.sliderHue.value = state.hue;
  els.valHue.textContent = `${state.hue}°`;
  els.sliderGamma.value = state.gamma;
  els.valGamma.textContent = state.gamma;
  els.sliderVignette.value = state.vignette;
  els.valVignette.textContent = state.vignette;
  els.sliderBlur.value = state.blur;
  els.valBlur.textContent = state.blur;
  els.sliderSharpen.value = state.sharpen;
  els.valSharpen.textContent = state.sharpen;
  els.sliderUnsharpAmount.value = state.unsharpAmount;
  els.valUnsharpAmount.textContent = state.unsharpAmount;
  els.sliderUnsharpRadius.value = state.unsharpRadius;
  els.valUnsharpRadius.textContent = state.unsharpRadius;
  els.sliderBilateralSpatial.value = state.bilateralSpatial;
  els.valBilateralSpatial.textContent = state.bilateralSpatial;
  els.sliderBilateralRange.value = state.bilateralRange;
  els.valBilateralRange.textContent = state.bilateralRange;

  if (els.sliderLensDistortion) {
    els.sliderLensDistortion.value = state.lensK1;
    if (els.valLensDistortion) els.valLensDistortion.textContent = state.lensK1.toFixed(2);
  }
  if (els.sliderChromaticAberration) {
    els.sliderChromaticAberration.value = state.chromaticAberration;
    if (els.valChromaticAberration) els.valChromaticAberration.textContent = state.chromaticAberration.toFixed(3);
  }
  if (els.sliderCaAngle) {
    els.sliderCaAngle.value = state.caAngle;
    if (els.valCaAngle) els.valCaAngle.textContent = `${Math.round(state.caAngle)}°`;
  }

  if (els.oklchLightness) {
    const v = Math.round(state.oklchLightness * 100);
    els.oklchLightness.value = v;
    if (els.oklchLightnessVal) els.oklchLightnessVal.textContent = String(v);
  }
  if (els.oklchChroma) {
    const v = Math.round(state.oklchChroma * 100);
    els.oklchChroma.value = v;
    if (els.oklchChromaVal) els.oklchChromaVal.textContent = state.oklchChroma.toFixed(2);
  }
  if (els.oklchHueRotation) {
    els.oklchHueRotation.value = state.oklchHueRotation;
    if (els.oklchHueRotationVal) els.oklchHueRotationVal.textContent = `${state.oklchHueRotation}°`;
  }
  if (els.oklchSelHueCenter) {
    els.oklchSelHueCenter.value = state.oklchSelHueCenter;
    if (els.oklchSelHueCenterVal) els.oklchSelHueCenterVal.textContent = `${state.oklchSelHueCenter}°`;
  }
  if (els.oklchSelHueRange) {
    els.oklchSelHueRange.value = state.oklchSelHueRange;
    if (els.oklchSelHueRangeVal) els.oklchSelHueRangeVal.textContent = `${state.oklchSelHueRange}°`;
  }
  if (els.oklchSelChromaBoost) {
    const v = Math.round(state.oklchSelChromaBoost * 100);
    els.oklchSelChromaBoost.value = v;
    if (els.oklchSelChromaBoostVal) els.oklchSelChromaBoostVal.textContent = state.oklchSelChromaBoost.toFixed(2);
  }

  if (els.sliderLutIntensity) {
    els.sliderLutIntensity.value = state.lut3dIntensity;
    if (els.valLutIntensity) els.valLutIntensity.textContent = `${Math.round(state.lut3dIntensity * 100)}%`;
  }
  if (els.lut3dStatusBadge) {
    els.lut3dStatusBadge.textContent = state.lut3dActive ? (state.lut3dCustomName || state.lut3dPreset) : "Inactive";
    els.lut3dStatusBadge.classList.toggle("active-lut", state.lut3dActive);
  }
  document.querySelectorAll("[data-lut]").forEach((b) => {
    b.classList.toggle("active", b.dataset.lut === state.lut3dPreset);
  });
  if (els.btnClearLut) {
    els.btnClearLut.style.display = state.lut3dCustomLoaded ? "block" : "none";
  }

  if (els.toggleSimd) els.toggleSimd.checked = state.simdEnabled;
  if (els.toggleWorker) els.toggleWorker.checked = state.workerEnabled;

  els.btnGrayscale.classList.toggle("active", state.grayscale);
  els.btnSepia.classList.toggle("active", state.sepia);
  els.btnInvert.classList.toggle("active", state.invert);
}

// Start application
setupEventListeners();
bootstrap();
initCloudSync({
  state,
  curves,
  resetState,
  updateAllLuts,
  syncControls,
  requestRender,
  loadImageElement: setupImage,
  getImageSnapshotData: () => ({
    rawData: originalRawData,
    width: canvas.width,
    height: canvas.height,
    maskEnabled: state.workerEnabled && workerReady
      ? latestMaskActive
      : (mainThreadProcessor ? mainThreadProcessor.is_mask_enabled() : false),
    maskBytes: state.workerEnabled && workerReady
      ? latestMaskBytes
      : (mainThreadProcessor ? mainThreadProcessor.get_mask() : null),
  }),
  pushHistoryLabel: (label) => {
    if (state.workerEnabled && worker && workerReady) {
      worker.postMessage({ type: "PUSH_HISTORY", payload: { label } });
    } else if (mainThreadProcessor) {
      mainThreadProcessor.push_history(label);
      updateHistoryUI(
        mainThreadProcessor.can_undo(),
        mainThreadProcessor.can_redo(),
        mainThreadProcessor.history_count(),
        mainThreadProcessor.history_cursor(),
        mainThreadProcessor.history_json()
      );
    }
  },
});
