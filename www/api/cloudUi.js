import {
  apiClient,
  fetchStorageBlob,
  getFirebaseStatus,
  onAuthChanged,
  signInWithEmail,
  signInWithGoogle,
  signOutUser,
  signUpWithEmail,
  uploadProjectAsset,
} from "./firebase.js";

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function buildFilterPayload(state) {
  return {
    brightness: state.brightness,
    contrast: state.contrast,
    saturation: state.saturation,
    hue: state.hue,
    gamma: state.gamma,
    vignette: state.vignette,
    blur: state.blur,
    sharpen: state.sharpen,
    unsharpAmount: state.unsharpAmount,
    unsharpRadius: state.unsharpRadius,
    bilateralSpatial: state.bilateralSpatial,
    bilateralRange: state.bilateralRange,
    lut3dPreset: state.lut3dPreset || "none",
    lut3dIntensity: state.lut3dIntensity,
    lensK1: state.lensK1,
    chromaticAberration: state.chromaticAberration,
    caAngle: state.caAngle,
    sepia: state.sepia,
    invert: state.invert,
    grayscale: state.grayscale,
    oklchLightness: state.oklchLightness,
    oklchChroma: state.oklchChroma,
    oklchHueRotation: state.oklchHueRotation,
    oklchSelHueCenter: state.oklchSelHueCenter,
    oklchSelHueRange: state.oklchSelHueRange,
    oklchSelChromaBoost: state.oklchSelChromaBoost,
  };
}

function buildCurvesPayload(curves) {
  const clonePts = (arr) => arr.map((pt) => ({ x: pt.x, y: pt.y }));
  return {
    master: clonePts(curves.master),
    r: clonePts(curves.r),
    g: clonePts(curves.g),
    b: clonePts(curves.b),
  };
}

async function rawPixelsToPngBlob(rawData, width, height) {
  const tmp = document.createElement("canvas");
  tmp.width = width;
  tmp.height = height;
  const tmpCtx = tmp.getContext("2d");
  tmpCtx.putImageData(new ImageData(new Uint8ClampedArray(rawData), width, height), 0, 0);
  return new Promise((resolve, reject) => {
    tmp.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Failed to encode source image as PNG."));
    }, "image/png");
  });
}

function blobToImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to decode downloaded cloud image."));
    };
    img.src = url;
  });
}

/**
 * Initializes Firebase Auth login controls and Cloud Project/Preset sync UI.
 */
export function initCloudSync({
  state,
  curves,
  resetState,
  updateAllLuts,
  syncControls,
  requestRender,
  getImageSnapshotData,
  loadImageElement,
  pushHistoryLabel,
}) {
  const els = {
    badge: document.getElementById("cloudStatusBadge"),
    loggedOutBox: document.getElementById("cloudAuthLoggedOut"),
    loggedInBox: document.getElementById("cloudAuthLoggedIn"),
    btnGoogleSignIn: document.getElementById("btnGoogleSignIn"),
    cloudEmail: document.getElementById("cloudEmail"),
    cloudPassword: document.getElementById("cloudPassword"),
    btnEmailSignIn: document.getElementById("btnEmailSignIn"),
    btnEmailSignUp: document.getElementById("btnEmailSignUp"),
    cloudUserLabel: document.getElementById("cloudUserLabel"),
    btnSignOut: document.getElementById("btnSignOut"),
    cloudProjectName: document.getElementById("cloudProjectName"),
    btnSaveProject: document.getElementById("btnSaveCloudProject"),
    btnSavePreset: document.getElementById("btnSaveCloudPreset"),
    btnRefresh: document.getElementById("btnRefreshCloud"),
    itemList: document.getElementById("cloudItemList"),
    statusMsg: document.getElementById("cloudStatusMsg"),
  };

  if (!els.badge) return;

  let cachedProjects = [];
  let cachedPresets = [];

  function setStatus(message, tone = "") {
    if (!els.statusMsg) return;
    els.statusMsg.textContent = message;
    els.statusMsg.className = `cloud-status-msg ${tone}`.trim();
  }

  function applyLookState(filterState = {}, toneCurves = null, historyLabel = null) {
    resetState();
    Object.entries(filterState || {}).forEach(([k, v]) => {
      if (k in state && v !== undefined) {
        state[k] = v;
      }
    });
    if (toneCurves && Array.isArray(toneCurves.master)) {
      ["master", "r", "g", "b"].forEach((ch) => {
        if (Array.isArray(toneCurves[ch]) && toneCurves[ch].length >= 2) {
          curves[ch] = toneCurves[ch].map((p) => ({ x: p.x, y: p.y }));
        }
      });
    }
    updateAllLuts();
    syncControls();
    requestRender();
    if (historyLabel) {
      pushHistoryLabel(historyLabel);
    }
  }

  function renderCloudItems() {
    if (!els.itemList) return;
    if (!cachedProjects.length && !cachedPresets.length) {
      els.itemList.innerHTML = `<div class="history-empty text-muted">No saved cloud projects or presets</div>`;
      return;
    }

    const projectHtml = cachedProjects.map(
      (p) => `
        <div class="history-item cloud-row" data-cloud-kind="project" data-cloud-id="${escapeHtml(p.id)}">
          <span class="cloud-row-title">📁 ${escapeHtml(p.name)}</span>
          <span class="cloud-row-actions">
            <span class="history-item-badge">${p.width}×${p.height}</span>
            <button class="cloud-del-btn" data-del-kind="project" data-del-id="${escapeHtml(p.id)}" title="Delete project">✕</button>
          </span>
        </div>`
    );

    const presetHtml = cachedPresets.map(
      (pr) => `
        <div class="history-item cloud-row" data-cloud-kind="preset" data-cloud-id="${escapeHtml(pr.id)}">
          <span class="cloud-row-title">🎨 ${escapeHtml(pr.name)}</span>
          <span class="cloud-row-actions">
            <span class="history-item-badge">Preset</span>
            <button class="cloud-del-btn" data-del-kind="preset" data-del-id="${escapeHtml(pr.id)}" title="Delete preset">✕</button>
          </span>
        </div>`
    );

    els.itemList.innerHTML = [...projectHtml, ...presetHtml].join("");

    els.itemList.querySelectorAll(".cloud-del-btn").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const kind = btn.dataset.delKind;
        const id = btn.dataset.delId;
        try {
          setStatus(`Deleting ${kind}...`);
          if (kind === "project") await apiClient.deleteProject(id);
          else await apiClient.deletePreset(id);
          await refreshCloudList();
          setStatus(`Deleted ${kind}.`, "success");
        } catch (err) {
          setStatus(err.message || "Delete failed.", "error");
        }
      });
    });

    els.itemList.querySelectorAll(".cloud-row").forEach((row) => {
      row.addEventListener("click", async () => {
        const kind = row.dataset.cloudKind;
        const id = row.dataset.cloudId;
        if (kind === "preset") {
          const preset = cachedPresets.find((x) => x.id === id);
          if (!preset) return;
          applyLookState(preset.filterState, preset.toneCurves, `Cloud Preset: ${preset.name}`);
          setStatus(`Applied preset "${preset.name}".`, "success");
          return;
        }
        const project = cachedProjects.find((x) => x.id === id);
        if (!project) return;
        try {
          setStatus(`Downloading project "${project.name}"...`);
          const blob = await fetchStorageBlob(project.sourceStoragePath);
          const img = await blobToImage(blob);
          loadImageElement(img);
          applyLookState(project.filterState, project.toneCurves, `Cloud Project: ${project.name}`);
          setStatus(`Loaded project "${project.name}".`, "success");
        } catch (err) {
          setStatus(err.message || "Failed to load cloud project.", "error");
        }
      });
    });
  }

  async function refreshCloudList() {
    const status = getFirebaseStatus();
    if (!status.user) return;
    try {
      setStatus("Loading cloud projects and presets...");
      const [projRes, presetRes] = await Promise.all([
        apiClient.listProjects(),
        apiClient.listMyPresets(),
      ]);
      cachedProjects = projRes?.projects || [];
      cachedPresets = presetRes?.presets || [];
      renderCloudItems();
      setStatus(
        `Synced (${cachedProjects.length} projects, ${cachedPresets.length} presets).`,
        "success"
      );
    } catch (err) {
      setStatus(err.message || "Could not reach Cloud API.", "error");
    }
  }

  const initStatus = getFirebaseStatus();
  if (!initStatus.configured) {
    els.badge.textContent = "Local Only";
    [
      els.btnGoogleSignIn,
      els.cloudEmail,
      els.cloudPassword,
      els.btnEmailSignIn,
      els.btnEmailSignUp,
    ].forEach((el) => {
      if (el) el.disabled = true;
    });
    setStatus("Add VITE_FIREBASE_* keys to www/.env.local to enable Firebase Auth.");
    return;
  }

  onAuthChanged(async (user) => {
    const emuTag = initStatus.emulators ? " (Emu)" : "";
    if (user) {
      els.badge.textContent = `Signed In${emuTag}`;
      els.badge.classList.add("active-cloud");
      if (els.loggedOutBox) els.loggedOutBox.style.display = "none";
      if (els.loggedInBox) els.loggedInBox.style.display = "flex";
      if (els.cloudUserLabel) {
        els.cloudUserLabel.textContent = user.displayName || user.email || user.uid;
      }
      await refreshCloudList();
    } else {
      els.badge.textContent = `Signed Out${emuTag}`;
      els.badge.classList.remove("active-cloud");
      if (els.loggedOutBox) els.loggedOutBox.style.display = "flex";
      if (els.loggedInBox) els.loggedInBox.style.display = "none";
      cachedProjects = [];
      cachedPresets = [];
      renderCloudItems();
      setStatus("Sign in with Google or Email to sync projects & presets.");
    }
  });

  if (els.btnGoogleSignIn) {
    els.btnGoogleSignIn.addEventListener("click", async () => {
      try {
        setStatus("Opening Google sign-in...");
        await signInWithGoogle();
      } catch (err) {
        setStatus(err.message || "Google sign-in failed.", "error");
      }
    });
  }

  async function handleEmailAuth(mode) {
    const email = els.cloudEmail?.value.trim() || "";
    const password = els.cloudPassword?.value || "";
    if (!email || password.length < 6) {
      setStatus("Enter a valid email and password (min 6 chars).", "error");
      return;
    }
    try {
      setStatus(mode === "signup" ? "Creating Firebase account..." : "Signing in...");
      if (mode === "signup") await signUpWithEmail(email, password);
      else await signInWithEmail(email, password);
    } catch (err) {
      setStatus(err.message || "Authentication failed.", "error");
    }
  }

  if (els.btnEmailSignIn) {
    els.btnEmailSignIn.addEventListener("click", () => handleEmailAuth("signin"));
  }
  if (els.btnEmailSignUp) {
    els.btnEmailSignUp.addEventListener("click", () => handleEmailAuth("signup"));
  }
  if (els.btnSignOut) {
    els.btnSignOut.addEventListener("click", async () => {
      await signOutUser();
    });
  }
  if (els.btnRefresh) {
    els.btnRefresh.addEventListener("click", refreshCloudList);
  }

  if (els.btnSavePreset) {
    els.btnSavePreset.addEventListener("click", async () => {
      const name = els.cloudProjectName?.value.trim() || `Look ${new Date().toLocaleTimeString()}`;
      try {
        setStatus(`Saving preset "${name}"...`);
        await apiClient.createPreset({
          name,
          description: "Saved from RustWasm Studio",
          filterState: buildFilterPayload(state),
          toneCurves: buildCurvesPayload(curves),
          isPublic: false,
        });
        await refreshCloudList();
        setStatus(`Saved preset "${name}".`, "success");
      } catch (err) {
        setStatus(err.message || "Failed to save preset.", "error");
      }
    });
  }

  if (els.btnSaveProject) {
    els.btnSaveProject.addEventListener("click", async () => {
      const snapshot = getImageSnapshotData();
      if (!snapshot?.rawData || !snapshot.width || !snapshot.height) {
        setStatus("Load an image before saving a cloud project.", "error");
        return;
      }
      const name = els.cloudProjectName?.value.trim() || `Project ${new Date().toLocaleTimeString()}`;
      const projectId =
        typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}`;
      try {
        setStatus(`Uploading image & saving "${name}"...`);
        const pngBlob = await rawPixelsToPngBlob(snapshot.rawData, snapshot.width, snapshot.height);
        const sourceStoragePath = await uploadProjectAsset(
          projectId,
          "source.png",
          pngBlob,
          "image/png"
        );

        let maskStoragePath = null;
        if (snapshot.maskEnabled && snapshot.maskBytes?.some((v) => v > 0)) {
          maskStoragePath = await uploadProjectAsset(
            projectId,
            "mask.bin",
            snapshot.maskBytes,
            "application/octet-stream"
          );
        }

        await apiClient.createProject({
          name,
          width: snapshot.width,
          height: snapshot.height,
          sourceStoragePath,
          maskStoragePath,
          maskEnabled: Boolean(snapshot.maskEnabled && maskStoragePath),
          filterState: buildFilterPayload(state),
          toneCurves: buildCurvesPayload(curves),
          isPublic: false,
        });
        await refreshCloudList();
        setStatus(`Saved project "${name}".`, "success");
      } catch (err) {
        setStatus(err.message || "Failed to save cloud project.", "error");
      }
    });
  }
}
