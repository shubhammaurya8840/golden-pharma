import React, { useCallback, useEffect, useState } from 'react';
import { SHOPS } from './data/seedData';
import { getTodayStr, addDays, fmtDate, fmtStamp, round2 } from './utils/pharmaMath';
import { apiRequest, getAuthToken, setAuthToken } from './utils/api';
import { hasPerm } from './utils/permissions';
import {
  blockNonNumericKey,
  sanitizeBusinessName,
  sanitizeDigits,
  sanitizeGstin,
  validateBusinessName,
  validateGstin,
  validateHsn,
  validateMedicineName,
  validateMobile
} from './utils/validation';
import LoginView from './components/LoginView';
import OverviewPage from './components/OverviewPage';
import SalesBillPage from './components/SalesBillPage';
import PurchasePage from './components/PurchasePage';
import InventoryPage from './components/InventoryPage';
import ReturnsAuditPage from './components/ReturnsAuditPage';
import PartiesKhataPage from './components/PartiesKhataPage';
import ClosingsControlPage from './components/ClosingsControlPage';
import ReportsPage from './components/ReportsPage';
import UsersManagePage from './components/UsersManagePage';
import SuperAdminPage from './components/SuperAdminPage';
import InvoiceModal from './components/InvoiceModal';
import PaymentModeDetails, { EMPTY_PAY_DETAILS, PAYMENT_MODE_OPTIONS } from './components/PaymentModeDetails';
import SweetAlertModal from './components/SweetAlertModal';
import { RedCloseButton } from './components/ActionIcons';
import MasterComboInput from './components/MasterComboInput';

const SESSION_KEY = 'golden_pharma_session_v2';

function emptyDbState() {
  return {
    states: [],
    categories: [],
    medicines: [],
    batches: [],
    parties: [],
    returnCustomers: [],
    sales_invoices: [],
    purchases: [],
    pending_pos: [],
    sales_returns: [],
    quarantine_items: [],
    cancel_requests: [],
    blind_audits: [],
    day_closings: [],
    stock_ledger: [],
    party_ledger: [],
    audit_logs: [],
    notifications: [],
    users: [],
    counters: {},
    overview: null,
    closingSummary: null,
    invCounts: null,
    partyCounts: null,
    partyStatsById: {},
    partyOverdueById: {},
    pagination: {},
    dayEndLock: { locked: false, business_date: null, status: null },
    unreadNotifCount: 0
  };
}

function loadSession() {
  try {
    const token = getAuthToken();
    const raw = localStorage.getItem(SESSION_KEY);
    if (token && raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.id === 'string' && typeof parsed.role === 'string') {
        return parsed;
      }
    }
  } catch (_) {}
  return null;
}

const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', allow: () => true },
  { id: 'sales', label: 'Sales Bill', allow: () => true },
  { id: 'purchase', label: 'Purchase & PO', allow: u => u.role === 'ADMIN' || (u.role !== 'SUPERADMIN' && hasPerm(u, 'create_purchase')) },
  { id: 'inventory', label: 'Inventory', allow: () => true },
  { id: 'returns', label: 'Returns & Cancels', allow: u => u.role !== 'SUPERADMIN' },
  { id: 'parties', label: 'Parties & Khata', allow: () => true },
  { id: 'closings', label: 'Closings', allow: () => true },
  { id: 'reports', label: 'Reports', allow: u => u.role === 'SUPERADMIN' || u.role === 'ADMIN' || hasPerm(u, 'view_reports') },
  { id: 'users', label: 'Users', allow: u => u.role === 'SUPERADMIN' },
  { id: 'superadmin', label: 'Oversight Logs', allow: u => u.role === 'SUPERADMIN' }
];

export default function App() {
  const [user, setUser] = useState(loadSession);
  const [db, setDb] = useState(emptyDbState);
  const [loadingState, setLoadingState] = useState(Boolean(loadSession()));
  const [booted, setBooted] = useState(false);
  const [tab, setTab] = useState('overview');
  const [viewQuery, setViewQuery] = useState({ subTab: '', page: 1, limit: 12, search: '', filter: 'all' });
  const [invInitialView, setInvInitialView] = useState('batches');
  const [closingsInitialTab, setClosingsInitialTab] = useState('closing');
  const [partiesInitialFilter, setPartiesInitialFilter] = useState('all');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [sweetAlert, setSweetAlert] = useState(null);
  const [openDoc, setOpenDoc] = useState(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const [mastersEpoch, setMastersEpoch] = useState(0);
  const [partiesEpoch, setPartiesEpoch] = useState(0);
  const [lastAddedSupplierId, setLastAddedSupplierId] = useState('');
  const [lastAddedCustomerId, setLastAddedCustomerId] = useState('');
  const sessionEpochRef = React.useRef(0);
  const sessionVerifiedRef = React.useRef(false);
  const statesLoadedRef = React.useRef(false);
  const categoriesLoadedRef = React.useRef(false);
  const activeTabRef = React.useRef('overview');
  const activeQueryRef = React.useRef(viewQuery);
  activeTabRef.current = tab;
  activeQueryRef.current = viewQuery;

  // Modals: Medicine / Stock Batch / Party / Payment
  const [medModal, setMedModal] = useState(null);
  const [stockModal, setStockModal] = useState(null);
  const [partyModal, setPartyModal] = useState(null);
  const [payModal, setPayModal] = useState(null);

  const toast = useCallback((msg, type = 'ok', opts = {}) => {
    if (opts?.banner) {
      const id = Date.now() + Math.random();
      setToasts(prev => [...prev, { id, msg, type }]);
      setTimeout(() => {
        setToasts(prev => prev.filter(t => t.id !== id));
      }, 2800);
      return;
    }
    const title = opts?.title || (type === 'err' ? 'Action Required' : type === 'info' ? 'Notice' : 'Success');
    setSweetAlert({ id: Date.now() + Math.random(), title, msg, type });
  }, []);

  const fetchViewState = useCallback(async (targetTab, qOpts = {}, { silent = false } = {}) => {
    const epoch = sessionEpochRef.current;
    if (!getAuthToken()) return;
    if (!silent) setLoadingState(true);
    try {
      // On hard browser reload (F5), call lightweight /state ONCE to refresh user permissions & lock
      if (!sessionVerifiedRef.current) {
        const st = await apiRequest('/state');
        if (epoch !== sessionEpochRef.current || !getAuthToken()) return;
        sessionVerifiedRef.current = true;
        if (st.user) {
          setUser(prev => {
            if (!prev || epoch !== sessionEpochRef.current) return null;
            if (JSON.stringify(prev) === JSON.stringify({ ...prev, ...st.user })) return prev;
            return { ...prev, ...st.user };
          });
        }
        setDb(prev => ({
          ...prev,
          dayEndLock: st.dayEndLock || prev.dayEndLock,
          unreadNotifCount: st.unreadNotifCount ?? prev.unreadNotifCount
        }));
      }

      // Reports & SuperAdmin pages execute their own dedicated paginated endpoints
      if (targetTab === 'reports' || targetTab === 'superadmin') {
        setBooted(true);
        if (!silent) setLoadingState(false);
        return;
      }

      let path = '/overview';
      if (targetTab === 'sales') {
        const qs = new URLSearchParams();
        if (qOpts.page) qs.set('page', String(qOpts.page));
        qs.set('limit', String(qOpts.limit || 10));
        if (qOpts.search) qs.set('search', qOpts.search);
        if (qOpts.partyId) qs.set('partyId', qOpts.partyId);
        path = `/sales?${qs.toString()}`;
      } else if (targetTab === 'purchase') {
        const qs = new URLSearchParams();
        if (qOpts.subTab) qs.set('subTab', qOpts.subTab);
        if (qOpts.page) qs.set('page', String(qOpts.page));
        qs.set('limit', String(qOpts.limit || 10));
        if (qOpts.search) qs.set('search', qOpts.search);
        path = `/purchase?${qs.toString()}`;
      } else if (targetTab === 'inventory') {
        const qs = new URLSearchParams();
        qs.set('subTab', qOpts.subTab || 'batches');
        if (qOpts.page) qs.set('page', String(qOpts.page));
        qs.set('limit', String(qOpts.limit || 12));
        if (qOpts.search) qs.set('search', qOpts.search);
        if (qOpts.filter && qOpts.filter !== 'all') qs.set('filter', qOpts.filter);
        path = `/inventory?${qs.toString()}`;
      } else if (targetTab === 'returns') {
        const qs = new URLSearchParams();
        if (qOpts.subTab) qs.set('subTab', qOpts.subTab);
        if (qOpts.page) qs.set('page', String(qOpts.page));
        qs.set('limit', String(qOpts.limit || 10));
        path = `/returns?${qs.toString()}`;
      } else if (targetTab === 'parties') {
        const qs = new URLSearchParams();
        if (qOpts.filter && qOpts.filter !== 'all') qs.set('filter', qOpts.filter);
        if (qOpts.page) qs.set('page', String(qOpts.page));
        qs.set('limit', String(qOpts.limit || 12));
        if (qOpts.search) qs.set('search', qOpts.search);
        path = `/parties?${qs.toString()}`;
      } else if (targetTab === 'closings') {
        const qs = new URLSearchParams();
        if (qOpts.subTab) qs.set('subTab', qOpts.subTab);
        if (qOpts.page) qs.set('page', String(qOpts.page));
        qs.set('limit', String(qOpts.limit || 10));
        path = `/closings?${qs.toString()}`;
      } else if (targetTab === 'users') {
        const qs = new URLSearchParams();
        if (qOpts.page) qs.set('page', String(qOpts.page));
        qs.set('limit', String(qOpts.limit || 25));
        path = `/users?${qs.toString()}`;
      }

      const data = await apiRequest(path);
      if (epoch !== sessionEpochRef.current || !getAuthToken()) return;
      setBooted(true);

      setDb(prev => ({
        ...prev,
        ...data,
        states: prev.states,
        categories: prev.categories
      }));
    } catch (err) {
      if (epoch !== sessionEpochRef.current || !getAuthToken()) return;
      if (err.status === 401) {
        setAuthToken('');
        try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
        setUser(null);
      } else if (!silent) {
        toast(err.message || 'Failed to load data. Please try again.', 'err');
      }
    } finally {
      if (!silent) setLoadingState(false);
    }
  }, [toast]);

  const refreshState = useCallback(async ({ silent = false } = {}) => {
    return fetchViewState(activeTabRef.current, activeQueryRef.current, { silent });
  }, [fetchViewState]);

  useEffect(() => {
    try {
      if (user) localStorage.setItem(SESSION_KEY, JSON.stringify(user));
      else localStorage.removeItem(SESSION_KEY);
    } catch (_) {}
  }, [user]);

  useEffect(() => {
    if (!user?.id) return;
    fetchViewState(tab, viewQuery, { silent: booted });
  }, [user?.id, tab, viewQuery, fetchViewState]);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.key !== 'Escape') return;
      if (sweetAlert) return setSweetAlert(null);
      if (openDoc) return setOpenDoc(null);
      if (payModal) return setPayModal(null);
      if (stockModal) return setStockModal(null);
      if (medModal) return setMedModal(null);
      if (partyModal) return setPartyModal(null);
      if (notifOpen) return setNotifOpen(false);
      if (sidebarOpen) setSidebarOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sweetAlert, openDoc, payModal, stockModal, medModal, partyModal, notifOpen, sidebarOpen]);

  function handleLogin(u, token, loginPayload = {}) {
    sessionEpochRef.current += 1;
    sessionVerifiedRef.current = true;
    statesLoadedRef.current = false;
    categoriesLoadedRef.current = false;
    setBooted(false);
    setAuthToken(token);
    setUser(u);
    if (loginPayload.dayEndLock || loginPayload.unreadNotifCount !== undefined) {
      setDb(prev => ({
        ...prev,
        dayEndLock: loginPayload.dayEndLock || prev.dayEndLock,
        unreadNotifCount: loginPayload.unreadNotifCount ?? prev.unreadNotifCount
      }));
    }
    setTab('overview');
    setViewQuery({ subTab: '', page: 1, limit: 12, search: '', filter: 'all' });
    toast(`Signed in as ${u.name} (${u.title})`, 'ok', { banner: true });
  }

  function handleSignOut() {
    sessionEpochRef.current += 1;
    sessionVerifiedRef.current = false;
    statesLoadedRef.current = false;
    categoriesLoadedRef.current = false;
    setAuthToken('');
    try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
    setLoadingState(false);
    setBooted(false);
    setUser(null);
    setDb(emptyDbState());
    setNotifOpen(false);
    setOpenDoc(null);
    setMedModal(null);
    setStockModal(null);
    setPartyModal(null);
    setPayModal(null);
    setSidebarOpen(false);
  }

  function openPartyModal(cfg) {
    setPartyModal(cfg);
    if (!statesLoadedRef.current) {
      apiRequest('/states')
        .then(res => {
          statesLoadedRef.current = true;
          setDb(prev => ({ ...prev, states: res.states || [] }));
        })
        .catch(() => {});
    }
  }

  function openMedicineModal(cfg) {
    setMedModal(cfg);
    if (!categoriesLoadedRef.current) {
      apiRequest('/inventory/categories')
        .then(res => {
          categoriesLoadedRef.current = true;
          setDb(prev => ({ ...prev, categories: res.categories || [] }));
        })
        .catch(() => {});
    }
  }

  function navigateTo(nextTab, opts = {}) {
    const nextSub = opts.subTab || (nextTab === 'inventory' ? 'batches' : nextTab === 'closings' ? 'closing' : nextTab === 'returns' ? 'returns' : '');
    const nextFilter = opts.filter || 'all';
    if (nextTab === 'inventory') setInvInitialView(nextSub);
    if (nextTab === 'closings') setClosingsInitialTab(nextSub);
    if (nextTab === 'parties') setPartiesInitialFilter(nextFilter);
    setViewQuery({
      subTab: nextSub,
      filter: nextFilter,
      search: '',
      page: 1,
      limit: nextTab === 'inventory' || nextTab === 'parties' ? 12 : 10
    });
    setTab(nextTab);
    setSidebarOpen(false);
  }

  const updateViewQuery = useCallback(patch => {
    if (patch?.subTab && activeTabRef.current === 'inventory') {
      setInvInitialView(patch.subTab);
    }
    setViewQuery(prev => ({ ...prev, ...patch }));
  }, []);

  async function handleOpenDoc(doc) {
    if (!doc) return;
    if (Array.isArray(doc.items) && doc.items.length > 0) {
      setOpenDoc(doc);
      return;
    }
    try {
      const res = await apiRequest(`/documents/${encodeURIComponent(doc.docType || 'SALE')}/${encodeURIComponent(doc.id)}`);
      setOpenDoc(res.doc);
    } catch (err) {
      toast(err.message || 'Could not load document.', 'err');
    }
  }

  async function handleOpenNotifications() {
    setNotifOpen(true);
    try {
      const res = await apiRequest('/notifications');
      setDb(prev => ({ ...prev, notifications: res.notifications || [] }));
    } catch (_) {}
  }

  function openPaymentModal(pid = null) {
    const defaultParty = db.parties.find(x => x.id === pid) || db.parties[0];
    if (!defaultParty) return toast('Open Parties & Khata to select a Customer or Supplier first.', 'info');
    setPayModal({
      partyId: defaultParty.id,
      direction: defaultParty.type === 'Customer' ? 'receive' : 'pay',
      amount: defaultParty.currentBalance > 0 ? round2(defaultParty.currentBalance) : 500,
      mode: 'UPI',
      payDetails: { ...EMPTY_PAY_DETAILS },
      note: ''
    });
  }

  if (!user) {
    return (
      <>
        <LoginView onLogin={handleLogin} />
        <SweetAlertModal alert={sweetAlert} onClose={() => setSweetAlert(null)} />
        <div className="toast-stack">
          {toasts.map(t => <div key={t.id} className={`toast toast--${t.type}`}>{t.msg}</div>)}
        </div>
      </>
    );
  }

  const isSuper = user.role === 'SUPERADMIN';
  const isAdmin = user.role === 'ADMIN' || isSuper;
  const canEditInv = !isSuper && hasPerm(user, 'edit_inventory');
  const canCreatePurchase = !isSuper && hasPerm(user, 'create_purchase');
  const canManageParties = !isSuper && hasPerm(user, 'manage_parties');
  const canApprove = !isSuper && hasPerm(user, 'approve_requests');
  const canViewReports = isSuper || user.role === 'ADMIN' || hasPerm(user, 'view_reports');
  const canManageUsers = isSuper;
  const activeShop = SHOPS[0];
  const visibleNav = NAV_ITEMS.filter(n => n.allow(user));
  const currentTab = visibleNav.some(n => n.id === tab) ? tab : 'overview';
  const today = getTodayStr();

  // Day-End Lock Evaluation (uses backend lock object first, fallback to day_closings MISMATCHED check for non-Admin)
  const fallbackMismatch = !isAdmin && db.day_closings.find(
    c => c.shop_id === activeShop.shop_id && c.business_date <= today && c.status === 'MISMATCHED'
  );
  const isDayEndLocked = db.dayEndLock ? Boolean(db.dayEndLock.locked) : Boolean(fallbackMismatch);
  const lockDate = db.dayEndLock?.business_date || fallbackMismatch?.business_date;
  const lockStatus = db.dayEndLock?.status || fallbackMismatch?.status || 'MISMATCHED';
  const pendingLockReason = isDayEndLocked
    ? (lockDate && lockDate < today
        ? `Prior day closing (${fmtDate(lockDate)}) is ${lockStatus}. Complete and reconcile Day-End Cash/UPI tally to unlock billing.`
        : `Today's Cash/UPI closing is ${lockStatus} and requires Admin review.`)
    : '';

  const unreadNotifs = (db.notifications || []).filter(n => !Array.isArray(n.read_by) || !n.read_by.includes(user.id));
  const unreadCountDisplay = Math.max(unreadNotifs.length, Number(db.unreadNotifCount || 0));

  // ========================================================================
  // BACKEND MUTATION HANDLERS
  // ========================================================================
  async function handleSaveSale(invPayload) {
    try {
      const res = await apiRequest('/sales', { method: 'POST', body: JSON.stringify(invPayload) });
      toast(
        `Invoice ${res.invoice.id} saved${res.invoice.postEodNextDay ? ` (Next Day ${fmtDate(res.invoice.date)})` : ''} & stock deducted.`,
        'ok'
      );
      setOpenDoc({ ...res.invoice, docType: 'SALE' });
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleSavePurchase(purPayload) {
    if (!canCreatePurchase) return;
    try {
      const res = await apiRequest('/purchases', { method: 'POST', body: JSON.stringify(purPayload) });
      toast(`Purchase ${res.purchase.id} saved & centralized stock updated.`, 'ok');
      navigateTo('inventory');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleReceivePendingPO(poId) {
    if (!canCreatePurchase) return;
    try {
      const res = await apiRequest(`/pending-pos/${poId}/receive`, { method: 'POST' });
      toast(`Pending PO ${res.poId} received & voucher ${res.purId} created.`, 'ok');
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleClearExpired(batchId) {
    if (!canEditInv) return;
    try {
      await apiRequest(`/inventory/batches/${batchId}/dispose`, { method: 'POST' });
      toast('Expired batch disposed & logged to immutable ledger.', 'info');
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleCreateSalesReturn(retPayload) {
    try {
      const res = await apiRequest('/returns', { method: 'POST', body: JSON.stringify(retPayload) });
      if (res.directCompleted) {
        toast(
          res.status === 'REJECTED_SCRAP'
            ? `Return ${res.retId} recorded as Damaged / Discarded.`
            : `Return ${res.retId} completed — stock restocked & Customer Khata credited.`,
          'ok'
        );
      } else {
        toast(`Return ${res.retId} submitted for Admin approval.`, 'ok');
      }
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleInspectQuarantine(qrnId, approveRestock) {
    if (!canApprove) return;
    try {
      await apiRequest(`/quarantine/${qrnId}/inspect`, {
        method: 'POST',
        body: JSON.stringify({ approve: approveRestock })
      });
      toast(approveRestock ? 'Return approved — stock restocked & Customer Khata credited.' : 'Return rejected / marked scrap.', 'info');
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleCreateCancelRequest(invId, reason) {
    try {
      const res = await apiRequest('/cancel-requests', {
        method: 'POST',
        body: JSON.stringify({ doc_id: invId, reason })
      });
      toast(
        res.directCompleted
          ? `Invoice ${invId} cancelled — stock restored & Customer Khata updated.`
          : `Cancel request ${res.id} submitted for Admin approval.`,
        res.directCompleted ? 'ok' : 'info'
      );
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleReviewCancelRequest(crId, approve) {
    if (!canApprove) return;
    try {
      await apiRequest(`/cancel-requests/${crId}/review`, {
        method: 'POST',
        body: JSON.stringify({ approve })
      });
      toast(approve ? `Reversal ${crId} approved & both roles notified.` : `Reversal ${crId} rejected & both roles notified.`, 'info');
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleSubmitDayClosing(payload) {
    try {
      const res = await apiRequest('/day-closings', { method: 'POST', body: JSON.stringify(payload) });
      toast(
        res.closing.status === 'PENDING'
          ? 'Day-End Tally submitted — waiting for Admin approval.'
          : 'Mismatch detected — billing locked until Admin review.',
        res.closing.status === 'PENDING' ? 'ok' : 'err'
      );
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleResolveClosingMismatch(closingId, decision = 'APPROVE', reason = '') {
    if (!canApprove) return;
    try {
      await apiRequest(`/day-closings/${closingId}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision, reason })
      });
      toast(
        decision === 'REJECT'
          ? 'Day-End unlocked & returned to Operator for re-entry. Both notified.'
          : 'Day-End approved & reconciled. Both Admin & Operator notified.',
        'ok'
      );
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleAddMedicinesBatch(newMeds) {
    if (!canEditInv || !Array.isArray(newMeds) || newMeds.length === 0) return;
    try {
      await apiRequest('/inventory/medicines/batch', { method: 'POST', body: JSON.stringify({ medicines: newMeds }) });
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function handleDeleteMedicine(med) {
    if (!canEditInv || !med?.id) return;
    try {
      await apiRequest(`/inventory/medicines/${med.id}`, { method: 'DELETE' });
      setMedModal(null);
      toast(`Deleted "${med.name}" from Inventory.`, 'ok');
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function saveMedicineModal(e) {
    e.preventDefault();
    if (!canEditInv) return;
    const f = e.target;
    const name = f.medName.value.trim().replace(/\s+/g, ' ');
    const brand = f.brand.value.trim().replace(/\s+/g, ' ');
    const hsn = f.hsn.value.trim();
    const category = (f.category.value || '').trim().replace(/\s+/g, ' ') || 'General Medicine';
    const baseUnit = (f.baseUnit.value || '').trim().replace(/\s+/g, ' ') || 'Tablet';
    const rackId = (f.rackId.value || '').trim().toUpperCase().replace(/\s+/g, '-');
    const gstNum = Number(String(f.gstRate.value ?? '').trim());
    const valErr =
      validateMedicineName(name) ||
      validateBusinessName(brand, 'Brand / Manufacturer') ||
      (category.length < 2 ? 'Category must be at least 2 characters.' : '') ||
      (!/^[A-Za-z][A-Za-z0-9\s/-]{1,29}$/.test(baseUnit) ? 'Pack Unit must be 2-30 letters.' : '') ||
      (!/^[A-Z0-9-]{2,24}$/.test(rackId) ? 'Rack ID must be 2-24 chars.' : '') ||
      (!Number.isFinite(gstNum) || gstNum < 0 || gstNum > 100 || String(f.gstRate.value).trim() === ''
        ? 'GST % must be 0 to 100.'
        : '') ||
      validateHsn(hsn);
    if (valErr) {
      return toast(valErr, 'err');
    }
    const tps = Math.max(1, Number(f.tabsPerStrip.value) || 1);
    const minStripsVal = Math.max(0, Number(f.minStrips?.value) || 0);
    const payload = {
      name,
      brand,
      category,
      base_unit: baseUnit,
      tabs_per_strip: tps,
      strips_per_box: Math.max(1, Number(f.stripsPerBox.value) || 1),
      rack_id: rackId,
      hsn,
      gst_rate: gstNum,
      barcode: f.barcode.value.trim(),
      mrp_per_strip: Number(f.mrp.value) || 0,
      ptr_per_strip: Number(f.ptr.value) || 0,
      min_base_qty: Math.round(minStripsVal * tps)
    };
    const openStockAfter = medModal.mode === 'add' && e.nativeEvent?.submitter?.dataset?.next === 'stock';
    try {
      let savedMed = null;
      if (medModal.mode === 'edit') {
        await apiRequest(`/inventory/medicines/${medModal.data.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        toast(`Updated ${payload.name}.`, 'ok');
      } else {
        const res = await apiRequest('/inventory/medicines', { method: 'POST', body: JSON.stringify(payload) });
        savedMed = res.medicine;
        toast(`Added ${payload.name}.`, 'ok');
      }
      setMedModal(null);
      await refreshState({ silent: true });
      if (openStockAfter && savedMed) {
        setStockModal(savedMed);
      }
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function saveStockModal(e) {
    e.preventDefault();
    if (!canEditInv || !stockModal) return;
    const f = e.target;
    const cartons = Math.max(0, Number(f.cartons.value) || 0);
    const strips = Math.max(0, Number(f.strips.value) || 0);
    if (cartons === 0 && strips === 0) {
      return toast('Enter Cartons or Strips greater than 0.', 'err');
    }
    const tps = Math.max(1, Number(stockModal.tabs_per_strip) || 1);
    const ptrStrip = Number(f.saleRateStrip?.value) || Number(stockModal.ptr_per_strip) || 50;
    const payload = {
      medicine_id: stockModal.id,
      batch_no: 'AUTO',
      expiry_date: f.expiryDate.value,
      cartons,
      strips,
      supplier_id: f.supplierId?.value || '',
      purchase_rate_per_strip: Number(f.purchaseRate.value) || round2(stockModal.ptr_per_strip * 0.85),
      pts_per_base: round2(ptrStrip / tps)
    };
    try {
      const res = await apiRequest('/inventory/batches', { method: 'POST', body: JSON.stringify(payload) });
      const createdNo = res.batch?.batch_no || 'Auto';
      toast(`Added stock batch ${createdNo} (Exp ${fmtDate(payload.expiry_date)}) to ${stockModal.name}.`, 'ok');
      setStockModal(null);
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function savePartyModal(payload) {
    if (!canManageParties || !partyModal) return;
    try {
      let savedParty = null;
      if (partyModal.mode === 'edit') {
        const res = await apiRequest(`/parties/${partyModal.data.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        savedParty = res.party || null;
        toast(`Updated ${payload.name}.`, 'ok');
      } else {
        const res = await apiRequest('/parties', { method: 'POST', body: JSON.stringify(payload) });
        savedParty = res.party || null;
        toast(`Added ${payload.name} (${payload.type}).`, 'ok');
        if (payload.type === 'Customer' && savedParty?.id) {
          setLastAddedCustomerId(savedParty.id);
        }
        if (payload.type === 'Supplier' && savedParty?.id) {
          setLastAddedSupplierId(savedParty.id);
        }
      }
      if (savedParty?.id) {
        setDb(prev => {
          const rest = (prev.parties || []).filter(p => p.id !== savedParty.id);
          return {
            ...prev,
            parties: [savedParty, ...rest].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
          };
        });
      }
      setMastersEpoch(n => n + 1);
      setPartiesEpoch(n => n + 1);
      setPartyModal(null);
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function savePaymentModal(e) {
    e.preventDefault();
    if (!canManageParties || !payModal) return;
    try {
      const res = await apiRequest('/payments', { method: 'POST', body: JSON.stringify(payModal) });
      toast(`Payment ${res.ref} recorded.`, 'ok');
      setPayModal(null);
      await refreshState({ silent: true });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function markNotificationRead(id) {
    try {
      await apiRequest(`/notifications/${id}/read`, { method: 'POST' });
      setDb(prev => ({
        ...prev,
        unreadNotifCount: Math.max(0, (prev.unreadNotifCount || 0) - 1),
        notifications: (prev.notifications || []).map(n =>
          n.id === id ? { ...n, read_by: [...(n.read_by || []), user.id] } : n
        )
      }));
    } catch (_) {}
  }

  async function markAllRead() {
    try {
      await apiRequest('/notifications/read-all', { method: 'POST' });
      setDb(prev => ({
        ...prev,
        unreadNotifCount: 0,
        notifications: (prev.notifications || []).map(n => ({
          ...n,
          read_by: Array.isArray(n.read_by) && n.read_by.includes(user.id) ? n.read_by : [...(n.read_by || []), user.id]
        }))
      }));
    } catch (_) {}
  }

  const pendingApprovalsCount = canApprove
    ? (db.closingSummary
        ? db.closingSummary.pendingApprovalsTotal
        : db.overview
          ? db.overview.pendingEodsCount + db.overview.mismatchClosingsCount + db.overview.pendingCancelsCount + db.overview.pendingQuarantineCount
          : db.cancel_requests.filter(c => c.shop_id === activeShop.shop_id && c.status === 'PENDING').length +
            db.quarantine_items.filter(q => q.shop_id === activeShop.shop_id && q.status === 'QUARANTINE').length +
            db.day_closings.filter(c => c.shop_id === activeShop.shop_id && (c.status === 'PENDING' || c.status === 'MISMATCHED')).length)
    : 0;

  return (
    <div className="shell">
      {sidebarOpen && <div className="drawer-backdrop drawer-backdrop--sidebar" onClick={() => setSidebarOpen(false)} />}

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-head">
          <div className="brand-monogram brand-monogram--sm">GP</div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 13.5, lineHeight: 1.2 }}>Golden Pharma</div>
            <div className="muted" style={{ fontSize: 11 }}>Wholesale Software</div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {visibleNav.map(item => (
            <button
              key={item.id}
              type="button"
              className={`nav-btn ${currentTab === item.id ? 'active' : ''}`}
              onClick={() => navigateTo(item.id)}
            >
              <span>{item.label}</span>
              {item.id === 'closings' && (isDayEndLocked || pendingApprovalsCount > 0) && (
                <span className="nav-count">{isDayEndLocked ? 'Lock' : pendingApprovalsCount}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <strong style={{ color: 'var(--ink-2)', display: 'block' }}>{activeShop.name}</strong>
          <div className="mono">{activeShop.gstin}</div>
          <div className="mono">DL: {activeShop.dl_number_1}</div>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-left">
            <button type="button" className="btn btn-glass mobile-toggle" onClick={() => setSidebarOpen(true)} aria-label="Open navigation">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            </button>
            <span className="topbar-brand">Golden Pharma</span>
            <span className="topbar-sep">/</span>
            <h1 className="topbar-title">
              {visibleNav.find(n => n.id === currentTab)?.label || 'Overview'}
            </h1>
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className="btn btn-glass btn--sm"
              onClick={() => refreshState({ silent: false })}
              disabled={loadingState}
              title="Refresh active screen"
            >
              {loadingState ? 'Loading...' : 'Refresh'}
            </button>
            <button
              type="button"
              className={`btn btn--sm ${unreadCountDisplay > 0 ? 'btn-tint' : 'btn-glass'}`}
              onClick={handleOpenNotifications}
            >
              Notices{unreadCountDisplay > 0 ? ` (${unreadCountDisplay})` : ''}
            </button>

            <div className="user-chip">
              <span className="user-name">{user.name}</span>
              <span className={`badge ${isSuper ? 'badge--danger' : isAdmin ? 'badge--accent' : 'badge--neutral'}`}>
                {user.title}
              </span>
            </div>

            <button type="button" className="btn btn-glass btn--sm" onClick={handleSignOut}>
              Sign Out
            </button>
          </div>
        </header>

        <main className="content-scroll">
          {loadingState && !booted ? (
            <div className="container">
              <div className="glass-panel panel-pad empty-cell gp-loader">
                <span className="gp-spinner" aria-hidden="true" />
                <span>Loading...</span>
              </div>
            </div>
          ) : (
            <>
              {currentTab === 'overview' && (
                <OverviewPage
                  key={activeShop.shop_id}
                  db={db}
                  activeShop={activeShop}
                  user={user}
                  isDayEndLocked={isDayEndLocked}
                  pendingLockReason={pendingLockReason}
                  onNavigate={navigateTo}
                  onOpenDoc={handleOpenDoc}
                  onOpenPayment={openPaymentModal}
                  onMarkNotifRead={markNotificationRead}
                />
              )}

              {currentTab === 'sales' && (
                <SalesBillPage
                  key={activeShop.shop_id}
                  db={db}
                  activeShop={activeShop}
                  user={user}
                  isDayEndLocked={isDayEndLocked}
                  pendingLockReason={pendingLockReason}
                  postEodInfo={db.dayEndLock}
                  lastAddedCustomerId={lastAddedCustomerId}
                  partiesEpoch={partiesEpoch}
                  onNavigate={navigateTo}
                  onSaveSale={handleSaveSale}
                  onQueryChange={updateViewQuery}
                  onOpenAddCustomer={() => openPartyModal({ mode: 'add', defaultType: 'Customer', data: null })}
                  onOpenRenewDL={pid => {
                    const p = db.parties.find(x => x.id === pid);
                    if (p) openPartyModal({ mode: 'edit', defaultType: p.type, data: p });
                  }}
                  onOpenDoc={handleOpenDoc}
                  onToast={toast}
                />
              )}

              {currentTab === 'purchase' && (
                <PurchasePage
                  key={activeShop.shop_id}
                  db={db}
                  activeShop={activeShop}
                  user={user}
                  lastAddedSupplierId={lastAddedSupplierId}
                  partiesEpoch={partiesEpoch}
                  onSavePurchase={handleSavePurchase}
                  onReceivePendingPO={handleReceivePendingPO}
                  onAddMedicinesBatch={handleAddMedicinesBatch}
                  onQueryChange={updateViewQuery}
                  onOpenAddSupplier={() => openPartyModal({ mode: 'add', defaultType: 'Supplier', data: null })}
                  onOpenAddMedicine={() => navigateTo('inventory', { subTab: 'add' })}
                  onOpenDoc={handleOpenDoc}
                  onToast={toast}
                />
              )}

              {currentTab === 'inventory' && (
                <InventoryPage
                  key={activeShop.shop_id}
                  db={db}
                  activeShop={activeShop}
                  user={user}
                  initialView={invInitialView}
                  onClearExpired={handleClearExpired}
                  onInspectQuarantine={handleInspectQuarantine}
                  onQueryChange={updateViewQuery}
                  onFetchMedicineDetail={medId => apiRequest(`/inventory/medicines/${medId}/detail`)}
                  onOpenAddMedicine={openPageFn => openPageFn()}
                  onOpenEditMedicine={m => openMedicineModal({ mode: 'edit', data: m })}
                  onOpenAddStock={m => setStockModal(m)}
                  onOpenAddSupplier={() => openPartyModal({ mode: 'add', defaultType: 'Supplier', data: null })}
                  onRefreshInventory={() => refreshState({ silent: true })}
                  mastersEpoch={mastersEpoch}
                  lastAddedSupplierId={lastAddedSupplierId}
                  onToast={toast}
                />
              )}

              {currentTab === 'returns' && (
                <ReturnsAuditPage
                  key={activeShop.shop_id}
                  db={db}
                  activeShop={activeShop}
                  user={user}
                  onCreateSalesReturn={handleCreateSalesReturn}
                  onCreateCancelRequest={handleCreateCancelRequest}
                  onInspectQuarantine={handleInspectQuarantine}
                  onReviewCancelRequest={handleReviewCancelRequest}
                  onOpenDoc={handleOpenDoc}
                  onLookupReturnInvoices={(params = {}) => {
                    const qs = new URLSearchParams();
                    if (params.partyId) qs.set('partyId', params.partyId);
                    if (params.search) qs.set('search', params.search);
                    return apiRequest(`/returns/lookup?${qs.toString()}`);
                  }}
                  onQueryChange={updateViewQuery}
                  onToast={toast}
                />
              )}

              {currentTab === 'parties' && (
                <PartiesKhataPage
                  key={activeShop.shop_id}
                  db={db}
                  user={user}
                  initialFilter={partiesInitialFilter}
                  onQueryChange={updateViewQuery}
                  onFetchPartyDetail={pid => apiRequest(`/parties/${pid}/detail`)}
                  onOpenAddParty={(partyType = 'Customer') =>
                    openPartyModal({ mode: 'add', defaultType: partyType === 'Supplier' ? 'Supplier' : 'Customer', data: null })
                  }
                  onOpenEditParty={p => openPartyModal({ mode: 'edit', defaultType: p.type, data: p })}
                  onOpenPayment={openPaymentModal}
                  onOpenDoc={handleOpenDoc}
                  onSendOverdueReminder={async invId => {
                    try {
                      await apiRequest(`/sales/${invId}/reminder`, { method: 'POST' });
                      toast('15-day overdue reminder sent to Admin & Super Admin.', 'ok');
                      await refreshState({ silent: true });
                      return true;
                    } catch (err) {
                      toast(err.message || 'Could not send reminder.', 'err');
                      return false;
                    }
                  }}
                  onToast={toast}
                />
              )}

              {currentTab === 'closings' && (
                <ClosingsControlPage
                  key={activeShop.shop_id}
                  db={db}
                  activeShop={activeShop}
                  user={user}
                  initialSubTab={closingsInitialTab}
                  onQueryChange={updateViewQuery}
                  onSubmitDayClosing={handleSubmitDayClosing}
                  onResolveClosingMismatch={handleResolveClosingMismatch}
                  onReviewCancelRequest={handleReviewCancelRequest}
                  onInspectQuarantine={handleInspectQuarantine}
                  onOpenDoc={handleOpenDoc}
                />
              )}

              {currentTab === 'reports' && canViewReports && (
                <ReportsPage activeShop={activeShop} user={user} onOpenDoc={handleOpenDoc} onToast={toast} />
              )}

              {currentTab === 'users' && canManageUsers && (
                <UsersManagePage db={db} user={user} onRefresh={() => refreshState({ silent: true })} onQueryChange={updateViewQuery} onToast={toast} />
              )}

              {currentTab === 'superadmin' && isSuper && (
                <SuperAdminPage db={db} onToast={toast} onNavigate={navigateTo} />
              )}
            </>
          )}
        </main>
      </div>

      {/* Invoice Print Modal */}
      <InvoiceModal doc={openDoc} parties={db.parties} medicines={db.medicines} onClose={() => setOpenDoc(null)} />

      {/* Notifications Drawer */}
      {notifOpen && (
        <>
          <div className="drawer-backdrop" onClick={() => setNotifOpen(false)} />
          <aside className="drawer" style={{ maxWidth: 460 }}>
            <div className="panel-head">
              <div>
                <h3 className="panel-title">Notifications</h3>
                <div className="cell-sub">{unreadNotifs.length} unread</div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {unreadNotifs.length > 0 && (
                  <button type="button" className="btn btn-tint btn--xs" onClick={markAllRead}>
                    Mark All Read
                  </button>
                )}
                <RedCloseButton onClick={() => setNotifOpen(false)} size="xs" />
              </div>
            </div>
            <div className="modal-body stack-sm">
              {(db.notifications || []).length === 0 ? (
                <div className="empty-cell">No notifications yet.</div>
              ) : (
                db.notifications.map(n => {
                  const isRead = Array.isArray(n.read_by) && n.read_by.includes(user.id);
                  return (
                    <div
                      key={n.id}
                      className={`glass-well ${isRead ? '' : 'notice--warn'}`}
                      style={{
                        padding: '10px 12px',
                        borderLeft: isRead ? '3px solid var(--line-subtle)' : '3px solid var(--accent)'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                        <strong style={{ fontSize: 12.5 }}>{n.title}</strong>
                        <span className={`badge ${n.type === 'SECURITY' ? 'badge--danger' : n.type === 'EOD' || n.type === 'APPROVAL' ? 'badge--ok' : 'badge--accent'}`}>
                          {n.type}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, marginTop: 4, color: 'var(--ink-2)' }}>{n.message}</div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
                        <span className="cell-sub mono date-nowrap">{fmtStamp(n.created_at)}</span>
                        {!isRead && (
                          <button type="button" className="btn-link" onClick={() => markNotificationRead(n.id)}>
                            Mark Read
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        </>
      )}

      {/* Add / Edit Medicine Modal */}
      {medModal && (
        <MedicineFormModal
          medModal={medModal}
          db={db}
          activeShop={activeShop}
          today={today}
          onClose={() => setMedModal(null)}
          onSubmit={saveMedicineModal}
          onDelete={handleDeleteMedicine}
          onToast={toast}
          onSwitchToStock={targetMed => {
            setMedModal(null);
            setStockModal(targetMed);
          }}
        />
      )}

      {/* Add Stock & Expiry Batch Modal */}
      {stockModal && (
        <StockBatchModal
          stockModal={stockModal}
          db={db}
          today={today}
          onClose={() => setStockModal(null)}
          onSubmit={saveStockModal}
        />
      )}

      {/* Add / Edit Party Modal */}
      {partyModal && (
        <PartyFormModal
          key={`${partyModal.mode}-${partyModal.data?.id || partyModal.defaultType}`}
          partyModal={partyModal}
          states={db.states}
          today={today}
          onClose={() => setPartyModal(null)}
          onSubmit={savePartyModal}
          onToast={toast}
        />
      )}

      {/* Record Payment Modal */}
      {payModal && (() => {
        const selectedPayParty = db.parties.find(x => x.id === payModal.partyId) || db.parties[0];
        const dueAmt = selectedPayParty ? round2(selectedPayParty.currentBalance) : 0;
        return (
          <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setPayModal(null); }}>
            <div className="modal" style={{ maxWidth: 480 }}>
              <div className="modal-head">
                <h3 className="panel-title">Record Party Payment</h3>
                <RedCloseButton onClick={() => setPayModal(null)} size="xs" />
              </div>
              <form onSubmit={savePaymentModal}>
                <div className="modal-body stack-sm">
                  <div className="field">
                    <label className="label">Party</label>
                    <select
                      name="partyId"
                      className="select"
                      value={payModal.partyId}
                      onChange={e => {
                        const nextParty = db.parties.find(x => x.id === e.target.value);
                        if (!nextParty) return;
                        setPayModal(prev => ({
                          ...prev,
                          partyId: nextParty.id,
                          direction: nextParty.type === 'Customer' ? 'receive' : 'pay',
                          amount: nextParty.currentBalance > 0 ? round2(nextParty.currentBalance) : 500
                        }));
                      }}
                    >
                      {db.parties.map(p => (
                        <option key={p.id} value={p.id}>{p.name} ({p.type} · Bal ₹{p.currentBalance.toFixed(2)})</option>
                      ))}
                    </select>
                  </div>
                  {selectedPayParty && (
                    <div className="notice" style={{ padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="secondary" style={{ fontSize: 12 }}>
                        {selectedPayParty.type === 'Customer' ? 'Customer Receivable' : 'Supplier Payable'}:{' '}
                        <strong className={dueAmt > 0 ? 'text-danger' : 'text-ok'}>₹{dueAmt.toFixed(2)}</strong>
                      </span>
                      {dueAmt > 0 && (
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() => setPayModal(prev => ({ ...prev, amount: dueAmt }))}
                        >
                          Fill Full Due
                        </button>
                      )}
                    </div>
                  )}
                  <div className="grid-2">
                    <div className="field">
                      <label className="label">Direction</label>
                      <select
                        name="direction"
                        className="select"
                        value={payModal.direction}
                        onChange={e => setPayModal(prev => ({ ...prev, direction: e.target.value }))}
                      >
                        <option value="receive">Received (From Customer)</option>
                        <option value="pay">Paid (To Supplier)</option>
                      </select>
                    </div>
                    <div className="field">
                      <label className="label">Amount (₹)</label>
                      <input
                        name="amount"
                        type="number"
                        min="1"
                        step="0.01"
                        required
                        className="input num"
                        value={payModal.amount}
                        onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                        onChange={e => setPayModal(prev => ({ ...prev, amount: e.target.value }))}
                      />
                    </div>
                  </div>
                  <div className="grid-2">
                    <div className="field">
                      <label className="label">Mode</label>
                      <select
                        name="mode"
                        className="select"
                        value={payModal.mode}
                        onChange={e =>
                          setPayModal(prev => ({
                            ...prev,
                            mode: e.target.value,
                            payDetails: { ...EMPTY_PAY_DETAILS }
                          }))
                        }
                      >
                        {PAYMENT_MODE_OPTIONS.map(m => (
                          <option key={m.value} value={m.value}>{m.label}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label className="label">Note / Remark (Optional)</label>
                      <input
                        name="note"
                        type="text"
                        className="input"
                        placeholder="Optional payment note"
                        value={payModal.note}
                        onChange={e => setPayModal(prev => ({ ...prev, note: e.target.value }))}
                      />
                    </div>
                  </div>
                  <PaymentModeDetails
                    mode={payModal.mode}
                    details={payModal.payDetails || EMPTY_PAY_DETAILS}
                    onChange={nextDetails => setPayModal(prev => ({ ...prev, payDetails: nextDetails }))}
                  />
                </div>
                <div className="modal-foot">
                  <button type="submit" className="btn btn-primary">Save Payment</button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      <SweetAlertModal alert={sweetAlert} onClose={() => setSweetAlert(null)} />

      <div className="toast-stack">
        {toasts.map(t => (
          <div key={t.id} className={`toast toast--${t.type}`}>{t.msg}</div>
        ))}
      </div>
    </div>
  );
}

function PartyFormModal({ partyModal, states, today, onClose, onSubmit, onToast }) {
  const fixedType = partyModal.mode === 'edit' ? partyModal.data.type : (partyModal.defaultType === 'Supplier' ? 'Supplier' : 'Customer');
  const [partyName, setPartyName] = useState(partyModal.data?.name || '');
  const [mobile, setMobile] = useState(partyModal.data?.mobile || '');
  const [stateCode, setStateCode] = useState(partyModal.data?.stateCode || '09');
  const [gstin, setGstin] = useState(partyModal.data?.gstin || '09AAECA1122K1Z1');
  const [dlNo, setDlNo] = useState(partyModal.data?.dlNo || 'UP-20-77123');
  const [dlExpiry, setDlExpiry] = useState(partyModal.data?.dlExpiry || addDays(today, 365));
  const [openingBalance, setOpeningBalance] = useState(
    partyModal.data?.openingBalance ? partyModal.data.openingBalance : ''
  );
  const [formErr, setFormErr] = useState('');

  const stateList = states && states.length > 0
    ? states
    : [
        { code: '09', name: 'Uttar Pradesh' },
        { code: '07', name: 'Delhi' },
        { code: '24', name: 'Gujarat' },
        { code: '27', name: 'Maharashtra' }
      ];

  function handleSubmit(e) {
    e.preventDefault();
    const cleanName = partyName.trim().replace(/\s+/g, ' ');
    const cleanMobile = mobile.trim();
    const cleanGstin = gstin.trim().toUpperCase();
    const cleanDl = dlNo.trim().replace(/\s+/g, ' ');

    const err =
      validateBusinessName(cleanName, `${fixedType} name`) ||
      validateMobile(cleanMobile) ||
      validateGstin(cleanGstin) ||
      (cleanDl.length < 3 ? 'Drug Licence No. must be at least 3 characters.' : '');

    if (err) {
      setFormErr(err);
      onToast(err, 'err');
      return;
    }

    const openNum = Number(openingBalance === '' ? 0 : openingBalance);
    if (!Number.isFinite(openNum)) {
      const numErr = 'Opening balance must be a valid number.';
      setFormErr(numErr);
      onToast(numErr, 'err');
      return;
    }

    setFormErr('');
    const masterSt = stateList.find(s => s.code === stateCode);
    onSubmit({
      name: cleanName,
      type: fixedType,
      mobile: cleanMobile,
      stateCode,
      state: masterSt ? masterSt.name : 'Uttar Pradesh',
      gstin: cleanGstin,
      dlNo: cleanDl,
      dlExpiry,
      openingBalance: round2(openNum)
    });
  }

  return (
    <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <div className="modal-head">
          <h3 className="panel-title">{partyModal.mode === 'edit' ? `Edit ${fixedType} & Drug Licence` : `Add New ${fixedType}`}</h3>
          <RedCloseButton onClick={onClose} size="xs" />
        </div>
        <form onSubmit={handleSubmit}>
          <div className="modal-body stack-sm">
            {formErr && (
              <div className="notice notice--danger" style={{ padding: '8px 12px', fontSize: 12 }}>
                {formErr}
              </div>
            )}
            <div className="field">
              <label className="label">{fixedType} Name</label>
              <input
                name="partyName"
                required
                maxLength={100}
                className="input"
                placeholder="Letters only (no numbers)"
                value={partyName}
                onChange={e => {
                  setPartyName(sanitizeBusinessName(e.target.value));
                  if (formErr) setFormErr('');
                }}
              />
            </div>
            <div className="grid-3">
              <div className="field">
                <label className="label">Mobile (10 Digits)</label>
                <input
                  name="mobile"
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  required
                  className="input mono"
                  placeholder="10-digit number"
                  value={mobile}
                  onChange={e => {
                    setMobile(sanitizeDigits(e.target.value, 10));
                    if (formErr) setFormErr('');
                  }}
                />
              </div>
              <div className="field">
                <label className="label">State</label>
                <select name="stateCode" required className="select" value={stateCode} onChange={e => setStateCode(e.target.value)}>
                  {stateList.map(st => (
                    <option key={st.code} value={st.code}>
                      {st.name} ({st.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">GSTIN</label>
                <input
                  name="gstin"
                  required
                  minLength={15}
                  maxLength={15}
                  className="input mono"
                  value={gstin}
                  onChange={e => {
                    setGstin(sanitizeGstin(e.target.value));
                    if (formErr) setFormErr('');
                  }}
                />
              </div>
            </div>
            <div className="grid-3">
              <div className="field">
                <label className="label">Drug Licence No.</label>
                <input
                  name="dlNo"
                  required
                  maxLength={40}
                  className="input mono"
                  value={dlNo}
                  onChange={e => {
                    setDlNo(e.target.value);
                    if (formErr) setFormErr('');
                  }}
                />
              </div>
              <div className="field">
                <label className="label">DL Expiry Date</label>
                <input name="dlExpiry" type="date" required className="input" value={dlExpiry} onChange={e => setDlExpiry(e.target.value)} />
              </div>
              <div className="field">
                <label className="label">Opening Balance (₹)</label>
                <input
                  name="openingBalance"
                  type="number"
                  step="0.01"
                  placeholder="0"
                  className="input num"
                  value={openingBalance}
                  onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true, allowNegative: true })}
                  onChange={e => setOpeningBalance(e.target.value)}
                />
              </div>
            </div>
          </div>
          <div className="modal-foot">
            <button type="submit" className="btn btn-primary">{partyModal.mode === 'edit' ? `Update ${fixedType}` : `Save ${fixedType}`}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function MedicineFormModal({ medModal, db, activeShop, onClose, onSubmit, onDelete, onToast, onSwitchToStock }) {
  const [medName, setMedName] = useState(medModal.data?.name || '');
  const [brand, setBrand] = useState(medModal.data?.brand || '');
  const [category, setCategory] = useState(medModal.data?.category || (db.categories[0]?.name || 'General Medicine'));
  const [hsn, setHsn] = useState(medModal.data?.hsn || '30049099');
  const [baseUnit, setBaseUnit] = useState(medModal.data?.base_unit || 'Tablet');
  const [tabsPerStrip, setTabsPerStrip] = useState(medModal.data?.tabs_per_strip || 10);
  const [stripsPerBox, setStripsPerBox] = useState(medModal.data?.strips_per_box || 10);
  const [rackId, setRackId] = useState(medModal.data?.rack_id || 'RACK-A01');
  const [gstRate, setGstRate] = useState(String(medModal.data?.gst_rate ?? 12));
  const [ptr, setPtr] = useState(medModal.data?.ptr_per_strip || 75);
  const [minStrips, setMinStrips] = useState(
    medModal.data ? Math.round((medModal.data.min_base_qty || 0) / Math.max(1, medModal.data.tabs_per_strip || 1)) : 30
  );
  const [masters, setMasters] = useState({
    categories: db.categories || [],
    packUnits: [
      { id: 'PKU-1', name: 'Tablet' },
      { id: 'PKU-2', name: 'Capsule' },
      { id: 'PKU-3', name: 'Vial' },
      { id: 'PKU-4', name: 'Syrup' },
      { id: 'PKU-5', name: 'Drop' },
      { id: 'PKU-6', name: 'Ointment' },
      { id: 'PKU-7', name: 'Injection' }
    ],
    racks: [{ id: 'RCK-A01', code: 'RACK-A01', label: 'RACK-A01' }],
    gstSlabs: [
      { rate: 0, label: '0% (Exempt)' },
      { rate: 5, label: '5% (Essential Medicine)' },
      { rate: 12, label: '12% (Standard Pharma)' },
      { rate: 18, label: '18% (Supplements / Topical)' },
      { rate: 28, label: '28% (Special Category)' }
    ]
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest('/inventory/masters')
      .then(m => {
        if (!active) return;
        setMasters(prev => ({
          categories: Array.isArray(m.categories) ? m.categories : prev.categories,
          packUnits: Array.isArray(m.packUnits) ? m.packUnits : prev.packUnits,
          racks: Array.isArray(m.racks) ? m.racks : prev.racks,
          gstSlabs: Array.isArray(m.gstSlabs) ? m.gstSlabs : prev.gstSlabs
        }));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function deleteMasterOption(kind, opt) {
    try {
      if (kind === 'category') {
        await apiRequest(`/inventory/categories/${encodeURIComponent(opt.id)}`, { method: 'DELETE' });
        setMasters(prev => {
          const next = prev.categories.filter(c => c.id !== opt.id);
          if (category.trim().toLowerCase() === opt.value.trim().toLowerCase()) setCategory(next[0]?.name || '');
          return { ...prev, categories: next };
        });
      } else if (kind === 'packUnit') {
        await apiRequest(`/inventory/pack-units/${encodeURIComponent(opt.id)}`, { method: 'DELETE' });
        setMasters(prev => {
          const next = prev.packUnits.filter(u => u.id !== opt.id);
          if (baseUnit.trim().toLowerCase() === opt.value.trim().toLowerCase()) setBaseUnit(next[0]?.name || '');
          return { ...prev, packUnits: next };
        });
      } else if (kind === 'rack') {
        await apiRequest(`/inventory/racks/${encodeURIComponent(opt.id)}`, { method: 'DELETE' });
        setMasters(prev => {
          const next = prev.racks.filter(rk => rk.id !== opt.id);
          if (rackId.trim().toUpperCase() === opt.value.trim().toUpperCase()) setRackId(next[0]?.code || '');
          return { ...prev, racks: next };
        });
      } else if (kind === 'gst') {
        await apiRequest(`/inventory/gst-slabs/${encodeURIComponent(opt.value)}`, { method: 'DELETE' });
        setMasters(prev => {
          const next = prev.gstSlabs.filter(g => String(g.rate) !== String(opt.value));
          if (Number(gstRate) === Number(opt.value)) setGstRate(next[0] !== undefined ? String(next[0].rate) : '');
          return { ...prev, gstSlabs: next };
        });
      }
      if (onToast) onToast(`Deleted "${opt.label}".`, 'info', { banner: true });
    } catch (err) {
      if (onToast) onToast(err.message || 'Could not delete entry.', 'err');
    }
  }

  async function handleConfirmDelete() {
    if (!onDelete || !medModal.data || deleting) return;
    setDeleting(true);
    try {
      await onDelete(medModal.data);
    } finally {
      setDeleting(false);
    }
  }

  const safeTabs = Math.max(1, Number(tabsPerStrip) || 1);
  const safeSpb = Math.max(1, Number(stripsPerBox) || 1);
  const medBatches = db.batches.filter(b => b.shop_id === activeShop.shop_id && b.medicine_id === medModal.data?.id);

  return (
    <div className="backdrop" onClick={e => { if (e.target === e.currentTarget && !confirmDelete) onClose(); }}>
      <div className="modal">
        <div className="modal-head">
          <h3 className="panel-title">{medModal.mode === 'edit' ? 'Edit Medicine' : 'Add New Medicine'}</h3>
          <RedCloseButton onClick={onClose} size="xs" />
        </div>
        <form onSubmit={onSubmit}>
          <div className="modal-body stack-sm">
            <div className="grid-3">
              <div className="field">
                <label className="label">Medicine Name</label>
                <input name="medName" required maxLength={120} className="input" value={medName} onChange={e => setMedName(e.target.value)} />
              </div>
              <div className="field">
                <label className="label">Brand / Manufacturer</label>
                <input
                  name="brand"
                  required
                  maxLength={100}
                  className="input"
                  placeholder="Letters only (e.g. Cipla)"
                  value={brand}
                  onChange={e => setBrand(sanitizeBusinessName(e.target.value))}
                />
              </div>
              <div className="field">
                <label className="label">Category *</label>
                <MasterComboInput
                  name="category"
                  required
                  maxLength={60}
                  placeholder="Select or type category"
                  value={category}
                  onChange={setCategory}
                  options={(masters.categories || []).map(c => ({ id: c.id, value: c.name, label: c.name }))}
                  onDeleteOption={opt => deleteMasterOption('category', opt)}
                />
              </div>
            </div>
            <div className="grid-4">
              <div className="field">
                <label className="label">Pack Unit *</label>
                <MasterComboInput
                  name="baseUnit"
                  required
                  maxLength={30}
                  placeholder="e.g. Tablet, Capsule, Vial"
                  value={baseUnit}
                  onChange={setBaseUnit}
                  options={(masters.packUnits || []).map(u => ({ id: u.id, value: u.name, label: u.name }))}
                  onDeleteOption={opt => deleteMasterOption('packUnit', opt)}
                />
              </div>
              <div className="field">
                <label className="label">{baseUnit || 'Unit'}s / Strip</label>
                <input
                  name="tabsPerStrip"
                  type="number"
                  min="1"
                  required
                  className="input num"
                  value={tabsPerStrip}
                  onKeyDown={e => blockNonNumericKey(e)}
                  onChange={e => setTabsPerStrip(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="label">Strips / Carton</label>
                <input
                  name="stripsPerBox"
                  type="number"
                  min="1"
                  required
                  className="input num"
                  value={stripsPerBox}
                  onKeyDown={e => blockNonNumericKey(e)}
                  onChange={e => setStripsPerBox(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="label">Rack ID *</label>
                <MasterComboInput
                  name="rackId"
                  required
                  maxLength={24}
                  inputClassName="mono"
                  placeholder="e.g. RACK-A01"
                  transformInput={v => v.toUpperCase().replace(/[^A-Z0-9-]/g, '')}
                  value={rackId}
                  onChange={setRackId}
                  options={(masters.racks || []).map(rk => ({ id: rk.id, value: rk.code, label: rk.code }))}
                  onDeleteOption={opt => deleteMasterOption('rack', opt)}
                />
              </div>
            </div>

            <div className="notice" style={{ padding: '7px 12px', fontSize: 12 }}>
              Wholesale Pack: <strong>1 Carton = {safeSpb} Strips</strong> ({safeSpb * safeTabs} {baseUnit || 'Unit'}s) · PTR: <strong>₹{Number(ptr || 0).toFixed(2)}/Strip</strong>
            </div>

            <div className="grid-4">
              <div className="field">
                <label className="label">HSN</label>
                <input
                  name="hsn"
                  type="text"
                  inputMode="numeric"
                  maxLength={8}
                  required
                  className="input mono"
                  value={hsn}
                  onChange={e => setHsn(sanitizeDigits(e.target.value, 8))}
                />
              </div>
              <div className="field">
                <label className="label">GST % *</label>
                <MasterComboInput
                  name="gstRate"
                  required
                  maxLength={6}
                  inputMode="decimal"
                  suffix="%"
                  numericCompare
                  placeholder="e.g. 12"
                  transformInput={v => v.replace(/[^0-9.]/g, '')}
                  value={gstRate}
                  onChange={setGstRate}
                  options={(masters.gstSlabs || []).map(g => ({
                    id: String(g.rate),
                    value: String(g.rate),
                    label: g.label || `${g.rate}%`
                  }))}
                  onDeleteOption={opt => deleteMasterOption('gst', opt)}
                />
              </div>
              <div className="field">
                <label className="label">MRP / Strip (₹)</label>
                <input
                  name="mrp"
                  type="number"
                  min="0"
                  step="0.5"
                  required
                  className="input num"
                  defaultValue={medModal.data?.mrp_per_strip || 100}
                  onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                />
              </div>
              <div className="field">
                <label className="label">PTR / Strip (₹)</label>
                <input
                  name="ptr"
                  type="number"
                  min="0"
                  step="0.5"
                  required
                  className="input num"
                  value={ptr}
                  onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                  onChange={e => setPtr(e.target.value)}
                />
              </div>
            </div>
            <div className="grid-2">
              <div className="field">
                <label className="label">Barcode</label>
                <input name="barcode" className="input mono" defaultValue={medModal.data?.barcode || `GP-${Math.floor(1000 + Math.random() * 9000)}`} />
              </div>
              <div className="field">
                <label className="label">Low Stock Alert (Strips)</label>
                <input
                  name="minStrips"
                  type="number"
                  min="0"
                  required
                  className="input num"
                  value={minStrips}
                  onKeyDown={e => blockNonNumericKey(e)}
                  onChange={e => setMinStrips(e.target.value)}
                />
              </div>
            </div>

            {medModal.mode === 'edit' && (
              <div className="glass-well stack-xs" style={{ padding: '10px 14px', marginTop: 4 }}>
                <div className="toolbar">
                  <div className="cell-title" style={{ fontSize: 12.5 }}>
                    Batches &amp; Expiry ({medBatches.length})
                  </div>
                  <button
                    type="button"
                    className="btn btn-tint btn--xs"
                    onClick={() => onSwitchToStock(medModal.data)}
                  >
                    + Add Stock Batch
                  </button>
                </div>
                {medBatches.length === 0 ? (
                  <div className="cell-sub">No batches added yet. Click &quot;+ Add Stock Batch&quot; to add batch &amp; expiry.</div>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {medBatches.map(b => {
                      const totStr = round2((Number(b.sealed_cartons) * safeSpb) + (Number(b.open_base_qty) / safeTabs));
                      return (
                        <span key={b.id} className="badge badge--neutral mono">
                          {b.batch_no} · Exp {fmtDate(b.expiry_date)} ({totStr} Str)
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="modal-foot" style={{ justifyContent: medModal.mode === 'edit' ? 'space-between' : 'flex-end' }}>
            {medModal.mode === 'edit' && (
              <button
                type="button"
                className="btn btn-close-danger"
                onClick={() => setConfirmDelete(true)}
              >
                Delete Medicine
              </button>
            )}
            <button type="submit" className="btn btn-primary">Save Medicine</button>
          </div>
        </form>
      </div>

      {confirmDelete && medModal.mode === 'edit' && (
        <div
          className="backdrop backdrop--sweet"
          role="dialog"
          aria-modal="true"
          onClick={e => { if (e.target === e.currentTarget && !deleting) setConfirmDelete(false); }}
        >
          <div className="sweet-alert-card">
            <div className="sweet-icon-ring sweet-icon-ring--err">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14H6L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
                <path d="M9 6V4h6v2" />
              </svg>
            </div>
            <h3 className="sweet-title">Delete Medicine?</h3>
            <p className="sweet-msg">
              Are you sure you want to delete &quot;{medModal.data?.name}&quot;? Active stock for this medicine will be removed from Inventory.
            </p>
            <div style={{ display: 'flex', gap: 10, width: '100%', marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-glass"
                style={{ flex: 1 }}
                disabled={deleting}
                onClick={() => setConfirmDelete(false)}
              >
                No, Keep
              </button>
              <button
                type="button"
                className="btn btn-close-danger"
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={deleting}
                onClick={handleConfirmDelete}
              >
                {deleting ? 'Deleting...' : 'Yes, Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function StockBatchModal({ stockModal, db, today, onClose, onSubmit }) {
  const [cartons, setCartons] = useState('');
  const [strips, setStrips] = useState(1);
  const [purchaseRate, setPurchaseRate] = useState(round2((stockModal.ptr_per_strip || 50) * 0.85));
  const [saleRateStrip, setSaleRateStrip] = useState(round2(stockModal.ptr_per_strip || 50));

  const spb = Math.max(1, Number(stockModal.strips_per_box) || 1);
  const totalStrips = Math.max(0, Number(cartons) || 0) * spb + Math.max(0, Number(strips) || 0);

  return (
    <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-head">
          <div>
            <h3 className="panel-title">Add Batch &amp; Expiry Stock</h3>
            <div className="cell-sub">{stockModal.name} · 1 Carton = {spb} Strips</div>
          </div>
          <RedCloseButton onClick={onClose} size="xs" />
        </div>
        <form onSubmit={onSubmit}>
          <div className="modal-body stack-sm">
            <div className="field">
              <label className="label">Supplier (Optional)</label>
              <select name="supplierId" className="select" defaultValue="">
                <option value="">-- Direct Entry (Without Supplier Bill) --</option>
                {db.parties.filter(p => p.type === 'Supplier').map(s => (
                  <option key={s.id} value={s.id}>{s.name} ({s.state})</option>
                ))}
              </select>
            </div>
            <div className="grid-2">
              <div className="field">
                <label className="label">Batch ID</label>
                <div className="input mono" style={{ display: 'flex', alignItems: 'center', color: 'var(--accent)', fontWeight: 600 }}>
                  Auto-generated sequentially
                </div>
              </div>
              <div className="field">
                <label className="label">Expiry Date</label>
                <input name="expiryDate" type="date" required min={today} className="input" defaultValue={addDays(today, 365)} />
              </div>
            </div>
            <div className="grid-2">
              <div className="field">
                <label className="label">Cartons (1C = {spb} Str)</label>
                <input name="cartons" type="number" min="0" placeholder="0" className="input num" value={cartons} onKeyDown={e => blockNonNumericKey(e)} onChange={e => setCartons(e.target.value)} />
              </div>
              <div className="field">
                <label className="label">Strips</label>
                <input name="strips" type="number" min="0" placeholder="0" className="input num" value={strips} onKeyDown={e => blockNonNumericKey(e)} onChange={e => setStrips(e.target.value)} />
              </div>
            </div>
            <div className="notice" style={{ padding: '8px 12px', fontSize: 12 }}>
              Total Adding: <strong>{totalStrips} Strips</strong> · Cost Value <strong>₹{round2(totalStrips * (Number(purchaseRate) || 0)).toFixed(2)}</strong>
            </div>
            <div className="grid-2">
              <div className="field">
                <label className="label">Purchase Rate / Strip (₹)</label>
                <input
                  name="purchaseRate"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  className="input num"
                  value={purchaseRate}
                  onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                  onChange={e => setPurchaseRate(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="label">Sale Rate (PTR / Strip ₹)</label>
                <input
                  name="saleRateStrip"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  className="input num"
                  value={saleRateStrip}
                  onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                  onChange={e => setSaleRateStrip(e.target.value)}
                />
              </div>
            </div>
          </div>
          <div className="modal-foot">
            <button type="submit" className="btn btn-primary">Save Batch Stock</button>
          </div>
        </form>
      </div>
    </div>
  );
}
