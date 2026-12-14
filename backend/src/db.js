import './env.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

const connStr = process.env.DATABASE_URL;
if (!connStr) {
  throw new Error('DATABASE_URL environment variable is required for PostgreSQL connection.');
}

const isLocal = connStr.includes('localhost') || connStr.includes('127.0.0.1');

export const pool = new Pool({
  connectionString: connStr,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000
});

export async function query(text, params = []) {
  return pool.query(text, params);
}

export async function withTx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

export async function nextCounter(client, shopId, key, defaultStart = 1) {
  const res = await client.query(
    `INSERT INTO doc_counters (shop_id, counter_key, val)
     VALUES ($1, $2, $3)
     ON CONFLICT (shop_id, counter_key)
     DO UPDATE SET val = doc_counters.val + 1
     RETURNING val`,
    [shopId, key, defaultStart]
  );
  return Number(res.rows[0].val);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let initPromise = null;

export async function ensureSchema() {
  if (!initPromise) {
    initPromise = (async () => {
      const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
      await pool.query(schemaSql);
      await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '{}'::jsonb");
      await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS password_enc TEXT NOT NULL DEFAULT ''");
      await pool.query("ALTER TABLE blind_audits ADD COLUMN IF NOT EXISTS alert_ack BOOLEAN NOT NULL DEFAULT FALSE");
      await pool.query('ALTER TABLE day_closings DROP CONSTRAINT IF EXISTS day_closings_status_check');
      await pool.query("ALTER TABLE day_closings ADD CONSTRAINT day_closings_status_check CHECK (status IN ('PENDING', 'MISMATCHED', 'RECONCILED', 'REJECTED'))");
      await pool.query('ALTER TABLE day_closings ADD COLUMN IF NOT EXISTS expense_amount NUMERIC(14,2) NOT NULL DEFAULT 0');
      await pool.query("ALTER TABLE day_closings ADD COLUMN IF NOT EXISTS expense_note TEXT NOT NULL DEFAULT ''");
      await pool.query('ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check');
      await pool.query("ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (type IN ('APPROVAL', 'EOD', 'ALERT', 'SECURITY', 'INFO', 'REMINDER'))");
      await pool.query('ALTER TABLE batches ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()');
      await pool.query('CREATE INDEX IF NOT EXISTS idx_batches_created ON batches (shop_id, created_at DESC, id DESC)');
      await pool.query('ALTER TABLE medicine_categories ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE');
    })();
  }
  return initPromise;
}
