import path from "node:path";
import { z } from "zod";

const curvePointSchema = z.object({
  x: z.number().min(0).max(255),
  y: z.number().min(0).max(255),
});

export const toneCurvesSchema = z.object({
  master: z.array(curvePointSchema).min(2).max(32),
  r: z.array(curvePointSchema).min(2).max(32),
  g: z.array(curvePointSchema).min(2).max(32),
  b: z.array(curvePointSchema).min(2).max(32),
});

export const filterStateSchema = z.object({
  brightness: z.number().min(-255).max(255).optional(),
  contrast: z.number().min(-255).max(255).optional(),
  saturation: z.number().min(0).max(5).optional(),
  hue: z.number().min(-360).max(360).optional(),
  gamma: z.number().min(0.1).max(5).optional(),
  vignette: z.number().min(0).max(2).optional(),
  blur: z.number().min(0).max(50).optional(),
  sharpen: z.number().min(0).max(10).optional(),
  unsharpAmount: z.number().min(0).max(10).optional(),
  unsharpRadius: z.number().min(0.1).max(20).optional(),
  bilateralSpatial: z.number().min(0).max(20).optional(),
  bilateralRange: z.number().min(0.1).max(255).optional(),
  lut3dPreset: z.string().max(120).optional(),
  lut3dIntensity: z.number().min(0).max(1).optional(),
  lut3dActive: z.boolean().optional(),
  lut3dCustomLoaded: z.boolean().optional(),
  lut3dCustomName: z.string().max(160).nullable().optional(),
  lensK1: z.number().min(-1).max(1).optional(),
  chromaticAberration: z.number().min(-0.2).max(0.2).optional(),
  caAngle: z.number().min(-360).max(360).optional(),
  simdEnabled: z.boolean().optional(),
  workerEnabled: z.boolean().optional(),
  sepia: z.boolean().optional(),
  invert: z.boolean().optional(),
  grayscale: z.boolean().optional(),
  splitView: z.boolean().optional(),
  splitPos: z.number().min(0).max(1).optional(),
  // OKLCH perceptual parameters
  oklchLightness: z.number().min(-1).max(1).optional(),
  oklchChroma: z.number().min(0).max(3).optional(),
  oklchHueRotation: z.number().min(-180).max(180).optional(),
  oklchSelHueCenter: z.number().min(0).max(360).optional(),
  oklchSelHueRange: z.number().min(0).max(90).optional(),
  oklchSelChromaBoost: z.number().min(0).max(3).optional(),
});

export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(160),
  width: z.number().int().positive().max(16384),
  height: z.number().int().positive().max(16384),
  sourceStoragePath: z.string().min(1).max(512),
  maskStoragePath: z.string().min(1).max(512).nullable().optional(),
  maskEnabled: z.boolean().default(false),
  activeLutId: z.string().uuid().nullable().optional(),
  filterState: filterStateSchema.default({}),
  toneCurves: toneCurvesSchema.optional(),
  isPublic: z.boolean().default(false),
});

export const updateProjectSchema = createProjectSchema.partial();

export const createSnapshotSchema = z.object({
  cursorIndex: z.number().int().min(0).max(2_147_483_647),
  label: z.string().trim().min(1).max(120),
  filterState: filterStateSchema,
  toneCurves: toneCurvesSchema,
  maskStoragePath: z.string().min(1).max(512).nullable().optional(),
});

export const createPresetSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).default(""),
  filterState: filterStateSchema,
  toneCurves: toneCurvesSchema,
  isPublic: z.boolean().default(false),
});

export const createLutSchema = z.object({
  title: z.string().trim().min(1).max(120),
  lutSize: z.number().int().min(2).max(65),
  storagePath: z.string().min(1).max(512),
  fileBytes: z.number().int().positive().max(10 * 1024 * 1024),
  isPublic: z.boolean().default(false),
});

/**
 * Validates that a Firebase Storage object path is safe (no traversal, null bytes,
 * backslashes, double slashes, or leading/trailing slashes) and resides strictly
 * under `users/${uid}/${category}/`.
 */
export function isSafeUserStoragePath(storagePath, uid, category) {
  if (typeof storagePath !== "string" || typeof uid !== "string" || !uid) {
    return false;
  }
  if (
    uid.includes("/") ||
    uid.includes("\\") ||
    uid.includes("..") ||
    /[\x00-\x1f\x7f]/.test(uid)
  ) {
    return false;
  }
  if (
    storagePath.length === 0 ||
    storagePath.startsWith("/") ||
    storagePath.endsWith("/") ||
    storagePath.includes("\\") ||
    storagePath.includes("//") ||
    /[\x00-\x1f\x7f]/.test(storagePath)
  ) {
    return false;
  }
  const segments = storagePath.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return false;
  }
  if (path.posix.normalize(storagePath) !== storagePath) {
    return false;
  }
  const expectedPrefix = `users/${uid}/${category}/`;
  return storagePath.startsWith(expectedPrefix) && storagePath.length > expectedPrefix.length;
}

const uuidSchema = z.string().uuid();

/**
 * Express middleware that validates a UUID route parameter, returning 400 on invalid format.
 */
export function validateUuidParam(paramName = "id") {
  return (req, res, next) => {
    const parsed = uuidSchema.safeParse(req.params[paramName]);
    if (!parsed.success) {
      return res.status(400).json({
        error: `Invalid ${paramName} parameter: expected UUID`,
      });
    }
    return next();
  };
}

function parseNonNegIntQuery(raw) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    return null;
  }
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Parses and bounds `?limit=` and `?offset=` query parameters.
 */
export function parsePagination(queryParams, { defaultLimit = 100, maxLimit = 100 } = {}) {
  const rawLimit = queryParams?.limit;
  const rawOffset = queryParams?.offset;

  let limit = defaultLimit;
  if (rawLimit !== undefined && rawLimit !== "") {
    const n = parseNonNegIntQuery(rawLimit);
    if (n === null || n < 1 || n > maxLimit) {
      return { success: false, error: `limit must be an integer between 1 and ${maxLimit}` };
    }
    limit = n;
  }

  let offset = 0;
  if (rawOffset !== undefined && rawOffset !== "") {
    const n = parseNonNegIntQuery(rawOffset);
    if (n === null || n < 0 || n > 100_000) {
      return { success: false, error: "offset must be an integer between 0 and 100000" };
    }
    offset = n;
  }

  return { success: true, limit, offset };
}

/**
 * Express middleware that validates `req.body` against a Zod schema.
 */
export function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: "Validation failed",
        details: parsed.error.flatten(),
      });
    }
    req.validated = parsed.data;
    return next();
  };
}
