import { Router } from "express";
import { ensureUserRecord, query, withTransaction } from "../db/pool.js";
import { requireAuth } from "../middleware/auth.js";
import {
  createProjectSchema,
  createSnapshotSchema,
  isSafeUserStoragePath,
  parsePagination,
  updateProjectSchema,
  validateBody,
  validateUuidParam,
} from "../validation/schemas.js";

const router = Router();
router.use(requireAuth);
router.param("id", validateUuidParam("id"));

const PROJECT_COLUMNS = `
  id, owner_uid AS "ownerUid", name, width, height,
  source_storage_path AS "sourceStoragePath",
  mask_storage_path AS "maskStoragePath",
  mask_enabled AS "maskEnabled",
  active_lut_id AS "activeLutId",
  filter_state AS "filterState",
  tone_curves AS "toneCurves",
  is_public AS "isPublic",
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;

function validateProjectStoragePaths(uid, { sourceStoragePath, maskStoragePath }) {
  const userPrefix = `users/${uid}/projects/`;
  if (
    sourceStoragePath !== undefined &&
    !isSafeUserStoragePath(sourceStoragePath, uid, "projects")
  ) {
    return `sourceStoragePath must be a valid path under ${userPrefix}`;
  }
  if (
    maskStoragePath !== undefined &&
    maskStoragePath !== null &&
    !isSafeUserStoragePath(maskStoragePath, uid, "projects")
  ) {
    return `maskStoragePath must be a valid path under ${userPrefix}`;
  }
  return null;
}

async function isLutAccessible(lutId, uid, executor) {
  const { rows } = await executor.query(
    `SELECT id FROM custom_luts
     WHERE id = $1 AND (owner_uid = $2 OR is_public = TRUE)`,
    [lutId, uid]
  );
  return rows.length > 0;
}

/** GET /v1/projects — list projects owned by authenticated user */
router.get("/", async (req, res, next) => {
  try {
    const page = parsePagination(req.query, { defaultLimit: 100, maxLimit: 100 });
    if (!page.success) {
      return res.status(400).json({ error: page.error });
    }
    const { rows } = await query(
      `SELECT ${PROJECT_COLUMNS}
       FROM projects
       WHERE owner_uid = $1
       ORDER BY updated_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user.uid, page.limit, page.offset]
    );
    res.json({ projects: rows });
  } catch (err) {
    next(err);
  }
});

/** GET /v1/projects/:id — fetch a single owned (or public) project */
router.get("/:id", async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT ${PROJECT_COLUMNS}
       FROM projects
       WHERE id = $1 AND (owner_uid = $2 OR is_public = TRUE)`,
      [req.params.id, req.user.uid]
    );
    if (!rows.length) {
      return res.status(404).json({ error: "Project not found" });
    }
    res.json({ project: rows[0] });
  } catch (err) {
    next(err);
  }
});

/** POST /v1/projects — create a new project */
router.post("/", validateBody(createProjectSchema), async (req, res, next) => {
  try {
    const p = req.validated;
    const pathError = validateProjectStoragePaths(req.user.uid, p);
    if (pathError) {
      return res.status(403).json({ error: pathError });
    }

    const outcome = await withTransaction(async (client) => {
      if (p.activeLutId !== undefined && p.activeLutId !== null) {
        const accessible = await isLutAccessible(p.activeLutId, req.user.uid, client);
        if (!accessible) {
          return { errorStatus: 400, errorMessage: "Invalid or inaccessible activeLutId" };
        }
      }

      await ensureUserRecord(req.user, client);

      const { rows } = await client.query(
        `INSERT INTO projects (
           owner_uid, name, width, height, source_storage_path,
           mask_storage_path, mask_enabled, active_lut_id,
           filter_state, tone_curves, is_public
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11)
         RETURNING ${PROJECT_COLUMNS}`,
        [
          req.user.uid,
          p.name,
          p.width,
          p.height,
          p.sourceStoragePath,
          p.maskStoragePath ?? null,
          p.maskEnabled,
          p.activeLutId ?? null,
          JSON.stringify(p.filterState ?? {}),
          JSON.stringify(p.toneCurves ?? {}),
          p.isPublic,
        ]
      );
      return { project: rows[0] };
    });

    if (outcome.errorStatus) {
      return res.status(outcome.errorStatus).json({ error: outcome.errorMessage });
    }
    res.status(201).json({ project: outcome.project });
  } catch (err) {
    next(err);
  }
});

/** PATCH /v1/projects/:id — update project state, curves, mask, or metadata */
router.patch("/:id", validateBody(updateProjectSchema), async (req, res, next) => {
  try {
    const p = req.validated;
    const pathError = validateProjectStoragePaths(req.user.uid, p);
    if (pathError) {
      return res.status(403).json({ error: pathError });
    }

    const hasMaskStoragePath = p.maskStoragePath !== undefined;
    const hasActiveLutId = p.activeLutId !== undefined;

    const outcome = await withTransaction(async (client) => {
      if (hasActiveLutId && p.activeLutId !== null) {
        const accessible = await isLutAccessible(p.activeLutId, req.user.uid, client);
        if (!accessible) {
          return { errorStatus: 400, errorMessage: "Invalid or inaccessible activeLutId" };
        }
      }

      const { rows } = await client.query(
        `UPDATE projects SET
           name                = COALESCE($3, name),
           width               = COALESCE($4, width),
           height              = COALESCE($5, height),
           source_storage_path = COALESCE($6, source_storage_path),
           mask_storage_path   = CASE WHEN $13::boolean THEN $7 ELSE mask_storage_path END,
           mask_enabled        = COALESCE($8, mask_enabled),
           active_lut_id       = CASE WHEN $14::boolean THEN $9 ELSE active_lut_id END,
           filter_state        = COALESCE($10::jsonb, filter_state),
           tone_curves         = COALESCE($11::jsonb, tone_curves),
           is_public           = COALESCE($12, is_public)
         WHERE id = $1 AND owner_uid = $2
         RETURNING ${PROJECT_COLUMNS}`,
        [
          req.params.id,
          req.user.uid,
          p.name ?? null,
          p.width ?? null,
          p.height ?? null,
          p.sourceStoragePath ?? null,
          p.maskStoragePath ?? null,
          p.maskEnabled ?? null,
          p.activeLutId ?? null,
          p.filterState ? JSON.stringify(p.filterState) : null,
          p.toneCurves ? JSON.stringify(p.toneCurves) : null,
          p.isPublic ?? null,
          hasMaskStoragePath,
          hasActiveLutId,
        ]
      );
      if (!rows.length) {
        return { errorStatus: 404, errorMessage: "Project not found" };
      }
      return { project: rows[0] };
    });

    if (outcome.errorStatus) {
      return res.status(outcome.errorStatus).json({ error: outcome.errorMessage });
    }
    res.json({ project: outcome.project });
  } catch (err) {
    next(err);
  }
});

/** DELETE /v1/projects/:id — delete an owned project */
router.delete("/:id", async (req, res, next) => {
  try {
    const { rowCount } = await query(
      `DELETE FROM projects WHERE id = $1 AND owner_uid = $2`,
      [req.params.id, req.user.uid]
    );
    if (!rowCount) {
      return res.status(404).json({ error: "Project not found" });
    }
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

/** GET /v1/projects/:id/snapshots — list cloud history snapshots for a project */
router.get("/:id/snapshots", async (req, res, next) => {
  try {
    const page = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
    if (!page.success) {
      return res.status(400).json({ error: page.error });
    }
    const { rows } = await query(
      `SELECT s.id, s.project_id AS "projectId", s.cursor_index AS "cursorIndex",
              s.label, s.filter_state AS "filterState", s.tone_curves AS "toneCurves",
              s.mask_storage_path AS "maskStoragePath", s.created_at AS "createdAt"
       FROM project_snapshots s
       JOIN projects p ON p.id = s.project_id
       WHERE s.project_id = $1 AND (p.owner_uid = $2 OR p.is_public = TRUE)
       ORDER BY s.cursor_index ASC, s.created_at DESC
       LIMIT $3 OFFSET $4`,
      [req.params.id, req.user.uid, page.limit, page.offset]
    );
    res.json({ snapshots: rows });
  } catch (err) {
    next(err);
  }
});

/** POST /v1/projects/:id/snapshots — record a cloud history snapshot */
router.post("/:id/snapshots", validateBody(createSnapshotSchema), async (req, res, next) => {
  try {
    const s = req.validated;
    const pathError = validateProjectStoragePaths(req.user.uid, {
      maskStoragePath: s.maskStoragePath,
    });
    if (pathError) {
      return res.status(403).json({ error: pathError });
    }

    const { rows } = await query(
      `INSERT INTO project_snapshots (
         project_id, cursor_index, label, filter_state, tone_curves, mask_storage_path
       )
       SELECT p.id, $3, $4, $5::jsonb, $6::jsonb, $7
       FROM projects p
       WHERE p.id = $1 AND p.owner_uid = $2
       RETURNING id, project_id AS "projectId", cursor_index AS "cursorIndex",
                 label, filter_state AS "filterState", tone_curves AS "toneCurves",
                 mask_storage_path AS "maskStoragePath", created_at AS "createdAt"`,
      [
        req.params.id,
        req.user.uid,
        s.cursorIndex,
        s.label,
        JSON.stringify(s.filterState),
        JSON.stringify(s.toneCurves),
        s.maskStoragePath ?? null,
      ]
    );
    if (!rows.length) {
      return res.status(404).json({ error: "Project not found" });
    }
    res.status(201).json({ snapshot: rows[0] });
  } catch (err) {
    next(err);
  }
});

export default router;
