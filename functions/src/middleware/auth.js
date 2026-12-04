import { getAuth } from "firebase-admin/auth";

function extractBearerToken(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token || null;
}

async function verifyFirebaseUser(token) {
  const decoded = await getAuth().verifyIdToken(token, true);
  return {
    uid: decoded.uid,
    email: decoded.email || null,
    name: decoded.name || null,
    picture: decoded.picture || null,
  };
}

/**
 * Verifies a Firebase Auth ID token from the Authorization header (including revocation check).
 * Rejects with 401 when missing, invalid, or revoked.
 */
export async function requireAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: "Missing Bearer token" });
  }
  try {
    req.user = await verifyFirebaseUser(token);
    return next();
  } catch {
    return res.status(401).json({ error: "Invalid, expired, or revoked Firebase ID token" });
  }
}

/**
 * Attaches `req.user` if a valid non-revoked Bearer token is present; otherwise continues anonymously.
 */
export async function optionalAuth(req, _res, next) {
  const token = extractBearerToken(req);
  if (!token) return next();
  try {
    req.user = await verifyFirebaseUser(token);
  } catch {
    // Ignore invalid optional tokens on public endpoints
  }
  return next();
}
