import { initializeApp, getApps, deleteApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  getFirestore, collection, doc, setDoc, updateDoc, deleteDoc,
  onSnapshot, runTransaction, writeBatch, query, orderBy
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const SHOP_NAME = 'NexGate Shop';
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDEodKutxUxw_fChy5N1Qho5_sTrwhcmZU',
  authDomain: 'nexgate-3e554.firebaseapp.com',
  projectId: 'nexgate-3e554',
  storageBucket: 'nexgate-3e554.firebasestorage.app',
  messagingSenderId: '223681590698',
  appId: '1:223681590698:web:977de7cfb0bfecb334e7d3'
};

const DB_CONFIG_STORAGE_KEY = 'pg_shop_v4_db_config';
const OWNER_USER = 'admin';
const DEFAULT_GAMES = ['Roblox', 'Liên Quân', 'Genshin Impact'];
const PLACEHOLDER_IMG = 'https://images.unsplash.com/photo-1542751371-adc38448a05e?auto=format&fit=crop&w=800&q=80';

const KEYS = {
  settings: 'pg_shop_v4_settings',
  games: 'pg_shop_v4_games',
  products: 'pg_shop_v4_products',
  orders: 'pg_shop_v4_orders',
  topups: 'pg_shop_v4_topups',
  users: 'pg_shop_v4_users',
  ledger: 'pg_shop_v4_ledger',
  session: 'pg_shop_v4_session',
  sound: 'pg_shop_v4_sound'
};

let firebaseApp = null, auth = null, db = null, cloudEnabled = false, currentAuthUser = null, unsubs = [];
let shopSettings = { name: SHOP_NAME };
let gamesList = [], productsList = [], ordersList = [], topupsList = [], usersList = [], ledgerList = [];
let currentView = 'shop', currentAdminTab = 'orders', adminOrderFilter = 'all', selectedGame = 'all';
let authMode = 'login', selectedProductId = null;
let soundEnabled = localStorage.getItem(KEYS.sound) !== 'off';
let audioCtx = null;
let isSubmittingProduct = false, isSubmittingOrder = false, isSubmittingTopup = false;
let knownOrderIds = new Set(), knownTopupIds = new Set(), hasLoadedOrdersOnce = false, hasLoadedTopupsOnce = false;

const readLocal = (key, fallback = []) => {
  try { const raw = localStorage.getItem(key); if (!raw) return fallback; const p = JSON.parse(raw); return p ?? fallback; } catch { return fallback; }
};
const writeLocal = (key, val) => { try { localStorage.setItem(key, JSON.stringify(val)); } catch {} };
const normalizeGameName = (n) => String(n || '').trim().replace(/\s+/g, ' ');
const normalizeGamesList = (raw) => {
  const out = [], seen = new Set();
  for (const item of (Array.isArray(raw) && raw.length ? raw : DEFAULT_GAMES)) {
    const clean = normalizeGameName(typeof item === 'string' ? item : item?.name);
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase()); out.push(clean);
  }
  return out.length ? out : [...DEFAULT_GAMES];
};
const getGameDocId = (n) => encodeURIComponent(normalizeGameName(n).toLowerCase());
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
const fmtPrice = (n) => Number(n || 0).toLocaleString('vi-VN') + 'đ';
const getSession = () => { try { return JSON.parse(localStorage.getItem(KEYS.session) || 'null'); } catch { return null; } };
const setSession = (s) => s ? localStorage.setItem(KEYS.session, JSON.stringify(s)) : localStorage.removeItem(KEYS.session);
const getUserRecord = (u) => usersList.find((x) => String(x.username || x.id || '').toLowerCase() === String(u || '').trim().toLowerCase()) || null;
const getUserBalance = (u) => Math.max(0, Number(getUserRecord(u)?.balance || 0));
const getAdminPassword = () => String(shopSettings?.adminPassword || '123456');

function applyShopBranding() {
  const name = normalizeGameName(shopSettings?.name) || SHOP_NAME;
  document.title = `${name} — Cửa Hàng Vật Phẩm & Acc Game`;
  const brand = document.getElementById('brand-name');
  if (brand) brand.textContent = name;
  const hero = document.getElementById('hero-title');
  if (hero) hero.textContent = `Kho Vật Phẩm & Tài Khoản ${name}`;
  const inp = document.getElementById('shop-name-input');
  if (inp && document.activeElement !== inp) inp.value = name;
}

async function saveShopName() {
  if (getSession()?.role !== 'admin') return;
  const name = normalizeGameName(document.getElementById('shop-name-input')?.value) || SHOP_NAME;
  shopSettings = { ...shopSettings, name };
  writeLocal(KEYS.settings, shopSettings);
  if (cloudEnabled && currentAuthUser) await setDoc(publicDoc('settings', 'shop'), shopSettings, { merge: true });
  applyShopBranding();
  showToast('Đã đổi tên shop', name, 'success');
}

async function recordLedger(username, delta, type, note = '') {
  const entry = {
    id: 'LD' + Date.now() + Math.random().toString(36).slice(2, 5),
    username, delta: Number(delta || 0), type, note,
    createdAt: Date.now(), createdAtLabel: new Date().toLocaleString('vi-VN')
  };
  ledgerList.unshift(entry);
  ledgerList = ledgerList.slice(0, 300);
  writeLocal(KEYS.ledger, ledgerList);
  if (cloudEnabled && currentAuthUser) await setDoc(publicDoc('ledger', entry.id), entry).catch(() => {});
}

function unlockAudio() {
  try {
    if (!audioCtx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) audioCtx = new AC(); }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  } catch {}
}
function playTing() {
  if (!soundEnabled) return;
  try {
    unlockAudio(); if (!audioCtx) return;
    const now = audioCtx.currentTime, osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = 'sine'; osc.frequency.setValueAtTime(1046.5, now); osc.frequency.exponentialRampToValueAtTime(1567.98, now + 0.08);
    gain.gain.setValueAtTime(0.001, now); gain.gain.exponentialRampToValueAtTime(0.22, now + 0.015); gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);
    osc.connect(gain); gain.connect(audioCtx.destination); osc.start(now); osc.stop(now + 0.58);
  } catch {}
}
function toggleSound() { soundEnabled = !soundEnabled; localStorage.setItem(KEYS.sound, soundEnabled ? 'on' : 'off'); updateSoundIcon(); if (soundEnabled) playTing(); }
function updateSoundIcon() { const i = document.getElementById('sound-icon'); if (i) { i.setAttribute('data-lucide', soundEnabled ? 'volume-2' : 'volume-x'); window.lucide?.createIcons(); } }

function showToast(title, message = '', type = 'info') {
  const c = document.getElementById('toast-container'); if (!c) return;
  const styles = { success: 'border-emerald-500/50 bg-slate-900/95 text-emerald-200', error: 'border-rose-500/50 bg-slate-900/95 text-rose-200', info: 'border-indigo-500/50 bg-slate-900/95 text-indigo-200' };
  const el = document.createElement('div');
  el.className = `toast-enter pointer-events-auto border ${styles[type] || styles.info} rounded-xl px-4 py-3 shadow-2xl flex items-start gap-3`;
  el.innerHTML = `<div class="flex-1 min-w-0"><div class="text-sm font-bold">${escapeHtml(title)}</div>${message ? `<div class="text-xs text-slate-300 mt-0.5 break-words">${escapeHtml(message)}</div>` : ''}</div><button type="button" class="text-slate-400 hover:text-white text-xs font-bold">✕</button>`;
  el.querySelector('button').onclick = () => el.remove();
  c.appendChild(el);
  setTimeout(() => el.isConnected && el.remove(), 4500);
}
const openModal = (id) => document.getElementById(id)?.classList.remove('hidden');
const closeModal = (id) => document.getElementById(id)?.classList.add('hidden');
const publicCol = (n) => collection(db, n);
const publicDoc = (n, id) => doc(db, n, String(id));
const cleanupListeners = () => { unsubs.forEach((f) => { try { f(); } catch {} }); unsubs = []; };

function getActiveFirebaseConfig() {
  try { const raw = localStorage.getItem(DB_CONFIG_STORAGE_KEY); if (raw) { const p = JSON.parse(raw); if (p?.apiKey && p?.projectId) return p; } } catch {}
  return (DEFAULT_FIREBASE_CONFIG.apiKey && DEFAULT_FIREBASE_CONFIG.projectId) ? DEFAULT_FIREBASE_CONFIG : null;
}

function updateSyncBanner(state, detail = '') {
  const mini = document.getElementById('db-mini-status'), banner = document.getElementById('sync-banner'), text = document.getElementById('sync-banner-text'), hint = document.getElementById('sync-banner-hint'), badge = document.getElementById('db-mode-badge'), log = document.getElementById('db-status-log');
  if (state === 'connected') {
    if (mini) mini.textContent = `Firestore • ${detail}`;
    if (banner) banner.className = 'border-t border-emerald-900/60 bg-emerald-950/40 px-3 sm:px-4 py-1.5 text-[11px] sm:text-xs';
    if (text) { text.className = 'text-emerald-300 font-semibold'; text.textContent = `Đã kết nối Firestore (${detail}).`; }
    if (hint) hint.textContent = 'Đồng bộ thời gian thực.';
    if (badge) { badge.className = 'px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'; badge.textContent = 'Firestore Online'; }
    if (log) log.textContent = `Trạng thái: Firestore Online (${detail}).`;
  } else {
    if (mini) mini.textContent = 'LocalStorage v4.1';
    if (banner) banner.className = 'border-t border-slate-800/70 bg-slate-900/80 px-3 sm:px-4 py-1.5 text-[11px] sm:text-xs';
    if (text) { text.className = 'text-amber-300 font-medium'; text.textContent = 'Đang chạy LocalStorage v4.1 (vào Admin → Database & Backup để gắn Firestore mới).'; }
    if (hint) hint.textContent = detail || '';
    if (badge) { badge.className = 'px-3 py-1 rounded-full text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30'; badge.textContent = 'LocalStorage'; }
    if (log) log.textContent = `Trạng thái: LocalStorage (${detail || 'chưa có config'}).`;
  }
}

function updateDbCounts() {
  const s = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
  s('db-count-products', productsList.length); s('db-count-orders', ordersList.length);
  s('db-count-users', usersList.filter((u) => u.role === 'customer').length); s('db-count-notifs', gamesList.length);
}

async function initDatabase() {
  shopSettings = { name: SHOP_NAME, ...(readLocal(KEYS.settings, { name: SHOP_NAME }) || {}) };
  gamesList = normalizeGamesList(readLocal(KEYS.games, []));
  productsList = readLocal(KEYS.products, []);
  ordersList = readLocal(KEYS.orders, []);
  topupsList = readLocal(KEYS.topups, []);
  usersList = readLocal(KEYS.users, []);
  ledgerList = readLocal(KEYS.ledger, []);

  const config = getActiveFirebaseConfig();
  const cfgInput = document.getElementById('firebase-config-input');
  if (cfgInput && !cfgInput.value.trim()) cfgInput.value = JSON.stringify(config || DEFAULT_FIREBASE_CONFIG, null, 2);

  renderAll();
  if (!config) { cloudEnabled = false; updateSyncBanner('local', 'Chưa cấu hình apiKey / projectId.'); return; }

  try {
    cleanupListeners();
    for (const app of getApps()) await deleteApp(app);
    firebaseApp = initializeApp(config); auth = getAuth(firebaseApp); db = getFirestore(firebaseApp);
    onAuthStateChanged(auth, (user) => { currentAuthUser = user; if (user) { cloudEnabled = true; updateSyncBanner('connected', config.projectId); startCloudListeners(); } });
    await signInAnonymously(auth);
  } catch (err) { cloudEnabled = false; updateSyncBanner('local', err?.message || 'Lỗi kết nối Firebase.'); }
}

function startCloudListeners() {
  cleanupListeners();
  window.nexgateFirestore = { db, modular: { collection, doc, setDoc, query, orderBy, onSnapshot } };
  window.NexGateTickets?.refresh?.();

  unsubs.push(onSnapshot(publicDoc('settings', 'shop'), (snap) => {
    if (snap.exists()) { shopSettings = { ...shopSettings, ...snap.data() }; writeLocal(KEYS.settings, shopSettings); applyShopBranding(); }
  }));
  unsubs.push(onSnapshot(publicCol('games'), (snap) => {
    const g = []; snap.forEach((d) => { const n = normalizeGameName(d.data()?.name || decodeURIComponent(d.id)); if (n) g.push(n); });
    if (g.length) { gamesList = normalizeGamesList(g); writeLocal(KEYS.games, gamesList); }
    renderGameTabs(); renderGameSelects(); renderAdminGames(); updateDbCounts();
  }));
  unsubs.push(onSnapshot(publicCol('products'), (snap) => {
    const list = []; snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    productsList = list; writeLocal(KEYS.products, productsList); renderShop(); renderAdminProducts(); updateDbCounts();
  }));
  unsubs.push(onSnapshot(publicCol('orders'), (snap) => {
    const list = []; snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const s = getSession();
    if (hasLoadedOrdersOnce && s?.role === 'admin') for (const o of list) if (!knownOrderIds.has(o.id)) { playTing(); showToast('Đơn hàng mới!', `${o.customer} đặt ${o.qty}x ${o.productName}`, 'info'); }
    knownOrderIds = new Set(list.map((x) => x.id)); hasLoadedOrdersOnce = true;
    ordersList = list; writeLocal(KEYS.orders, ordersList); renderOrders(); renderAccountHistory(); renderAdminOrders(); updateBadges(); updateDbCounts();
  }));
  unsubs.push(onSnapshot(publicCol('topups'), (snap) => {
    const list = []; snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const s = getSession();
    if (hasLoadedTopupsOnce && s?.role === 'admin') for (const t of list) if (!knownTopupIds.has(t.id)) { playTing(); showToast('Nạp thẻ mới!', `${t.username} gửi ${t.provider} ${fmtPrice(t.amount)}`, 'info'); }
    knownTopupIds = new Set(list.map((x) => x.id)); hasLoadedTopupsOnce = true;
    topupsList = list; writeLocal(KEYS.topups, topupsList); renderTopups(); renderAccountHistory(); renderAdminTopups(); updateBadges();
  }));
  unsubs.push(onSnapshot(publicCol('users'), (snap) => {
    const list = []; snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    usersList = list; writeLocal(KEYS.users, usersList); updateBalanceUI(); renderAccountProfile(); renderAdminUsers(); updateDbCounts();
  }));
  unsubs.push(onSnapshot(publicCol('ledger'), (snap) => {
    const list = []; snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    ledgerList = list.slice(0, 300); writeLocal(KEYS.ledger, ledgerList); renderAccountHistory();
  }));
}

function switchView(view) {
  currentView = view;
  const s = getSession();
  if ((view === 'orders' || view === 'account') && !s) { openAuthModal('login'); return; }
  if (view === 'admin' && s?.role !== 'admin') { showToast('Không có quyền', '', 'error'); return; }
  for (const v of ['shop', 'topup', 'orders', 'account', 'admin']) {
    document.getElementById(`view-${v}`)?.classList.toggle('hidden', v !== view);
    const nav = document.getElementById(`nav-${v}`);
    if (nav) {
      const active = v === view;
      nav.className = active ? 'px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold bg-indigo-600 text-white transition relative'
        : v === 'admin' ? 'hidden px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold text-amber-400 hover:bg-slate-800 items-center gap-1.5 transition relative'
        : v === 'topup' ? 'px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold text-emerald-300 hover:bg-slate-800 transition relative'
        : `${(v === 'orders' || v === 'account') && !s ? 'hidden ' : ''}px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold text-slate-300 hover:bg-slate-800 transition relative`;
      if (v === 'admin' && s?.role === 'admin') { nav.classList.remove('hidden'); nav.classList.add('flex'); }
      if ((v === 'orders' || v === 'account') && s) nav.classList.remove('hidden');
    }
  }
  renderAll();
}
function switchAdminTab(tab) {
  currentAdminTab = tab;
  for (const t of ['orders', 'topups', 'products', 'users', 'db']) {
    document.getElementById(`admin-panel-${t}`)?.classList.toggle('hidden', t !== tab);
    const btn = document.getElementById(`admin-tab-${t}`);
    if (btn) btn.className = t === tab ? 'px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-indigo-600 text-white relative' : 'px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 relative';
  }
  renderAll();
}
function setAdminOrderFilter(f) { adminOrderFilter = f; renderAdminOrders(); }
function openAuthModal(mode = 'login') { setAuthMode(mode); openModal('auth-modal'); }
function setAuthMode(mode) {
  authMode = mode; const isLogin = mode === 'login';
  document.getElementById('auth-modal-title').textContent = isLogin ? 'Đăng nhập' : 'Đăng ký khách';
  document.getElementById('auth-submit-btn').textContent = isLogin ? 'Đăng nhập' : 'Tạo tài khoản';
  document.getElementById('tab-login').className = isLogin ? 'flex-1 py-1.5 rounded-lg text-xs sm:text-sm font-semibold bg-indigo-600 text-white' : 'flex-1 py-1.5 rounded-lg text-xs sm:text-sm font-semibold text-slate-400';
  document.getElementById('tab-register').className = !isLogin ? 'flex-1 py-1.5 rounded-lg text-xs sm:text-sm font-semibold bg-indigo-600 text-white' : 'flex-1 py-1.5 rounded-lg text-xs sm:text-sm font-semibold text-slate-400';
}

async function handleAuth(e) {
  e.preventDefault();
  const username = document.getElementById('auth-user').value.trim(), password = document.getElementById('auth-pass').value;
  if (!username || !password) return;
  if (username.toLowerCase() === OWNER_USER && password === getAdminPassword()) { setSession({ username: OWNER_USER, role: 'admin' }); closeModal('auth-modal'); updateHeader(); switchView('admin'); return; }
  const existing = getUserRecord(username);
  if (authMode === 'register') {
    if (existing) { showToast('Tên đã tồn tại', '', 'error'); return; }
    const userDoc = { username, password, role: 'customer', balance: 0, email: '', phone: '', createdAt: Date.now() };
    usersList.push(userDoc); writeLocal(KEYS.users, usersList);
    if (cloudEnabled && currentAuthUser) await setDoc(publicDoc('users', username.toLowerCase()), userDoc, { merge: true });
    setSession({ username, role: 'customer' }); closeModal('auth-modal'); updateHeader(); switchView('shop'); return;
  }
  if (!existing || existing.password !== password) { showToast('Sai tài khoản hoặc mật khẩu', '', 'error'); return; }
  setSession({ username: existing.username, role: 'customer' }); closeModal('auth-modal'); updateHeader(); switchView('shop');
}
function logout() { setSession(null); updateHeader(); updateBalanceUI(); switchView('shop'); }

function updateHeader() {
  const s = getSession(), authArea = document.getElementById('auth-area');
  if (s) {
    authArea.innerHTML = `<span id="header-balance-display" class="${s.role === 'customer' ? '' : 'hidden '}px-2.5 py-1.5 rounded-lg text-xs font-extrabold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">${fmtPrice(getUserBalance(s.username))}</span><span class="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-200">${escapeHtml(s.username)}</span><button type="button" onclick="window.app.logout()" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-rose-600/80 hover:bg-rose-600 text-white transition">Thoát</button>`;
  } else {
    authArea.innerHTML = `<button type="button" onclick="window.app.openAuthModal('login')" class="px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 transition">Đăng nhập</button><button type="button" onclick="window.app.openAuthModal('register')" class="px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition">Đăng ký</button>`;
  }
  const isAdmin = s?.role === 'admin';
  const adminNav = document.getElementById('nav-admin');
  adminNav.classList.toggle('hidden', !isAdmin); adminNav.classList.toggle('flex', isAdmin);
  document.getElementById('nav-orders').classList.toggle('hidden', !s);
  document.getElementById('nav-account').classList.toggle('hidden', !s);
  updateBadges();
}
function updateBalanceUI() {
  const s = getSession(), formatted = fmtPrice(s && s.role === 'customer' ? getUserBalance(s.username) : 0);
  for (const id of ['topup-balance-display', 'acc-balance']) { const el = document.getElementById(id); if (el) el.textContent = formatted; }
  const h = document.getElementById('header-balance-display');
  if (h) { h.textContent = formatted; h.classList.toggle('hidden', !(s && s.role === 'customer')); }
}
function updateBadges() {
  const s = getSession(), po = ordersList.filter((o) => o.status === 'Chờ xử lý').length, pt = topupsList.filter((t) => t.status === 'Chờ duyệt').length;
  const ab = document.getElementById('admin-badge'); if (ab) { ab.textContent = String(po + pt); ab.classList.toggle('hidden', po + pt === 0); }
  const tb = document.getElementById('admin-topup-badge'); if (tb) { tb.textContent = String(pt); tb.classList.toggle('hidden', pt === 0); }
  const cb = document.getElementById('customer-badge'); if (cb) cb.classList.toggle('hidden', !(s?.role === 'customer' && ordersList.some((o) => o.customer === s.username && o.status === 'Hoàn tất')));
}

function renderGameTabs() {
  const w = document.getElementById('game-tabs'); if (!w) return;
  w.innerHTML = ['all', ...gamesList].map((g) => `<button type="button" onclick="window.app.selectGame('${escapeHtml(g)}')" class="px-3.5 py-1.5 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition ${selectedGame === g ? 'bg-indigo-600 text-white' : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'}">${escapeHtml(g === 'all' ? 'Tất cả game' : g)}</button>`).join('');
}
function selectGame(g) { selectedGame = g; renderGameTabs(); renderShop(); }
function renderGameSelects() { const sel = document.getElementById('p-game'); if (!sel) return; const prev = sel.value; sel.innerHTML = gamesList.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join(''); if (prev && gamesList.includes(prev)) sel.value = prev; }
function renderAdminGames() { const w = document.getElementById('admin-games-list'); if (!w) return; w.innerHTML = gamesList.map((g) => `<span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs font-semibold">${escapeHtml(g)}<button type="button" onclick="window.app.deleteGame('${escapeHtml(g)}')" class="text-rose-400 font-bold">✕</button></span>`).join(''); }

async function handleAddGame(e) {
  e.preventDefault(); if (getSession()?.role !== 'admin') return;
  const inp = document.getElementById('g-name'), name = normalizeGameName(inp.value);
  if (!name || gamesList.some((g) => g.toLowerCase() === name.toLowerCase())) return;
  gamesList = normalizeGamesList([...gamesList, name]); writeLocal(KEYS.games, gamesList);
  if (cloudEnabled && currentAuthUser) await setDoc(publicDoc('games', getGameDocId(name)), { name, createdAt: Date.now() }, { merge: true });
  inp.value = ''; renderAll(); showToast('Đã thêm game', name, 'success');
}
async function deleteGame(name) {
  if (getSession()?.role !== 'admin') return;
  gamesList = gamesList.filter((g) => g.toLowerCase() !== String(name).toLowerCase()); if (!gamesList.length) gamesList = [...DEFAULT_GAMES];
  if (selectedGame.toLowerCase() === String(name).toLowerCase()) selectedGame = 'all';
  writeLocal(KEYS.games, gamesList);
  if (cloudEnabled && currentAuthUser) await deleteDoc(publicDoc('games', getGameDocId(name))).catch(() => {});
  renderAll();
}

function renderShop() {
  const grid = document.getElementById('product-grid'); if (!grid) return;
  const q = (document.getElementById('search-input')?.value || '').trim().toLowerCase();
  const cat = document.getElementById('category-filter')?.value || 'all';
  const sort = document.getElementById('sort-filter')?.value || 'newest';
  const inStockOnly = !!document.getElementById('in-stock-only')?.checked;

  let items = productsList.filter((p) => {
    const stock = Math.max(0, Number(p.stock ?? 0));
    return (selectedGame === 'all' || String(p.game || '').toLowerCase() === selectedGame.toLowerCase())
      && (cat === 'all' || p.category === cat)
      && (!inStockOnly || stock > 0)
      && (!q || String(p.name || '').toLowerCase().includes(q) || String(p.desc || '').toLowerCase().includes(q));
  });
  if (sort === 'price-asc') items = [...items].sort((a, b) => Number(a.price || 0) - Number(b.price || 0));
  if (sort === 'price-desc') items = [...items].sort((a, b) => Number(b.price || 0) - Number(a.price || 0));

  if (!items.length) { grid.innerHTML = `<div class="col-span-full text-center py-12 text-slate-400 bg-slate-900/50 border border-slate-800 rounded-2xl">Chưa có vật phẩm phù hợp.</div>`; return; }
  grid.innerHTML = items.map((p) => {
    const stock = Math.max(0, Number(p.stock ?? 0)), out = stock <= 0;
    return `<div class="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden flex flex-col">
      <div class="relative aspect-[16/10] bg-slate-950 overflow-hidden"><img src="${escapeHtml(p.image || PLACEHOLDER_IMG)}" alt="${escapeHtml(p.name)}" class="w-full h-full object-cover" /><span class="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-950/85 text-indigo-300 border border-indigo-500/30">${escapeHtml(p.game || 'Khác')}</span><span class="absolute top-2.5 right-2.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${out ? 'bg-rose-600 text-white' : 'bg-slate-950/85 text-slate-200'}">${out ? 'Hết hàng' : `Còn ${stock}`}</span></div>
      <div class="p-4 flex-1 flex flex-col justify-between gap-3"><div><div class="text-[11px] text-slate-400">${escapeHtml(p.category || 'Khác')}</div><h3 class="font-bold text-base mt-0.5 line-clamp-1">${escapeHtml(p.name)}</h3><p class="text-xs text-slate-400 mt-1 line-clamp-2">${escapeHtml(p.desc || 'Giao nhanh sau khi đặt.')}</p></div><div class="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/80"><span class="font-extrabold text-emerald-400 text-base">${fmtPrice(p.price)}</span><button type="button" ${out ? 'disabled' : ''} onclick="window.app.openBuyModal('${escapeHtml(p.id)}')" class="px-3.5 py-2 rounded-xl text-xs font-bold ${out ? 'bg-slate-800 text-slate-500 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-500 text-white'} transition">${out ? 'Hết hàng' : 'Mua ngay'}</button></div></div>
    </div>`;
  }).join('');
}

const readFileAsDataUrl = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = rej; r.readAsDataURL(file); });

async function handleAddProduct(e) {
  e.preventDefault(); if (getSession()?.role !== 'admin' || isSubmittingProduct) return; isSubmittingProduct = true;
  try {
    const file = document.getElementById('p-img-file')?.files?.[0];
    const item = {
      id: 'SP' + Date.now().toString().slice(-6),
      name: document.getElementById('p-name').value.trim(),
      game: document.getElementById('p-game').value || gamesList[0] || 'Khác',
      category: document.getElementById('p-category').value,
      price: Math.max(0, Number(document.getElementById('p-price').value || 0)),
      stock: Math.max(0, Math.floor(Number(document.getElementById('p-stock').value || 0))),
      image: file ? await readFileAsDataUrl(file) : (document.getElementById('p-img-url').value.trim() || PLACEHOLDER_IMG),
      desc: document.getElementById('p-desc').value.trim(),
      createdAt: Date.now()
    };
    if (cloudEnabled && currentAuthUser) await setDoc(publicDoc('products', item.id), item);
    else { productsList.unshift(item); writeLocal(KEYS.products, productsList); renderShop(); renderAdminProducts(); updateDbCounts(); }
    e.target.reset(); showToast('Đã đăng bán', item.name, 'success');
  } finally { isSubmittingProduct = false; }
}
async function deleteProduct(id) {
  if (getSession()?.role !== 'admin') return;
  if (cloudEnabled && currentAuthUser) await deleteDoc(publicDoc('products', id));
  else { productsList = productsList.filter((p) => p.id !== id); writeLocal(KEYS.products, productsList); renderShop(); renderAdminProducts(); updateDbCounts(); }
}
function renderAdminProducts() {
  const w = document.getElementById('admin-products-list'); if (!w) return;
  w.innerHTML = productsList.length ? productsList.map((p) => `<div class="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 flex items-center gap-3"><img src="${escapeHtml(p.image || PLACEHOLDER_IMG)}" class="w-16 h-14 rounded-xl object-cover shrink-0" /><div class="flex-1 min-w-0"><div class="font-bold text-sm truncate">${escapeHtml(p.name)}</div><div class="text-xs text-indigo-300">${escapeHtml(p.game || 'Khác')} • ${fmtPrice(p.price)} • Kho: ${Number(p.stock ?? 0)}</div></div><button type="button" onclick="window.app.deleteProduct('${escapeHtml(p.id)}')" class="px-3 py-1.5 rounded-xl bg-rose-600/20 hover:bg-rose-600 text-rose-300 hover:text-white text-xs font-bold">Xóa</button></div>`).join('') : `<div class="col-span-full text-center py-8 text-slate-400 bg-slate-900 border border-slate-800 rounded-2xl">Chưa có sản phẩm.</div>`;
}
async function seedDemoData() {
  if (getSession()?.role !== 'admin') return;
  const demo = [
    { id: 'SPDEMO1', name: 'Kiếm Rồng VIP', game: 'Roblox', category: 'Vũ khí', price: 120000, stock: 5, image: PLACEHOLDER_IMG, desc: 'Giao nhanh trong 5 phút.', createdAt: Date.now() - 2000 },
    { id: 'SPDEMO2', name: 'Acc Rank Cao Thủ', game: 'Liên Quân', category: 'Tài khoản', price: 250000, stock: 3, image: PLACEHOLDER_IMG, desc: 'Đổi mật khẩu ngay.', createdAt: Date.now() - 1000 }
  ];
  for (const p of demo) if (!productsList.some((x) => x.id === p.id)) productsList.unshift(p);
  writeLocal(KEYS.products, productsList);
  if (cloudEnabled && currentAuthUser) { const b = writeBatch(db); for (const g of gamesList) b.set(publicDoc('games', getGameDocId(g)), { name: g, createdAt: Date.now() }, { merge: true }); for (const p of demo) b.set(publicDoc('products', p.id), p, { merge: true }); await b.commit(); }
  renderAll(); showToast('Đã nạp dữ liệu mẫu', '', 'success');
}

function openBuyModal(id) {
  unlockAudio(); const s = getSession(); if (!s) { openAuthModal('login'); return; }
  if (s.role === 'admin') { showToast('Tài khoản admin', 'Dùng tài khoản khách để mua.', 'info'); return; }
  const p = productsList.find((x) => x.id === id), stock = Math.max(0, Number(p?.stock ?? 0)); if (!p || stock <= 0) return;
  selectedProductId = p.id; const bal = getUserBalance(s.username);
  document.getElementById('buy-item-preview').innerHTML = `<img src="${escapeHtml(p.image || PLACEHOLDER_IMG)}" class="w-16 h-12 rounded-lg object-cover shrink-0" /><div><div class="font-bold text-sm">${escapeHtml(p.name)}</div><div class="text-xs text-indigo-300">${escapeHtml(p.game || 'Khác')} • ${fmtPrice(p.price)}</div><div class="text-[11px] text-emerald-400 mt-0.5">Số dư: ${fmtPrice(bal)}</div></div>`;
  const q = document.getElementById('order-qty'); q.max = String(stock); q.value = '1';
  document.getElementById('order-stock-hint').textContent = `Tối đa: ${stock} • Số dư: ${fmtPrice(bal)}`;
  updateOrderTotal(); openModal('buy-modal');
}
function updateOrderTotal() { const p = productsList.find((x) => x.id === selectedProductId); const q = Math.max(1, Math.floor(Number(document.getElementById('order-qty')?.value || 1))); document.getElementById('order-total-price').textContent = fmtPrice((p?.price || 0) * q); }

async function handlePlaceOrder(e) {
  e.preventDefault(); if (isSubmittingOrder) return; const s = getSession(); if (!s || s.role !== 'customer' || !selectedProductId) return;
  const qty = Math.max(1, Math.floor(Number(document.getElementById('order-qty').value || 1)));
  const gameId = document.getElementById('order-game-id').value.trim(), note = document.getElementById('order-note').value.trim();
  isSubmittingOrder = true;
  try {
    const orderId = 'DH' + Date.now().toString().slice(-6); let remaining = 0, totalPrice = 0, prodName = '';
    if (cloudEnabled && currentAuthUser) {
      const pRef = publicDoc('products', selectedProductId), uRef = publicDoc('users', s.username.toLowerCase());
      await runTransaction(db, async (tx) => {
        const [pSnap, uSnap] = await Promise.all([tx.get(pRef), tx.get(uRef)]);
        if (!pSnap.exists()) throw new Error('Không có sản phẩm.');
        const pData = pSnap.data(), stock = Math.max(0, Number(pData.stock ?? 0)); if (qty > stock) throw new Error('Không đủ hàng.');
        totalPrice = Number(pData.price || 0) * qty; prodName = pData.name;
        const curBal = uSnap.exists() ? Math.max(0, Number(uSnap.data().balance || 0)) : getUserBalance(s.username);
        if (curBal < totalPrice) throw new Error(`Số dư không đủ (còn ${fmtPrice(curBal)}).`);
        remaining = curBal - totalPrice;
        tx.update(pRef, { stock: stock - qty });
        tx.set(uRef, { username: s.username, role: 'customer', balance: remaining }, { merge: true });
        tx.set(publicDoc('orders', orderId), { id: orderId, customer: s.username, productId: selectedProductId, productName: pData.name, game: pData.game || 'Khác', qty, price: totalPrice, gameId, note, deliveryInfo: '', status: 'Chờ xử lý', createdAt: Date.now(), createdAtLabel: new Date().toLocaleString('vi-VN') });
      });
    } else {
      const p = productsList.find((x) => x.id === selectedProductId), stock = Math.max(0, Number(p?.stock ?? 0)); if (!p || qty > stock) throw new Error('Không đủ hàng.');
      totalPrice = Number(p.price || 0) * qty; prodName = p.name;
      const curBal = getUserBalance(s.username); if (curBal < totalPrice) throw new Error(`Số dư không đủ (còn ${fmtPrice(curBal)}).`);
      remaining = curBal - totalPrice; p.stock = stock - qty; writeLocal(KEYS.products, productsList);
      const u = getUserRecord(s.username); if (u) { u.balance = remaining; writeLocal(KEYS.users, usersList); }
      ordersList.unshift({ id: orderId, customer: s.username, productId: selectedProductId, productName: p.name, game: p.game || 'Khác', qty, price: totalPrice, gameId, note, deliveryInfo: '', status: 'Chờ xử lý', createdAt: Date.now(), createdAtLabel: new Date().toLocaleString('vi-VN') });
      writeLocal(KEYS.orders, ordersList);
    }
    await recordLedger(s.username, -totalPrice, 'Đặt hàng', `#${orderId} ${prodName} x${qty}`);
    updateHeader(); updateBalanceUI(); closeModal('buy-modal'); e.target.reset(); playTing(); showToast('Đặt hàng thành công!', `Còn ${fmtPrice(remaining)}`, 'success'); switchView('orders');
  } catch (err) { showToast('Lỗi đặt hàng', err?.message || '', 'error'); } finally { isSubmittingOrder = false; }
}

async function completeOrder(id) {
  if (getSession()?.role !== 'admin') return;
  const deliveryInfo = (window.prompt('Nhập mã / thông tin giao cho khách (có thể để trống):', '') || '').trim();
  if (cloudEnabled && currentAuthUser) await updateDoc(publicDoc('orders', id), { status: 'Hoàn tất', deliveryInfo });
  else { const o = ordersList.find((x) => x.id === id); if (o) { o.status = 'Hoàn tất'; o.deliveryInfo = deliveryInfo; writeLocal(KEYS.orders, ordersList); } renderOrders(); renderAdminOrders(); updateBadges(); }
  playTing(); showToast('Đã hoàn tất đơn', `#${id}`, 'success');
}

async function cancelOrder(id) {
  if (getSession()?.role !== 'admin') return;
  const order = ordersList.find((o) => o.id === id); if (!order || order.status !== 'Chờ xử lý') return;
  const qty = Math.max(1, Number(order.qty || 1)), refund = Math.max(0, Number(order.price || 0));
  if (cloudEnabled && currentAuthUser) {
    const pRef = publicDoc('products', order.productId), uRef = publicDoc('users', String(order.customer || '').toLowerCase());
    await runTransaction(db, async (tx) => {
      const [pSnap, uSnap] = await Promise.all([tx.get(pRef), tx.get(uRef)]);
      tx.update(publicDoc('orders', id), { status: 'Đã hủy' });
      if (pSnap.exists()) tx.update(pRef, { stock: Math.max(0, Number(pSnap.data().stock ?? 0)) + qty });
      if (refund > 0 && order.customer) { const cur = uSnap.exists() ? Math.max(0, Number(uSnap.data().balance || 0)) : getUserBalance(order.customer); tx.set(uRef, { username: order.customer, role: 'customer', balance: cur + refund }, { merge: true }); }
    });
  } else {
    order.status = 'Đã hủy'; writeLocal(KEYS.orders, ordersList);
    const p = productsList.find((x) => x.id === order.productId); if (p) { p.stock = Math.max(0, Number(p.stock ?? 0)) + qty; writeLocal(KEYS.products, productsList); }
    const u = getUserRecord(order.customer); if (u && refund > 0) { u.balance = Math.max(0, Number(u.balance || 0)) + refund; writeLocal(KEYS.users, usersList); }
  }
  if (refund > 0 && order.customer) await recordLedger(order.customer, refund, 'Hoàn tiền', `Hủy đơn #${id}`);
  renderAll(); showToast('Đã hủy & hoàn tiền', fmtPrice(refund), 'info');
}

async function clearFinishedOrders() {
  const s = getSession(); if (!s) return;
  const targets = ordersList.filter((o) => o.status !== 'Chờ xử lý' && (s.role === 'admin' || o.customer === s.username));
  if (!targets.length) return;
  if (cloudEnabled && currentAuthUser) { const b = writeBatch(db); for (const o of targets) b.delete(publicDoc('orders', o.id)); await b.commit(); }
  else { const ids = new Set(targets.map((x) => x.id)); ordersList = ordersList.filter((x) => !ids.has(x.id)); writeLocal(KEYS.orders, ordersList); renderOrders(); renderAdminOrders(); renderAccountHistory(); }
}

async function handleSubmitTopup(e) {
  e.preventDefault(); if (isSubmittingTopup) return; const s = getSession(); if (!s) { openAuthModal('login'); return; }
  if (s.role === 'admin') { showToast('Tài khoản admin', 'Dùng tài khoản khách để nạp thẻ.', 'info'); return; }
  isSubmittingTopup = true;
  try {
    const rec = { id: 'NT' + Date.now().toString().slice(-6), username: s.username, provider: document.getElementById('topup-provider').value, amount: Number(document.getElementById('topup-amount').value || 0), serial: document.getElementById('topup-serial').value.trim(), pin: document.getElementById('topup-pin').value.trim(), status: 'Chờ duyệt', createdAt: Date.now(), createdAtLabel: new Date().toLocaleString('vi-VN') };
    if (cloudEnabled && currentAuthUser) await setDoc(publicDoc('topups', rec.id), rec);
    else { topupsList.unshift(rec); writeLocal(KEYS.topups, topupsList); renderTopups(); renderAdminTopups(); renderAccountHistory(); updateBadges(); }
    e.target.reset(); showToast('Đã gửi thẻ', 'Chờ admin duyệt.', 'success');
  } finally { isSubmittingTopup = false; }
}
async function approveTopup(id) {
  if (getSession()?.role !== 'admin') return; const t = topupsList.find((x) => x.id === id); if (!t || t.status !== 'Chờ duyệt') return;
  const amt = Math.max(0, Number(t.amount || 0));
  if (cloudEnabled && currentAuthUser) {
    const uRef = publicDoc('users', String(t.username || '').toLowerCase());
    await runTransaction(db, async (tx) => { const uSnap = await tx.get(uRef); const cur = uSnap.exists() ? Math.max(0, Number(uSnap.data().balance || 0)) : getUserBalance(t.username); tx.set(uRef, { username: t.username, role: 'customer', balance: cur + amt }, { merge: true }); tx.update(publicDoc('topups', id), { status: 'Done' }); });
  } else { t.status = 'Done'; writeLocal(KEYS.topups, topupsList); const u = getUserRecord(t.username); if (u) { u.balance = Math.max(0, Number(u.balance || 0)) + amt; writeLocal(KEYS.users, usersList); } }
  await recordLedger(t.username, amt, 'Nạp thẻ', `${t.provider} #${id}`);
  playTing(); renderAll();
}
async function rejectTopup(id) {
  if (getSession()?.role !== 'admin') return;
  if (cloudEnabled && currentAuthUser) await updateDoc(publicDoc('topups', id), { status: 'Từ chối' });
  else { const t = topupsList.find((x) => x.id === id); if (t) { t.status = 'Từ chối'; writeLocal(KEYS.topups, topupsList); } renderTopups(); renderAdminTopups(); updateBadges(); }
}
async function clearFinishedTopups() {
  const s = getSession(); if (!s) return;
  const targets = topupsList.filter((t) => t.status !== 'Chờ duyệt' && (s.role === 'admin' || t.username === s.username));
  if (!targets.length) return;
  if (cloudEnabled && currentAuthUser) { const b = writeBatch(db); for (const t of targets) b.delete(publicDoc('topups', t.id)); await b.commit(); }
  else { const ids = new Set(targets.map((x) => x.id)); topupsList = topupsList.filter((x) => !ids.has(x.id)); writeLocal(KEYS.topups, topupsList); renderTopups(); renderAdminTopups(); renderAccountHistory(); }
}

function renderOrders() {
  const w = document.getElementById('customer-orders-list'), s = getSession(); if (!w || !s) return;
  const list = ordersList.filter((o) => o.customer === s.username);
  w.innerHTML = list.length ? list.map((o) => `<div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3"><div><div class="font-bold text-sm">#${escapeHtml(o.id)} • ${escapeHtml(o.productName)} (x${o.qty})</div><div class="text-xs text-slate-400">ID Game: ${escapeHtml(o.gameId)} • ${escapeHtml(o.createdAtLabel || '')}</div>${o.deliveryInfo ? `<div class="text-xs text-emerald-300 mt-1 font-semibold">Giao: ${escapeHtml(o.deliveryInfo)}</div>` : ''}</div><div class="text-right"><div class="font-extrabold text-emerald-400">${fmtPrice(o.price)}</div><span class="inline-block mt-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-800 text-slate-200">${escapeHtml(o.status)}</span></div></div>`).join('') : `<div class="text-center py-10 text-slate-400 bg-slate-900 border border-slate-800 rounded-2xl">Chưa có đơn hàng.</div>`;
}
function renderTopups() {
  const w = document.getElementById('customer-topups-list'), s = getSession(); if (!w) return;
  const list = s ? topupsList.filter((t) => t.username === s.username) : [];
  w.innerHTML = list.length ? list.map((t) => `<div class="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2"><div><div class="font-bold text-sm">${escapeHtml(t.provider)} • ${fmtPrice(t.amount)}</div><div class="text-xs text-slate-400">Seri: ${escapeHtml(t.serial)}</div></div><span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-800 text-slate-200">${escapeHtml(t.status)}</span></div>`).join('') : `<div class="text-center py-8 text-slate-400 bg-slate-900 border border-slate-800 rounded-2xl">Chưa có nạp thẻ.</div>`;
}
function renderAccountProfile() {
  const s = getSession(); if (!s) return; const u = getUserRecord(s.username) || {};
  const setV = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v || ''; };
  setV('acc-username', s.username); setV('acc-email', u.email); setV('acc-phone', u.phone);
}
async function handleUpdateProfile(e) {
  e.preventDefault(); const s = getSession(); if (!s) { openAuthModal('login'); return; }
  const email = document.getElementById('acc-email').value.trim(), phone = document.getElementById('acc-phone').value.trim();
  if (s.role === 'admin') {
    shopSettings = { ...shopSettings, adminEmail: email, adminPhone: phone };
    writeLocal(KEYS.settings, shopSettings);
    if (cloudEnabled && currentAuthUser) await setDoc(publicDoc('settings', 'shop'), { adminEmail: email, adminPhone: phone }, { merge: true });
    showToast('Đã lưu thông tin admin', '', 'success');
    return;
  }
  const u = getUserRecord(s.username); if (u) { u.email = email; u.phone = phone; writeLocal(KEYS.users, usersList); }
  if (cloudEnabled && currentAuthUser) await setDoc(publicDoc('users', s.username.toLowerCase()), { email, phone }, { merge: true });
  showToast('Đã lưu thông tin', '', 'success');
}
async function handleChangePassword(e) {
  e.preventDefault();
  const s = getSession();
  if (!s) { openAuthModal('login'); return; }

  const oldPass = document.getElementById('acc-old-pass').value;
  const newPass = document.getElementById('acc-new-pass').value;
  const confirmPass = document.getElementById('acc-confirm-pass').value;

  if (!newPass || newPass.length < 4) {
    showToast('Mật khẩu mới quá ngắn', 'Tối thiểu 4 ký tự.', 'error');
    return;
  }
  if (newPass !== confirmPass) {
    showToast('Mật khẩu mới không khớp', '', 'error');
    return;
  }

  if (s.role === 'admin') {
    if (oldPass !== getAdminPassword()) {
      showToast('Sai mật khẩu admin hiện tại', '', 'error');
      return;
    }
    const prevSettings = { ...shopSettings };
    shopSettings = { ...shopSettings, adminPassword: newPass };
    writeLocal(KEYS.settings, shopSettings);

    if (cloudEnabled && currentAuthUser) {
      try {
        await setDoc(publicDoc('settings', 'shop'), { adminPassword: newPass }, { merge: true });
      } catch (err) {
        shopSettings = prevSettings;
        writeLocal(KEYS.settings, shopSettings);
        showToast('Không lưu được lên Firestore', err?.message || 'Kiểm tra Security Rules cho settings/shop', 'error');
        return;
      }
    }
    e.target.reset();
    showToast('Đã đổi mật khẩu admin', '', 'success');
    return;
  }

  const u = getUserRecord(s.username);
  if (!u || u.password !== oldPass) {
    showToast('Sai mật khẩu hiện tại', '', 'error');
    return;
  }
  const prevPass = u.password;
  u.password = newPass;
  writeLocal(KEYS.users, usersList);

  if (cloudEnabled && currentAuthUser) {
    try {
      await setDoc(publicDoc('users', s.username.toLowerCase()), { password: newPass }, { merge: true });
    } catch (err) {
      u.password = prevPass;
      writeLocal(KEYS.users, usersList);
      showToast('Không lưu được lên Firestore', err?.message || 'Lỗi ghi users', 'error');
      return;
    }
  }
  e.target.reset();
  showToast('Đã đổi mật khẩu', '', 'success');
}

function renderAccountHistory() {
  const s = getSession(), oW = document.getElementById('acc-orders-history'), tW = document.getElementById('acc-topups-history'), lW = document.getElementById('acc-ledger-history');
  if (!s || !oW || !tW || !lW) return;
  const myO = ordersList.filter((o) => o.customer === s.username), myT = topupsList.filter((t) => t.username === s.username), myL = ledgerList.filter((x) => x.username === s.username).slice(0, 15);
  oW.innerHTML = myO.length ? myO.map((o) => `<div class="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs flex justify-between"><span>#${escapeHtml(o.id)} ${escapeHtml(o.productName)}</span><span class="text-emerald-400 font-bold">${fmtPrice(o.price)}</span></div>`).join('') : '<div class="text-xs text-slate-500">Chưa có đơn.</div>';
  tW.innerHTML = myT.length ? myT.map((t) => `<div class="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs flex justify-between"><span>${escapeHtml(t.provider)} ${fmtPrice(t.amount)}</span><span class="text-amber-300 font-bold">${escapeHtml(t.status)}</span></div>`).join('') : '<div class="text-xs text-slate-500">Chưa có thẻ.</div>';
  lW.innerHTML = myL.length ? myL.map((x) => `<div class="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs flex justify-between gap-2"><span class="truncate">${escapeHtml(x.type)}: ${escapeHtml(x.note || '')}</span><span class="${x.delta >= 0 ? 'text-emerald-400' : 'text-rose-400'} font-bold whitespace-nowrap">${x.delta >= 0 ? '+' : ''}${fmtPrice(x.delta)}</span></div>`).join('') : '<div class="text-xs text-slate-500">Chưa có biến động.</div>';
}

function renderAdminOrders() {
  const w = document.getElementById('admin-orders-list'); if (!w) return;
  document.getElementById('stat-total').textContent = String(ordersList.length);
  document.getElementById('stat-pending').textContent = String(ordersList.filter((o) => o.status === 'Chờ xử lý').length);
  document.getElementById('stat-revenue').textContent = fmtPrice(ordersList.filter((o) => o.status === 'Hoàn tất').reduce((s, o) => s + Number(o.price || 0), 0));
  const list = adminOrderFilter === 'all' ? ordersList : ordersList.filter((o) => o.status === adminOrderFilter);
  w.innerHTML = list.length ? list.map((o) => `<div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3"><div><div class="font-bold text-sm">#${escapeHtml(o.id)} • ${escapeHtml(o.customer)} • ${escapeHtml(o.productName)} (x${o.qty})</div><div class="text-xs text-slate-400">ID Game: ${escapeHtml(o.gameId)} • ${fmtPrice(o.price)}</div>${o.deliveryInfo ? `<div class="text-xs text-emerald-300 mt-0.5">Giao: ${escapeHtml(o.deliveryInfo)}</div>` : ''}</div><div class="flex items-center gap-2">${o.status === 'Chờ xử lý' ? `<button type="button" onclick="window.app.completeOrder('${escapeHtml(o.id)}')" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-xs font-bold">Hoàn tất</button><button type="button" onclick="window.app.cancelOrder('${escapeHtml(o.id)}')" class="px-3 py-1.5 rounded-xl bg-rose-600 text-xs font-bold">Hủy &amp; hoàn</button>` : `<span class="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-800 text-slate-300">${escapeHtml(o.status)}</span>`}</div></div>`).join('') : `<div class="text-center py-10 text-slate-400 bg-slate-900 border border-slate-800 rounded-2xl">Không có đơn phù hợp.</div>`;
}
function renderAdminTopups() {
  const w = document.getElementById('admin-topups-list'); if (!w) return;
  w.innerHTML = topupsList.length ? topupsList.map((t) => `<div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3"><div><div class="font-bold text-sm">#${escapeHtml(t.id)} • ${escapeHtml(t.username)} • ${escapeHtml(t.provider)} ${fmtPrice(t.amount)}</div><div class="text-xs text-slate-400">Seri: ${escapeHtml(t.serial)} • PIN: ${escapeHtml(t.pin)}</div></div><div class="flex items-center gap-2">${t.status === 'Chờ duyệt' ? `<button type="button" onclick="window.app.approveTopup('${escapeHtml(t.id)}')" class="px-3 py-1.5 rounded-xl bg-emerald-600 text-xs font-bold">Duyệt (Done)</button><button type="button" onclick="window.app.rejectTopup('${escapeHtml(t.id)}')" class="px-3 py-1.5 rounded-xl bg-rose-600 text-xs font-bold">Từ chối</button>` : `<span class="px-2.5 py-1 rounded-full text-xs font-bold bg-slate-800 text-slate-300">${escapeHtml(t.status)}</span>`}</div></div>`).join('') : `<div class="text-center py-10 text-slate-400 bg-slate-900 border border-slate-800 rounded-2xl">Chưa có yêu cầu nạp thẻ.</div>`;
}
function renderAdminUsers() {
  const w = document.getElementById('admin-users-list'); if (!w) return;
  const q = (document.getElementById('admin-user-search')?.value || '').trim().toLowerCase();
  const list = usersList.filter((u) => !q || String(u.username || '').toLowerCase().includes(q) || String(u.email || '').toLowerCase().includes(q) || String(u.phone || '').toLowerCase().includes(q));
  w.innerHTML = list.length ? list.map((u) => `<div class="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex items-center justify-between gap-3"><div class="min-w-0"><div class="font-bold text-sm truncate">${escapeHtml(u.username)}</div><div class="text-xs text-slate-400 truncate">${escapeHtml(u.email || 'Chưa có email')} • ${escapeHtml(u.phone || 'Chưa có SĐT')}</div><div class="text-sm font-extrabold text-emerald-400 mt-1">${fmtPrice(u.balance)}</div></div><button type="button" onclick="window.app.openBalanceModal('${escapeHtml(u.username)}')" class="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold">Sửa số dư</button></div>`).join('') : `<div class="col-span-full text-center py-8 text-slate-400 bg-slate-900 border border-slate-800 rounded-2xl">Chưa có tài khoản.</div>`;
}
function openBalanceModal(u) {
  if (getSession()?.role !== 'admin') return; const rec = getUserRecord(u);
  document.getElementById('bal-target-user').value = u; document.getElementById('bal-target-label').textContent = `${u} (${fmtPrice(rec?.balance || 0)})`;
  document.getElementById('bal-delta-input').value = ''; document.getElementById('bal-reason-input').value = ''; openModal('balance-modal');
}
async function handleAdjustBalance(e) {
  e.preventDefault(); if (getSession()?.role !== 'admin') return;
  const u = document.getElementById('bal-target-user').value.trim(), delta = Number(document.getElementById('bal-delta-input').value || 0), reason = document.getElementById('bal-reason-input').value.trim() || 'Admin điều chỉnh';
  if (!u || !delta) return; let nextBal = 0;
  if (cloudEnabled && currentAuthUser) {
    const uRef = publicDoc('users', u.toLowerCase());
    await runTransaction(db, async (tx) => { const snap = await tx.get(uRef); const cur = snap.exists() ? Math.max(0, Number(snap.data().balance || 0)) : getUserBalance(u); nextBal = Math.max(0, cur + delta); tx.set(uRef, { username: u, role: 'customer', balance: nextBal }, { merge: true }); });
  } else { const rec = getUserRecord(u); if (rec) { nextBal = Math.max(0, Number(rec.balance || 0) + delta); rec.balance = nextBal; writeLocal(KEYS.users, usersList); } }
  await recordLedger(u, delta, 'Admin', reason);
  closeModal('balance-modal'); renderAll(); showToast('Đã cập nhật số dư', `${u}: ${fmtPrice(nextBal)}`, 'success');
}

function saveFirebaseConfigOverride() {
  try {
    const p = JSON.parse(document.getElementById('firebase-config-input').value.trim());
    if (!p.apiKey || !p.projectId) throw new Error('Thiếu apiKey hoặc projectId.');
    localStorage.setItem(DB_CONFIG_STORAGE_KEY, JSON.stringify(p));
    initDatabase();
    showToast('Đã lưu cấu hình Firebase', p.projectId, 'success');
  } catch (err) {
    showToast('Config JSON không hợp lệ', err?.message || '', 'error');
  }
}
function clearFirebaseConfigOverride() { localStorage.removeItem(DB_CONFIG_STORAGE_KEY); initDatabase(); }
const buildBackupPayload = () => JSON.stringify({ app: shopSettings.name || SHOP_NAME, exportedAt: new Date().toISOString(), settings: shopSettings, games: gamesList, products: productsList, orders: ordersList, topups: topupsList, users: usersList, ledger: ledgerList }, null, 2);
function exportBackupJson() { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buildBackupPayload()], { type: 'application/json' })); a.download = `nexgate-backup-${Date.now()}.json`; a.click(); }
async function copyBackupJson() { await navigator.clipboard?.writeText(buildBackupPayload()); showToast('Đã sao chép JSON', '', 'success'); }
function openPasteJsonModal() { document.getElementById('paste-json-textarea').value = buildBackupPayload(); openModal('paste-json-modal'); }
function copyPasteJsonTextarea() { navigator.clipboard?.writeText(document.getElementById('paste-json-textarea').value); }
async function applyPastedJson() {
  try {
    const data = JSON.parse(document.getElementById('paste-json-textarea').value);
    if (data.settings?.name) { shopSettings = data.settings; writeLocal(KEYS.settings, shopSettings); }
    if (Array.isArray(data.games)) { gamesList = normalizeGamesList(data.games); writeLocal(KEYS.games, gamesList); }
    if (Array.isArray(data.products)) { productsList = data.products; writeLocal(KEYS.products, productsList); }
    if (Array.isArray(data.orders)) { ordersList = data.orders; writeLocal(KEYS.orders, ordersList); }
    if (Array.isArray(data.topups)) { topupsList = data.topups; writeLocal(KEYS.topups, topupsList); }
    if (Array.isArray(data.users)) { usersList = data.users; writeLocal(KEYS.users, usersList); }
    if (Array.isArray(data.ledger)) { ledgerList = data.ledger; writeLocal(KEYS.ledger, ledgerList); }
    if (cloudEnabled && currentAuthUser) {
      const b = writeBatch(db);
      b.set(publicDoc('settings', 'shop'), shopSettings, { merge: true });
      for (const g of gamesList) b.set(publicDoc('games', getGameDocId(g)), { name: g }, { merge: true });
      for (const p of productsList) if (p.id) b.set(publicDoc('products', p.id), p, { merge: true });
      for (const o of ordersList) if (o.id) b.set(publicDoc('orders', o.id), o, { merge: true });
      for (const t of topupsList) if (t.id) b.set(publicDoc('topups', t.id), t, { merge: true });
      for (const u of usersList) if (u.username) b.set(publicDoc('users', String(u.username).toLowerCase()), u, { merge: true });
      for (const l of ledgerList.slice(0, 100)) if (l.id) b.set(publicDoc('ledger', l.id), l, { merge: true });
      await b.commit();
    }
    closeModal('paste-json-modal'); renderAll(); showToast('Khôi phục thành công', '', 'success');
  } catch (err) {
    showToast('JSON khôi phục lỗi', err?.message || '', 'error');
  }
}
async function importBackupJson(e) { const f = e.target.files?.[0]; if (!f) return; document.getElementById('paste-json-textarea').value = await f.text(); await applyPastedJson(); e.target.value = ''; }

function renderAll() {
  applyShopBranding(); updateHeader(); updateBalanceUI(); renderGameTabs(); renderGameSelects(); renderAdminGames();
  renderShop(); renderAdminProducts(); renderTopups(); renderOrders(); renderAccountProfile();
  renderAccountHistory(); renderAdminOrders(); renderAdminTopups(); renderAdminUsers();
  updateBadges(); updateDbCounts(); updateSoundIcon(); window.lucide?.createIcons();
}

window.app = {
  switchView, switchAdminTab, setAdminOrderFilter, openAuthModal, setAuthMode, handleAuth, logout, toggleSound,
  saveShopName, selectGame, handleAddGame, deleteGame, handleAddProduct, deleteProduct, seedDemoData,
  openBuyModal, updateOrderTotal, handlePlaceOrder, completeOrder, cancelOrder, clearFinishedOrders,
  handleSubmitTopup, approveTopup, rejectTopup, clearFinishedTopups, handleUpdateProfile,
  handleChangePassword, renderAdminUsers, openBalanceModal, handleAdjustBalance, closeModal,
  saveFirebaseConfigOverride, clearFirebaseConfigOverride, exportBackupJson, copyBackupJson,
  openPasteJsonModal, copyPasteJsonTextarea, applyPastedJson, importBackupJson, renderShop
};

initDatabase();
