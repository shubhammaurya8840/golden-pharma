export const PERMISSION_CATALOG = [
  { key: 'create_sales', label: 'Create Sales Bills', desc: 'Billing & FEFO stock deduction' },
  { key: 'edit_delete_sales', label: 'Returns & Cancel Requests', desc: 'Sales returns & invoice reversal requests' },
  { key: 'view_inventory', label: 'View Inventory & Batches', desc: 'View medicine master, batches & stock levels' },
  { key: 'edit_inventory', label: 'Add / Edit Inventory', desc: 'Add/edit medicines, categories & dispose expired' },
  { key: 'create_purchase', label: 'Purchase & PO Entry', desc: 'Supplier purchase inward, CSV import & PO receive' },
  { key: 'view_purchase_cost', label: 'View Purchase Cost & Margins', desc: 'See purchase rate per strip and cost per unit' },
  { key: 'manage_parties', label: 'Manage Parties & Payments', desc: 'Add/edit customers, suppliers & record payments' },
  { key: 'submit_eod', label: 'Submit Day-End Tally', desc: 'Submit daily physical Cash & UPI count' },
  { key: 'approve_requests', label: 'Approve EOD & Reversals', desc: 'Approve/reject EOD closings, reversals & quarantine' },
  { key: 'view_reports', label: 'View Financial & GST Reports', desc: 'Access Sales, Purchase & HSN summary reports' },
  { key: 'manage_users', label: 'Manage Operator Accounts', desc: 'Create/enable/disable Operator logins' }
];

export function defaultPermissionsForRole(role) {
  const r = String(role || '').toUpperCase();
  if (r === 'SUPERADMIN') {
    return {
      create_sales: false,
      edit_delete_sales: false,
      view_inventory: true,
      edit_inventory: false,
      create_purchase: false,
      view_purchase_cost: true,
      manage_parties: false,
      submit_eod: false,
      approve_requests: false,
      view_reports: true,
      manage_users: true
    };
  }
  if (r === 'ADMIN') {
    return Object.fromEntries(PERMISSION_CATALOG.map(p => [p.key, true]));
  }
  return {
    create_sales: true,
    edit_delete_sales: true,
    view_inventory: true,
    edit_inventory: false,
    create_purchase: false,
    view_purchase_cost: false,
    manage_parties: false,
    submit_eod: true,
    approve_requests: false,
    view_reports: false,
    manage_users: false
  };
}

export function resolvePermissions(user) {
  if (!user) return {};
  const base = defaultPermissionsForRole(user.role);
  const stored = user.permissions && typeof user.permissions === 'object' ? user.permissions : {};
  const merged = { ...base };
  for (const p of PERMISSION_CATALOG) {
    if (typeof stored[p.key] === 'boolean') merged[p.key] = stored[p.key];
  }
  if (user.role === 'SUPERADMIN') {
    merged.create_sales = false;
    merged.edit_delete_sales = false;
    merged.edit_inventory = false;
    merged.create_purchase = false;
    merged.manage_parties = false;
    merged.submit_eod = false;
    merged.approve_requests = false;
    merged.view_inventory = true;
    merged.view_purchase_cost = true;
    merged.view_reports = true;
    merged.manage_users = true;
  }
  return merged;
}

export function hasPerm(user, key) {
  if (!user) return false;
  return Boolean(resolvePermissions(user)[key]);
}
