-- Golden Pharma Wholesale Management Software — PostgreSQL Schema

CREATE TABLE IF NOT EXISTS shops (
  shop_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL,
  address TEXT NOT NULL,
  state TEXT NOT NULL,
  state_code TEXT NOT NULL,
  gstin TEXT NOT NULL,
  dl_number_1 TEXT NOT NULL,
  dl_number_2 TEXT NOT NULL,
  phone TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS states (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  state_type TEXT NOT NULL DEFAULT 'State',
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_enc TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('SUPERADMIN', 'ADMIN', 'OPERATOR')),
  panel_scope TEXT NOT NULL DEFAULT 'WHOLESALE' CHECK (panel_scope IN ('WHOLESALE', 'RETAIL', 'ALL')),
  name TEXT NOT NULL,
  title TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS medicine_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pack_unit_master (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rack_master (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS gst_slabs (
  rate NUMERIC(5,2) PRIMARY KEY,
  label TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS hsn_master (
  hsn_code TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 12,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS medicines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  brand TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  base_unit TEXT NOT NULL DEFAULT 'Tablet',
  tabs_per_strip INT NOT NULL CHECK (tabs_per_strip >= 1),
  strips_per_box INT NOT NULL CHECK (strips_per_box >= 1),
  rack_id TEXT NOT NULL,
  hsn TEXT NOT NULL DEFAULT '30049099',
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 12,
  barcode TEXT DEFAULT '',
  mrp_per_strip NUMERIC(12,2) NOT NULL DEFAULT 0,
  ptr_per_strip NUMERIC(12,2) NOT NULL DEFAULT 0,
  min_base_qty INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Centralized shared inventory pool across Wholesale & future Retail panels
CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  medicine_id TEXT NOT NULL REFERENCES medicines(id),
  batch_no TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  purchase_rate_per_strip NUMERIC(12,2) NOT NULL DEFAULT 0,
  cost_per_base NUMERIC(12,4) NOT NULL DEFAULT 0,
  pts_per_base NUMERIC(12,4) NOT NULL DEFAULT 0,
  sealed_cartons INT NOT NULL DEFAULT 0 CHECK (sealed_cartons >= 0),
  open_base_qty INT NOT NULL DEFAULT 0 CHECK (open_base_qty >= 0),
  carton_barcode TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, medicine_id, batch_no)
);

CREATE TABLE IF NOT EXISTS parties (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  panel_scope TEXT NOT NULL DEFAULT 'WHOLESALE' CHECK (panel_scope IN ('WHOLESALE', 'RETAIL')),
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('Customer', 'Supplier')),
  mobile TEXT NOT NULL,
  state TEXT NOT NULL,
  state_code TEXT NOT NULL,
  gstin TEXT NOT NULL,
  dl_no TEXT NOT NULL,
  dl_expiry TEXT NOT NULL,
  opening_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  current_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_invoices (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  channel TEXT NOT NULL DEFAULT 'WHOLESALE' CHECK (channel IN ('WHOLESALE', 'RETAIL')),
  date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  party_id TEXT NOT NULL REFERENCES parties(id),
  party_name TEXT NOT NULL,
  gst_type TEXT NOT NULL,
  subtotal NUMERIC(14,2) NOT NULL,
  total_gst NUMERIC(14,2) NOT NULL,
  total NUMERIC(14,2) NOT NULL,
  paid NUMERIC(14,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'REVERSED')),
  created_by TEXT NOT NULL,
  reminder_sent_at TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_invoice_items (
  id SERIAL PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES sales_invoices(id) ON DELETE CASCADE,
  medicine_id TEXT NOT NULL REFERENCES medicines(id),
  medicine_name TEXT NOT NULL,
  hsn TEXT NOT NULL DEFAULT '30049099',
  batch_id TEXT NOT NULL REFERENCES batches(id),
  batch_no TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  cartons INT NOT NULL DEFAULT 0,
  strips INT NOT NULL DEFAULT 0,
  tabs INT NOT NULL DEFAULT 0,
  base_qty INT NOT NULL,
  rate_per_base NUMERIC(12,4) NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL,
  taxable NUMERIC(14,2) NOT NULL,
  gst_amt NUMERIC(14,2) NOT NULL,
  amount NUMERIC(14,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS purchases (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  date TEXT NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES parties(id),
  supplier_name TEXT NOT NULL,
  supplier_inv_no TEXT NOT NULL,
  gst_type TEXT NOT NULL,
  subtotal NUMERIC(14,2) NOT NULL,
  total_gst NUMERIC(14,2) NOT NULL,
  total NUMERIC(14,2) NOT NULL,
  paid NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_items (
  id SERIAL PRIMARY KEY,
  purchase_id TEXT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  medicine_id TEXT NOT NULL REFERENCES medicines(id),
  medicine_name TEXT NOT NULL,
  batch_no TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  ordered_strips INT NOT NULL,
  received_strips INT NOT NULL,
  free_strips INT NOT NULL DEFAULT 0,
  rate_per_strip NUMERIC(12,2) NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL,
  taxable NUMERIC(14,2) NOT NULL,
  gst_amt NUMERIC(14,2) NOT NULL,
  amount NUMERIC(14,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_pos (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  purchase_id TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  medicine_id TEXT NOT NULL,
  medicine_name TEXT NOT NULL,
  batch_no TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  ordered_strips INT NOT NULL,
  received_strips INT NOT NULL,
  pending_strips INT NOT NULL,
  rate_per_strip NUMERIC(12,2) NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales_returns (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  sales_invoice_id TEXT NOT NULL REFERENCES sales_invoices(id),
  party_id TEXT NOT NULL,
  party_name TEXT NOT NULL,
  medicine_id TEXT NOT NULL,
  medicine_name TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  batch_no TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  qty_base INT NOT NULL,
  original_rate_per_base NUMERIC(12,4) NOT NULL,
  gst_rate NUMERIC(5,2) NOT NULL,
  credit_amount NUMERIC(14,2) NOT NULL,
  reason TEXT NOT NULL,
  date TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS quarantine_items (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  return_id TEXT NOT NULL,
  sales_invoice_id TEXT NOT NULL,
  party_name TEXT NOT NULL,
  medicine_id TEXT NOT NULL,
  medicine_name TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  batch_no TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  qty_base INT NOT NULL,
  credit_amount NUMERIC(14,2) NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'QUARANTINE' CHECK (status IN ('QUARANTINE', 'APPROVED_RESTOCK', 'REJECTED_SCRAP')),
  reviewed_by TEXT,
  reviewed_at TEXT
);

CREATE TABLE IF NOT EXISTS cancel_requests (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  doc_type TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  requested_by_name TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by TEXT,
  reviewed_by_name TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL
);

-- Strict DB-level guard against duplicate reversal requests for the same document
CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_cancel_req
  ON cancel_requests (doc_type, doc_id)
  WHERE status IN ('PENDING', 'APPROVED');

CREATE TABLE IF NOT EXISTS blind_audits (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  rack_id TEXT NOT NULL,
  triggered_by TEXT NOT NULL,
  triggered_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'COMPLETED')),
  total_loss_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  alert_ack BOOLEAN NOT NULL DEFAULT FALSE,
  submitted_by TEXT,
  submitted_at TEXT
);

CREATE TABLE IF NOT EXISTS blind_audit_lines (
  id SERIAL PRIMARY KEY,
  audit_id TEXT NOT NULL REFERENCES blind_audits(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL,
  medicine_id TEXT NOT NULL,
  medicine_name TEXT NOT NULL,
  batch_no TEXT NOT NULL,
  rack_id TEXT NOT NULL,
  system_base INT NOT NULL,
  counted_base INT,
  diff_base INT,
  loss_value NUMERIC(14,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS day_closings (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  business_date TEXT NOT NULL,
  expected_cash NUMERIC(14,2) NOT NULL DEFAULT 0,
  expected_upi NUMERIC(14,2) NOT NULL DEFAULT 0,
  actual_cash NUMERIC(14,2),
  actual_upi NUMERIC(14,2),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'MISMATCHED', 'RECONCILED', 'REJECTED')),
  closed_by TEXT,
  reviewed_by TEXT,
  expense_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  expense_note TEXT NOT NULL DEFAULT '',
  note TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, business_date)
);

CREATE TABLE IF NOT EXISTS stock_ledger (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  channel TEXT NOT NULL DEFAULT 'WHOLESALE',
  batch_id TEXT NOT NULL,
  medicine_name TEXT NOT NULL,
  batch_no TEXT NOT NULL,
  qty_in_base INT NOT NULL DEFAULT 0,
  qty_out_base INT NOT NULL DEFAULT 0,
  balance_base INT NOT NULL,
  ref_doc TEXT NOT NULL,
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS party_ledger (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(shop_id),
  panel_scope TEXT NOT NULL DEFAULT 'WHOLESALE',
  party_id TEXT NOT NULL REFERENCES parties(id),
  date TEXT NOT NULL,
  ref_doc TEXT NOT NULL,
  type TEXT NOT NULL,
  debit NUMERIC(14,2) NOT NULL DEFAULT 0,
  credit NUMERIC(14,2) NOT NULL DEFAULT 0,
  mode TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'WHOLESALE',
  action_type TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARN', 'CRITICAL')),
  before_state TEXT NOT NULL,
  after_state TEXT NOT NULL,
  before_json JSONB,
  after_json JSONB,
  timestamp TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'WHOLESALE',
  target_roles JSONB NOT NULL DEFAULT '["SUPERADMIN","ADMIN","OPERATOR"]'::jsonb,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'INFO' CHECK (type IN ('APPROVAL', 'EOD', 'ALERT', 'SECURITY', 'INFO', 'REMINDER')),
  ref_doc TEXT DEFAULT '',
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  read_by JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS doc_counters (
  shop_id TEXT NOT NULL,
  counter_key TEXT NOT NULL,
  val INT NOT NULL,
  PRIMARY KEY (shop_id, counter_key)
);

-- Database-level immutability for audit_logs and stock_ledger
CREATE OR REPLACE FUNCTION prevent_immutable_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only: UPDATE and DELETE are strictly prohibited', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_mutation();

DROP TRIGGER IF EXISTS trg_stock_ledger_immutable ON stock_ledger;
CREATE TRIGGER trg_stock_ledger_immutable
  BEFORE UPDATE OR DELETE ON stock_ledger
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_mutation();

-- Query performance indexes for high-volume scaling
CREATE INDEX IF NOT EXISTS idx_medicines_active ON medicines (is_active, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_batches_shop_exp ON batches (shop_id, expiry_date ASC);
CREATE INDEX IF NOT EXISTS idx_batches_med ON batches (medicine_id, shop_id);
CREATE INDEX IF NOT EXISTS idx_parties_scope_type ON parties (shop_id, panel_scope, type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_shop_date ON sales_invoices (shop_id, status, date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_items_inv ON sales_invoice_items (invoice_id);
CREATE INDEX IF NOT EXISTS idx_sales_items_med ON sales_invoice_items (medicine_id);
CREATE INDEX IF NOT EXISTS idx_purchases_shop_date ON purchases (shop_id, date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_items_pur ON purchase_items (purchase_id);
CREATE INDEX IF NOT EXISTS idx_purchase_items_med ON purchase_items (medicine_id);
CREATE INDEX IF NOT EXISTS idx_stock_ledger_shop ON stock_ledger (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_ledger_batch ON stock_ledger (batch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_party_ledger_shop_mode ON party_ledger (shop_id, date, mode, created_at);
CREATE INDEX IF NOT EXISTS idx_party_ledger_party ON party_ledger (party_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_day_closings_shop_date ON day_closings (shop_id, business_date DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);
