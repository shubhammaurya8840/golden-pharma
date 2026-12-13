import crypto from 'node:crypto';
import { query } from './db.js';
import { getTodayStr } from './utils/pharmaMath.js';
import { hasPerm, resolvePermissions } from './permissions.js';

const SECRET = process.env.JWT_SECRET || 'gp-dev-secret-change-in-production';
const ENC_KEY = crypto.createHash('sha256').update(SECRET).digest();

export function encryptPassword(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptPassword(stored) {
  if (!stored || !stored.includes(':')) return '';
  try {
    const [ivHex, tagHex, encHex] = stored.split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return decipher.update(Buffer.from(encHex, 'hex'), undefined, 'utf8') + decipher.final('utf8');
  } catch (_) {
    return '';
  }
}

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
      `SELECT id, username, role, panel_scope, name, title, is_active, permissions
       FROM users WHERE id = $1`,
      [decoded.id]
    );
    const user = result.rows[0];
    if (!user || !user.is_active) {
      return res.status(401).json({ error: 'Session expired or account disabled.' });
    }
    user.permissions = resolvePermissions(user);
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

// Operational action guard: blocks SuperAdmin (who is strictly read-only for business operations)
// and enforces granular per-user permission checkboxes stored in PostgreSQL
export function requirePermission(permKey) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (req.user.role === 'SUPERADMIN') {
      return res.status(403).json({
        error: 'Super Admin cannot perform operational edits, inventory changes, or approvals. Only Admin/authorized staff can perform this action.'
      });
    }
    if (!hasPerm(req.user, permKey)) {
      return res.status(403).json({
        error: `Access denied: '${permKey}' permission is disabled for your account.`
      });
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

// Strict authority projection: never leak purchase cost or margins to users without view_purchase_cost
export function sanitizeBatchForUser(batch, user) {
  const canSeeCost =
    user &&
    (user.role === 'SUPERADMIN' ||
      ((user.panel_scope === 'WHOLESALE' || user.panel_scope === 'ALL') && hasPerm(user, 'view_purchase_cost')));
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
    carton_barcode: batch.carton_barcode || '',
    created_at: batch.created_at || batch.updated_at || null
  };
}

export function nowStamp() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date());
    const m = Object.fromEntries(parts.map(p => [p.type, p.value]));
    return `${m.year}-${m.month}-${m.day} ${m.hour}:${m.minute}`;
  } catch (_) {
    const d = new Date(Date.now() + 330 * 60000);
    return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}`;
  }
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

  // Explicit business notification (strictly isolated: NEVER auto-broadcast SuperAdmin audit notices to Admin/Operator)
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
        JSON.stringify(notify.target_roles || ['ADMIN', 'OPERATOR']),
        notify.title,
        notify.message,
        notify.type || 'INFO',
        notify.ref_doc || entity_id || '',
        user.id,
        user.name
      ]
    );
  }

  // Silent Anti-Theft Alert: ONLY SUPERADMIN sees audit alerts (Admin & Operator remain unaware)
  if ((severity === 'WARN' || severity === 'CRITICAL') && user.role !== 'SUPERADMIN') {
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
