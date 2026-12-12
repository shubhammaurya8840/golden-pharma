import crypto from 'node:crypto';
import { query } from './db.js';
import { getTodayStr } from '../src/utils/pharmaMath.js';

const SECRET = process.env.JWT_SECRET || 'gp-dev-secret-change-in-production';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, origHex] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const orig = Buffer.from(origHex, 'hex');
  if (derived.length !== orig.length) return false;
  return crypto.timingSafeEqual(derived, orig);
}

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

export function signToken(payload, ttlSeconds = 60 * 60 * 24 * 7) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const body = b64url(JSON.stringify({ ...payload, exp }));
  const sig = crypto.createHmac('sha256', SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto.createHmac('sha256', SECRET).update(`${header}.${body}`).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (!data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
  return data;
}

export async function requireAuth(req, res, next) {
  try {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const decoded = verifyToken(token);
    if (!decoded?.id) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }
    const result = await query(
      `SELECT id, username, role, panel_scope, name, title, is_active
       FROM users WHERE id = $1`,
      [decoded.id]
    );
    const user = result.rows[0];
    if (!user || !user.is_active) {
      return res.status(401).json({ error: 'Session expired or account disabled.' });
    }
    req.user = user;
    next();
  } catch (err) {
    res.status(401).json({ error: 'Invalid authentication token.' });
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access denied: insufficient role authority.' });
    }
    next();
  };
}

export function requirePanel(...scopes) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
    if (req.user.role === 'SUPERADMIN' || req.user.panel_scope === 'ALL') return next();
    if (!scopes.includes(req.user.panel_scope)) {
      return res.status(403).json({ error: 'Access denied: data isolated from your panel.' });
    }
    next();
  };
}

// Strict authority projection: never leak purchase cost or margins to Operator or external Retail channel
export function sanitizeBatchForUser(batch, user) {
  const canSeeCost =
    user &&
    (user.role === 'SUPERADMIN' || (user.role === 'ADMIN' && (user.panel_scope === 'WHOLESALE' || user.panel_scope === 'ALL')));
  return {
    id: batch.id,
    shop_id: batch.shop_id,
    medicine_id: batch.medicine_id,
    batch_no: batch.batch_no,
    expiry_date: batch.expiry_date,
    purchase_rate_per_strip: canSeeCost ? Number(batch.purchase_rate_per_strip) : null,
    cost_per_base: canSeeCost ? Number(batch.cost_per_base) : null,
    pts_per_base: Number(batch.pts_per_base),
    sealed_cartons: Number(batch.sealed_cartons),
    open_base_qty: Number(batch.open_base_qty),
    carton_barcode: batch.carton_barcode || ''
  };
}

export function nowStamp() {
  const d = new Date();
  const today = getTodayStr();
  return `${today} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export async function writeAuditAndNotify(client, {
  shop_id = 'SHOP-1',
  user,
  channel = 'WHOLESALE',
  action_type,
  entity_type = '',
  entity_id = '',
  severity = 'INFO',
  before_state = '',
  after_state = '',
  before_json = null,
  after_json = null,
  notify = null
}) {
  const logId = `LOG-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  await client.query(
    `INSERT INTO audit_logs
      (id, shop_id, actor_id, actor_name, actor_role, channel, action_type, entity_type, entity_id, severity, before_state, after_state, before_json, after_json, timestamp)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      logId,
      shop_id,
      user.id,
      user.name,
      user.role,
      channel,
      action_type,
      entity_type,
      entity_id,
      severity,
      before_state,
      after_state,
      before_json ? JSON.stringify(before_json) : null,
      after_json ? JSON.stringify(after_json) : null,
      nowStamp()
    ]
  );

  // Explicit business notification (e.g., EOD / Approval / Reversal sent to both Admin & Operator & SuperAdmin)
  if (notify) {
    const nId = `NTF-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    await client.query(
      `INSERT INTO notifications
        (id, shop_id, channel, target_roles, title, message, type, ref_doc, actor_id, actor_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        nId,
        shop_id,
        channel,
        JSON.stringify(notify.target_roles || ['SUPERADMIN', 'ADMIN', 'OPERATOR']),
        notify.title,
        notify.message,
        notify.type || 'INFO',
        notify.ref_doc || entity_id || '',
        user.id,
        user.name
      ]
    );
  }

  // Anti-theft SuperAdmin alert: automatically notify SUPERADMIN whenever Admin or Operator edits/changes sensitive records
  if ((severity === 'WARN' || severity === 'CRITICAL') && user.role !== 'SUPERADMIN' && !notify?.target_roles?.includes('SUPERADMIN')) {
    const sId = `NTF-${Date.now()}-${crypto.randomBytes(2).toString('hex')}S`;
    await client.query(
      `INSERT INTO notifications
        (id, shop_id, channel, target_roles, title, message, type, ref_doc, actor_id, actor_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        sId,
        shop_id,
        channel,
        JSON.stringify(['SUPERADMIN']),
        `Audit Alert: ${action_type}`,
        `${user.name} (${user.role}) updated ${entity_type || 'record'} ${entity_id}: ${before_state} -> ${after_state}`,
        'SECURITY',
        entity_id || '',
        user.id,
        user.name
      ]
    );
  }
}
