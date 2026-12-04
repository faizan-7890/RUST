import pg from "pg";

const { Pool } = pg;

let pool = null;

/**
 * Returns the singleton PostgreSQL connection pool configured via DATABASE_URL.
 * Works with Cloud SQL (via Unix socket or Auth Proxy) and local Postgres.
 */
export function getPool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL environment variable is not configured.");
    }

    let ssl = false;
    if (process.env.PG_SSL === "true") {
      ssl = {
        rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== "false",
      };
      if (process.env.PG_SSL_CA) {
        ssl.ca = process.env.PG_SSL_CA;
      }
    }

    pool = new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS || 10_000),
      query_timeout: Number(process.env.PG_QUERY_TIMEOUT_MS || 10_000),
      ssl,
    });

    pool.on("error", (err) => {
      console.error("Unexpected PostgreSQL pool error:", err);
    });
  }
  return pool;
}

/**
 * Executes a parameterized SQL statement against the pool.
 */
export async function query(text, params = []) {
  return getPool().query(text, params);
}

/**
 * Runs an async callback inside a PostgreSQL transaction (BEGIN / COMMIT / ROLLBACK).
 */
export async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      console.error("Failed to rollback PostgreSQL transaction:", rollbackErr);
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Ensures the authenticated Firebase user has a corresponding row in `users`.
 */
export async function ensureUserRecord(user, executor = null) {
  const exec = executor || getPool();
  await exec.query(
    `INSERT INTO users (uid, email, display_name, photo_url)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (uid) DO UPDATE SET
       email        = COALESCE(EXCLUDED.email, users.email),
       display_name = COALESCE(EXCLUDED.display_name, users.display_name),
       photo_url    = COALESCE(EXCLUDED.photo_url, users.photo_url)`,
    [
      user.uid,
      user.email ?? null,
      user.name ?? null,
      user.picture ?? null,
    ]
  );
}
