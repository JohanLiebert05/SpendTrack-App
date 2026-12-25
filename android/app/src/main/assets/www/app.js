/* ==========================================================================
   SpendTrack v1.2.0 — Personal Finance & Analytics Engine
   Pure on-device client logic (Web + Native Android Kotlin WebView Bridge).
   All user strings are rendered via textContent (never untrusted innerHTML).
   ========================================================================== */
'use strict';

/* ----------------------------------------------------- native Android bridge */
const NativeBridge = {
  isNative() {
    try {
      return !!(typeof window !== 'undefined' && window.SpendTrackNative && window.SpendTrackNative.isNativeApp());
    } catch (_e) { return false; }
  },
  haptic(kind = 'light') {
    try {
      if (this.isNative()) window.SpendTrackNative.haptic(kind);
      else if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(10);
    } catch (_e) { /* ignore */ }
  },
  syncSystemBars(bgHex, isDark) {
    try {
      const meta = document.getElementById('metaThemeColor');
      if (meta) meta.setAttribute('content', bgHex);
      if (this.isNative()) window.SpendTrackNative.setSystemBars(bgHex, !!isDark);
    } catch (_e) { /* ignore */ }
  },
  exportFile(filename, mimeType, content, mode = 'save') {
    if (this.isNative()) {
      try {
        window.SpendTrackNative.saveOrShareFile(filename, mimeType, content, mode);
        return true;
      } catch (_e) { /* fall through */ }
    }
    if (mode === 'share' && typeof navigator !== 'undefined' && navigator.share) {
      try {
        const file = new File([content], filename, { type: mimeType });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          navigator.share({ title: filename, files: [file] }).catch(() => {});
          return true;
        }
      } catch (_e) { /* fall through */ }
    }
    const blob = new Blob([content], { type: mimeType });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1200);
    return true;
  },
  printHtml(title, html) {
    if (this.isNative()) {
      try {
        window.SpendTrackNative.printReport(title, html);
        return;
      } catch (_e) { /* fall through */ }
    }
    if (typeof window !== 'undefined' && window.open) {
      const w = window.open('', '_blank');
      if (w && w.document) {
        w.document.open();
        w.document.write(html);
        w.document.close();
        setTimeout(() => { try { w.focus(); w.print(); } catch (_e) {} }, 250);
        return;
      }
    }
    this.exportFile('spendtrack-statement.html', 'text/html;charset=utf-8', html, 'save');
  },
  requestDeviceAuth() {
    if (this.isNative()) {
      try {
        if (window.SpendTrackNative.isDeviceAuthAvailable()) {
          window.SpendTrackNative.authenticateDevice();
          return true;
        }
      } catch (_e) { /* ignore */ }
    }
    return false;
  }
};

/* ------------------------------------------------------------ personalization */
const DEFAULT_OWNER_NAME = 'Prajwal A Kambar';

/* Keyword rules for smart auto-categorization while typing a note */
const CATEGORY_RULES = [
  { category: 'Bills & Utilities', re: /\b(rent|pg|hostel|electric|electricity|power|water|internet|wifi|broadband|mobile|recharge|jio|airtel|vi|phone bill|bill|utility|utilities|insurance|emi|loan|mortgage|heating|gas bill|cylinder|tax|maintenance)\b/i },
  { category: 'Food',              re: /\b(food|lunch|dinner|breakfast|brunch|coffee|tea|cafe|starbucks|grocer|grocery|groceries|zepto|blinkit|instamart|bigbasket|dmart|milk|vegetable|vegetables|fruit|fruits|mess|canteen|restaurant|pizza|burger|snack|snacks|bakery|swiggy|zomato|ubereats|doordash|drink|meal|boba|biryani|chai|dosa|thali)\b/i },
  { category: 'Transport',         re: /\b(uber|lyft|ola|rapido|namma yatri|taxi|cab|metro|subway|train|irctc|bus|fuel|petrol|gas|diesel|ev charge|parking|toll|fastag|flight|airfare|indigo|auto|rickshaw|commute|transit|bike)\b/i },
  { category: 'Shopping',          re: /\b(shop|shopping|amazon|flipkart|myntra|ajio|nykaa|meesho|shoe|shoes|clothes|shirt|jeans|jacket|headphones|earbuds|phone|laptop|keyboard|mouse|gadget|mall|gift|store|watch|bag|furniture|decor)\b/i },
  { category: 'Entertainment',     re: /\b(movie|cinema|pvr|inox|bookmyshow|netflix|spotify|prime|hotstar|disney|youtube|apple music|concert|game|games|steam|ps5|gaming|music|ticket|tickets|party|club|show|streaming|bowling|trip|vacation|hotel|airbnb|resort)\b/i },
  { category: 'Health',            re: /\b(health|pharmacy|apollo|1mg|pharmeasy|medicine|meds|doctor|clinic|hospital|dentist|eye|gym|cult|fitness|workout|yoga|vitamin|supplement|whey|protein|lab|blood test|checkup|therapy)\b/i },
  { category: 'Education',         re: /\b(tuition|school|college|university|semester|course|class|udemy|coursera|edx|book|books|kindle|notebook|stationery|pen|exam|fee|fees|study|workshop|certificate|seminar|coaching)\b/i },
];

const INCOME_CATEGORIES = [
  'Salary & Stipend',
  'Freelance & Business',
  'Investments & Dividends',
  'Refund & Cashback',
  'Gift & Bonus',
  'Other Income',
];

const NEED_RE = /\b(rent|pg|hostel|electric|electricity|water|wifi|internet|broadband|grocer|grocery|groceries|milk|vegetable|fruit|mess|medicine|meds|pharmacy|doctor|hospital|clinic|tuition|school|college|exam|fee|metro|bus|train|fuel|petrol|commute|insurance|emi|tax|bill)\b/i;
const SAVINGS_RE = /\b(sip|mutual fund|stock|stocks|etf|gold|fd|deposit|invest|investment|ppf|nps|savings|emergency fund)\b/i;

function suggestCategory(note, txType = 'expense') {
  const s = (note || '').trim();
  if (s.length < 2) return null;
  if (txType === 'income') {
    if (/\b(salary|stipend|paycheck|payroll|wage)\b/i.test(s)) return 'Salary & Stipend';
    if (/\b(freelance|client|consulting|project|gig)\b/i.test(s)) return 'Freelance & Business';
    if (/\b(dividend|interest|stock|crypto|mutual|profit|yield)\b/i.test(s)) return 'Investments & Dividends';
    if (/\b(refund|cashback|reimburse|return)\b/i.test(s)) return 'Refund & Cashback';
    if (/\b(gift|bonus|prize|festival)\b/i.test(s)) return 'Gift & Bonus';
    return null;
  }
  for (const rule of CATEGORY_RULES) {
    if (rule.re.test(s)) return rule.category;
  }
  return null;
}

function inferIntent(category, note, explicitIntent) {
  if (explicitIntent && explicitIntent !== 'auto' && ['Need', 'Want', 'Savings'].includes(explicitIntent)) {
    return explicitIntent;
  }
  const s = `${category || ''} ${note || ''}`;
  if (SAVINGS_RE.test(s)) return 'Savings';
  if (NEED_RE.test(s)) return 'Need';
  if (['Bills & Utilities', 'Health', 'Education', 'Transport'].includes(category)) return 'Need';
  if (['Entertainment', 'Shopping'].includes(category)) return 'Want';
  if (category === 'Food') {
    if (/\b(grocer|grocery|groceries|milk|vegetable|vegetables|fruit|fruits|mess|canteen|dmart|bigbasket|blinkit|zepto)\b/i.test(note || '')) {
      return 'Need';
    }
    return 'Want';
  }
  return 'Want';
}

/* Safe deterministic math expression evaluator (no eval/Function) */
function evalMathExpr(raw) {
  const cleaned = String(raw || '').replace(/\s+/g, '');
  if (!cleaned || !/^[0-9.+\-*/()]+$/.test(cleaned)) return null;
  const tokens = cleaned.match(/\d*\.?\d+|[+\-*/()]/g);
  if (!tokens || tokens.join('') !== cleaned) return null;
  let pos = 0;
  function parseExpr() {
    let val = parseTerm();
    while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
      const op = tokens[pos++];
      const right = parseTerm();
      val = op === '+' ? val + right : val - right;
    }
    return val;
  }
  function parseTerm() {
    let val = parseFactor();
    while (pos < tokens.length && (tokens[pos] === '*' || tokens[pos] === '/')) {
      const op = tokens[pos++];
      const right = parseFactor();
      if (op === '/' && right === 0) return NaN;
      val = op === '*' ? val * right : val / right;
    }
    return val;
  }
  function parseFactor() {
    if (tokens[pos] === '+') { pos++; return parseFactor(); }
    if (tokens[pos] === '-') { pos++; return -parseFactor(); }
    if (tokens[pos] === '(') {
      pos++;
      const val = parseExpr();
      if (tokens[pos] !== ')') return NaN;
      pos++;
      return val;
    }
    const num = parseFloat(tokens[pos++]);
    return Number.isFinite(num) ? num : NaN;
  }
  const res = parseExpr();
  if (pos !== tokens.length || !Number.isFinite(res) || res <= 0) return null;
  return Math.round(res * 100) / 100;
}

function greetingForNow() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

/* ---------------------------------------------------------------- categories */
const CATEGORIES = [
  { name: 'Food',              swatch: 'var(--series-1)', hex: '#2563eb' },
  { name: 'Transport',         swatch: 'var(--series-2)', hex: '#d97706' },
  { name: 'Shopping',          swatch: 'var(--series-3)', hex: '#0d9488' },
  { name: 'Bills & Utilities', swatch: 'var(--series-4)', hex: '#7c3aed' },
  { name: 'Entertainment',     swatch: 'var(--series-5)', hex: '#db2777' },
  { name: 'Health',            swatch: 'var(--series-6)', hex: '#16a34a' },
  { name: 'Education',         swatch: 'var(--series-7)', hex: '#4f46e5' },
  { name: 'Other',             swatch: 'var(--series-8)', hex: '#dc2626' },
];
const categoryIndex = Object.fromEntries(CATEGORIES.map((c, i) => [c.name, i]));

/* ------------------------------------------------------- 14 curated themes */
const THEME_CATALOG = [
  /* Core & Editorial */
  { id: 'mercury',   name: 'Mercury',       tier: 'Core',      desc: 'Crisp slate & cobalt blue',      bgL: '#f4f5f7', bgD: '#0b0d11', c1: '#1d4ed8', c2: '#111827', c3: '#047857' },
  { id: 'editorial', name: 'Editorial',     tier: 'Editorial', desc: 'Warm ivory serif & terracotta',  bgL: '#f6f2ea', bgD: '#12100e', c1: '#9a3412', c2: '#1c1917', c3: '#166534' },
  { id: 'swiss',     name: 'Swiss Ledger',  tier: 'Minimal',   desc: 'Stark grid & signal crimson',    bgL: '#f5f5f4', bgD: '#0c0c0c', c1: '#c81e1e', c2: '#0a0a0a', c3: '#404040' },
  { id: 'graphite',  name: 'Graphite',      tier: 'Pro',       desc: 'Monochrome carbon & indigo',     bgL: '#f4f4f5', bgD: '#09090b', c1: '#4338ca', c2: '#18181b', c3: '#818cf8' },
  { id: 'nordic',    name: 'Nordic Mist',   tier: 'Calm',      desc: 'Cool stone & steel fjord blue',  bgL: '#edf1f4', bgD: '#131820', c1: '#2c5e72', c2: '#79b4c9', c3: '#465364' },
  /* Heritage & Craft */
  { id: 'banker',    name: 'Private Bank',  tier: 'Heritage',  desc: 'Forest green & antique brass',   bgL: '#f3f2ed', bgD: '#08120e', c1: '#065f46', c2: '#b48a3e', c3: '#10241b' },
  { id: 'titanium',  name: 'Titanium',      tier: 'Hardware',  desc: 'Brushed silver & clean blue',    bgL: '#e9ecf0', bgD: '#0f1216', c1: '#0369a1', c2: '#5b6575', c3: '#38bdf8' },
  { id: 'espresso',  name: 'Espresso',      tier: 'Craft',     desc: 'Saddle amber & oat linen',       bgL: '#f3ece3', bgD: '#130e0b', c1: '#8f471a', c2: '#d99b66', c3: '#231812' },
  { id: 'ocean',     name: 'Oceanic Slate', tier: 'Calm',      desc: 'Coastal mist & deep teal',       bgL: '#edf3f5', bgD: '#071318', c1: '#0f766e', c2: '#2dd4bf', c3: '#0e222a' },
  { id: 'matcha',    name: 'Kyoto Matcha',  tier: 'Botanical', desc: 'Washi paper & muted pine',       bgL: '#f1f0e8', bgD: '#101511', c1: '#345e3b', c2: '#86b88d', c3: '#1e2920' },
  /* Signature & Dark Editions */
  { id: 'pixel',     name: 'Pixel 32-Bit',  tier: 'Signature', desc: 'Tactile cartridge & pixel art',  bgL: '#ede7d9', bgD: '#11131a', c1: '#c2410c', c2: '#f0b429', c3: '#156e3f' },
  { id: 'cyberpunk', name: 'Cyberpunk',     tier: 'Signature', desc: 'Obsidian grid & electric cyan',  bgL: '#070a0f', bgD: '#070a0f', c1: '#00d4e8', c2: '#facc15', c3: '#39e58c', locked: 'Cyber' },
  { id: 'obsidian',  name: 'Obsidian Gold', tier: 'Dark',      desc: 'Matte charcoal & champagne',     bgL: '#0b0b0d', bgD: '#0b0b0d', c1: '#d4af5a', c2: '#2a2722', c3: '#f5f2eb', locked: 'Dark' },
  { id: 'amoled',    name: 'AMOLED Pure',   tier: 'AMOLED',    desc: 'True black high-contrast UI',    bgL: '#000000', bgD: '#000000', c1: '#38bdf8', c2: '#16161b', c3: '#f4f4f6', locked: 'AMOLED' },
];

const LEGACY_THEME_MAP = {
  classic: 'mercury', executive: 'mercury', liquid: 'nordic',
  expressive: 'editorial', sakura: 'editorial',
  monaco: 'banker',
  solar: 'obsidian', velvet: 'obsidian', amethyst: 'ocean',
  intergalactic: 'amoled', blackhole: 'amoled', aurora: 'cyberpunk', synthwave: 'cyberpunk',
};

const VALID_FLAVORS = THEME_CATALOG.map(t => t.id);
const LOCKED_DARK_THEMES = Object.fromEntries(THEME_CATALOG.filter(t => t.locked).map(t => [t.id, t.locked]));
const THEME_BY_ID = Object.fromEntries(THEME_CATALOG.map(t => [t.id, t]));

function normalizeFlavor(id) {
  if (VALID_FLAVORS.includes(id)) return id;
  if (id && LEGACY_THEME_MAP[id]) return LEGACY_THEME_MAP[id];
  return 'mercury';
}

/* Crisp 1.5px Lucide-style SVG helper (replaces emojis across the app) */
function makeSvgIcon(pathD, size = 14) {
  if (typeof document.createElementNS !== 'function') return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const paths = Array.isArray(pathD) ? pathD : [pathD];
  for (const d of paths) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

const ICONS = {
  coffee: ['M17 8h1a4 4 0 1 1 0 8h-1', 'M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z', 'M6 2v3M10 2v3M14 2v3'],
  meal: ['M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2', 'M7 2v20', 'M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7'],
  transit: ['M5 17h14v-5l-2-5H7l-2 5v5Z', 'M7 17v2m10-2v2', 'M5 12h14'],
  groceries: ['M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z', 'M3 6h18', 'M16 10a4 4 0 0 1-8 0'],
  utility: ['M13 2 3 14h9l-1 8 10-12h-9l1-8Z'],
  custom: ['M12 5v14M5 12h14'],
  edit: ['M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z'],
  trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'],
  sun: ['M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41'],
  moon: ['M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z'],
  lock: ['M7 11V7a5 5 0 0 1 10 0v4', 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z'],
};

function isHexLight(hex) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (r * 0.299 + g * 0.587 + b * 0.114) > 150;
}

/* ------------------------------------------------------------------ storage */
const EXPENSE_KEY   = 'spendtrack.expenses.v1';
const PREF_KEY      = 'spendtrack.prefs.v1';
const GOALS_KEY     = 'spendtrack.goals.v1';
const RECURRING_KEY = 'spendtrack.recurring.v1';

let expenses = [];
try {
  expenses = JSON.parse(localStorage.getItem(EXPENSE_KEY) || '[]');
  expenses = Array.isArray(expenses) ? expenses.filter(isExpense) : [];
} catch (_e) { expenses = []; }

let goals = [];
try {
  goals = JSON.parse(localStorage.getItem(GOALS_KEY) || '[]');
  goals = Array.isArray(goals) ? goals.filter(g => g && g.name && Number.isFinite(g.target) && g.target > 0) : [];
} catch (_e) { goals = []; }

let recurringBills = [];
try {
  recurringBills = JSON.parse(localStorage.getItem(RECURRING_KEY) || '[]');
  recurringBills = Array.isArray(recurringBills) ? recurringBills.filter(r => r && r.name && Number.isFinite(r.amount) && r.amount > 0) : [];
} catch (_e) { recurringBills = []; }

function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch (_e) { setTimeout(() => toast('Storage limit reached. Export a backup.'), 0); }
}
function saveExpenses()  { store(EXPENSE_KEY, expenses); }
function saveGoals()     { store(GOALS_KEY, goals); }
function saveRecurring() { store(RECURRING_KEY, recurringBills); }

function isExpense(e) {
  return !!e && Number.isFinite(e.amount) && e.amount > 0 && typeof e.category === 'string'
    && typeof e.date === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(e.date);
}

let toastTimer = null;
function toast(message, undo) {
  const box = document.getElementById('toast');
  if (!box) return;
  box.textContent = message;
  if (undo) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Undo';
    b.addEventListener('click', () => { box.hidden = true; NativeBridge.haptic('medium'); undo(); });
    box.appendChild(b);
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 6000);
}

let prefs = {
  currency: 'USD',
  flavor: 'mercury',
  mode: null,
  budget: 0,
  ownerName: DEFAULT_OWNER_NAME,
  catBudgets: {},
  customChips: [],
  pinCode: '',
  activeTab: 'overview',
};
try {
  const stored = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
  if (stored && typeof stored.theme === 'string' && stored.flavor === undefined) {
    stored.flavor = 'mercury';
    stored.mode = stored.theme;
    delete stored.theme;
  }
  prefs = Object.assign(prefs, stored);
  prefs.flavor = normalizeFlavor(prefs.flavor);
  if (!prefs.catBudgets || typeof prefs.catBudgets !== 'object') prefs.catBudgets = {};
  if (!Array.isArray(prefs.customChips)) prefs.customChips = [];
  if (!prefs.ownerName || typeof prefs.ownerName !== 'string') prefs.ownerName = DEFAULT_OWNER_NAME;
} catch (_e) { /* keep defaults */ }

function savePrefs() { store(PREF_KEY, prefs); }
function getOwnerName() { return (prefs.ownerName || DEFAULT_OWNER_NAME).trim() || DEFAULT_OWNER_NAME; }

/* -------------------------------------------------------------------- money */
const moneyFmt = (() => {
  const makeFormatter = (curr) => {
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: curr }); }
    catch (_e) { return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }); }
  };
  let nf = makeFormatter(prefs.currency);
  return {
    fmt(n) { return nf.format(Number.isFinite(n) ? n : 0); },
    symbol() {
      const parts = nf.formatToParts(0);
      const s = parts.find(p => p.type === 'currency');
      return s ? s.value : '$';
    },
    recompile() { nf = makeFormatter(prefs.currency); },
  };
})();

/* ---------------------------------------------------------------- date math */
function nowMonthIndex() {
  const d = new Date();
  return d.getFullYear() * 12 + d.getMonth();
}
function monthOf(isoDate) {
  const [y, m] = isoDate.split('-').map(Number);
  return y * 12 + (m - 1);
}
function monthStart(idx) {
  return { y: Math.floor(idx / 12), m: ((idx % 12) + 12) % 12 };
}
function monthName(idx) {
  const { y, m } = monthStart(idx);
  return new Date(y, m, 1).toLocaleDateString(undefined, { month: 'long' });
}
function monthWords(idx) {
  const { y, m } = monthStart(idx);
  return new Date(y, m, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}
function daysInMonth(idx) {
  const { y, m } = monthStart(idx);
  return new Date(y, m + 1, 0).getDate();
}
function fmtDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
const pad2 = n => String(n).padStart(2, '0');
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function dateShift(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(y, m - 1, d + days);
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
}
function yesterdayISO() { return dateShift(todayISO(), -1); }
function monthNameDate(mIdx, dom) {
  const { y, m } = monthStart(mIdx);
  return `${y}-${pad2(m + 1)}-${pad2(dom)}`;
}

/* Spending helpers (strictly expenses, excluding income entries) */
function isIncomeRecord(e) { return e && e.type === 'income'; }

function dayTotal(iso) {
  let s = 0;
  for (const e of expenses) if (!isIncomeRecord(e) && e.date === iso) s += e.amount;
  return s;
}
function monthDayTotal(mIdx, dom) { return dayTotal(monthNameDate(mIdx, dom)); }
function sumThrough(mIdx, dom) {
  const { y, m } = monthStart(mIdx);
  let s = 0;
  for (const e of expenses) {
    if (isIncomeRecord(e)) continue;
    const [ey, em, ed] = e.date.split('-').map(Number);
    if (ey === y && em === m + 1 && ed <= dom) s += e.amount;
  }
  return s;
}
function signedMoney(diff) {
  return (diff > 0 ? '+' : '−') + moneyFmt.fmt(Math.abs(diff));
}

/* ------------------------------------------------------------------- state */
let selectedMonth = nowMonthIndex();
let editingId = null;
let dialogTxType = 'expense';
let userPickedCategory = false;
let txSearchQuery = '';
let txCatFilterValue = '';
let txTypeFilterValue = '';
let txSortValue = 'newest';
let activeTab = VALID_TAB(prefs.activeTab) ? prefs.activeTab : 'overview';
let pinBuffer = '';
let appLocked = false;
let advisorInitialized = false;

function VALID_TAB(t) {
  return ['overview', 'scanner', 'analytics', 'ledger', 'goals', 'studio', 'all'].includes(t);
}

const $ = id => document.getElementById(id);
const els = {
  appShell: $('appShell'),
  mainWorkspace: $('mainWorkspace'),
  overviewMixBody: $('overviewMixBody'),
  overviewMixSub: $('overviewMixSub'),
  viewFullAnalyticsBtn: $('viewFullAnalyticsBtn'),
  prevMonth: $('prevMonth'), nextMonth: $('nextMonth'), todayBtn: $('todayBtn'),
  monthLabel: $('monthLabel'),
  currency: $('currency'), themeSelect: $('themeSelect'), themeToggle: $('themeToggle'),
  openThemeStudioBtn: $('openThemeStudioBtn'), addIncomeTopBtn: $('addIncomeTopBtn'),
  addBtn: $('addBtn'), fabAddBtn: $('fabAddBtn'),
  workspaceNav: $('workspaceNav'), bottomNav: $('bottomNav'), ledgerCountBadge: $('ledgerCountBadge'),
  heroGreeting: $('heroGreeting'), streakBadge: $('streakBadge'),
  heroMonthName: $('heroMonthName'), heroAmount: $('heroAmount'), heroDelta: $('heroDelta'),
  heroIncomeVal: $('heroIncomeVal'), heroNetVal: $('heroNetVal'),
  heroSavingsRate: $('heroSavingsRate'), heroSafeDaily: $('heroSafeDaily'),
  heroAddIncomeBtn: $('heroAddIncomeBtn'), heroReportBtn: $('heroReportBtn'),
  upcomingBillsStrip: $('upcomingBillsStrip'), upcomingStripContent: $('upcomingStripContent'),
  budgetCard: $('budgetCard'), budgetStatus: $('budgetStatus'), budgetMeta: $('budgetMeta'),
  budgetBtn: $('budgetBtn'), budgetTrack: $('budgetTrack'), budgetFill: $('budgetFill'),
  budgetPace: $('budgetPace'), budgetFoot: $('budgetFoot'),
  insightsCard: $('insightsCard'), insightsSub: $('insightsSub'), insightsGrid: $('insightsGrid'),
  healthScorePill: $('healthScorePill'), healthPillars: $('healthPillars'), askAdvisorJumpBtn: $('askAdvisorJumpBtn'),
  todayValue: $('todayValue'), todayDelta: $('todayDelta'), todayHint: $('todayHint'),
  statTx: $('statTx'), statTxDelta: $('statTxDelta'),
  statDaily: $('statDaily'), statDailyHint: $('statDailyHint'),
  statTopCat: $('statTopCat'), statTopCatAmt: $('statTopCatAmt'),
  statCats: $('statCats'), statCatsHint: $('statCatsHint'),
  statForecast: $('statForecast'), statForecastHint: $('statForecastHint'),
  trendSub: $('trendSub'), trendChart: $('trendChart'),
  breakdownSub: $('breakdownSub'), breakdownChart: $('breakdownChart'), donutBox: $('donutBox'),
  daySub: $('daySub'), dayChart: $('dayChart'),
  dayTable: $('dayTable'), dayTableBody: $('dayTableBody'),
  trendTable: $('trendTable'), breakdownTable: $('breakdownTable'),
  trendTableBody: $('trendTableBody'), breakdownTableBody: $('breakdownTableBody'),
  weekdayHeatmap: $('weekdayHeatmap'), rule503020Body: $('rule503020Body'), paymentMethodBody: $('paymentMethodBody'),
  catBudgetsSub: $('catBudgetsSub'), catBudgetsList: $('catBudgetsList'), editCatBudgetsBtn: $('editCatBudgetsBtn'),
  goalsSub: $('goalsSub'), goalsList: $('goalsList'), addGoalBtn: $('addGoalBtn'),
  recurringSub: $('recurringSub'), recurringList: $('recurringList'), addRecurringBtn: $('addRecurringBtn'),
  advisorPrompts: $('advisorPrompts'), advisorFeed: $('advisorFeed'), advisorForm: $('advisorForm'), advisorInput: $('advisorInput'),
  simPctLabel: $('simPctLabel'), simRange: $('simRange'), simTargetSelect: $('simTargetSelect'), simResults: $('simResults'),
  themeGalleryGrid: $('themeGalleryGrid'), studioLightBtn: $('studioLightBtn'), studioDarkBtn: $('studioDarkBtn'),
  prefOwnerInput: $('prefOwnerInput'), saveOwnerBtn: $('saveOwnerBtn'),
  newChipNote: $('newChipNote'), newChipAmt: $('newChipAmt'), newChipCat: $('newChipCat'), addCustomChipBtn: $('addCustomChipBtn'),
  pinStatusText: $('pinStatusText'), setupPinBtn: $('setupPinBtn'), lockNowBtn: $('lockNowBtn'), removePinBtn: $('removePinBtn'),
  printStatementBtn: $('printStatementBtn'), shareBackupBtn: $('shareBackupBtn'),
  txToolbar: $('txToolbar'), txSearch: $('txSearch'), txCatFilter: $('txCatFilter'),
  txTypeFilter: $('txTypeFilter'), txSortOrder: $('txSortOrder'),
  clearFilterBtn: $('clearFilterBtn'), txFilterSummary: $('txFilterSummary'),
  emptyList: $('emptyList'), listWrap: $('listWrap'), txBody: $('txBody'),
  emptyAdd: $('emptyAdd'), sampleBtn: $('sampleBtn'),
  exportBtn: $('exportBtn'), exportCsvBtn: $('exportCsvBtn'), shareCsvBtn: $('shareCsvBtn'),
  importBtn: $('importBtn'), importFile: $('importFile'), clearBtn: $('clearBtn'),
  listSub: $('listSub'),
  ownerFooterName: $('ownerFooterName'),
  dlg: $('addDialog'), dlgTitle: $('dialogTitle'),
  typeExpenseBtn: $('typeExpenseBtn'), typeIncomeBtn: $('typeIncomeBtn'), expenseMetaRow: $('expenseMetaRow'),
  fAmount: $('fAmount'), fCategory: $('fCategory'), fDate: $('fDate'), fNote: $('fNote'),
  fPayMethod: $('fPayMethod'), fIntent: $('fIntent'),
  toggleCalcBtn: $('toggleCalcBtn'), calcBar: $('calcBar'), calcExprInput: $('calcExprInput'), applyCalcBtn: $('applyCalcBtn'),
  catSuggest: $('catSuggest'),
  amountPrefix: $('amountPrefix'), formError: $('formError'), cancelBtn: $('cancelBtn'), saveBtn: $('saveBtn'),
  budgetDlg: $('budgetDialog'), budgetForm: $('budgetForm'), bAmount: $('bAmount'),
  budgetPrefix: $('budgetPrefix'), budgetSuggestHint: $('budgetSuggestHint'),
  budgetError: $('budgetError'), budgetClearBtn: $('budgetClearBtn'), budgetCancelBtn: $('budgetCancelBtn'),
  catBudgetDlg: $('catBudgetDialog'), catBudgetForm: $('catBudgetForm'), catBudgetInputs: $('catBudgetInputs'), catBudgetCancelBtn: $('catBudgetCancelBtn'),
  goalDlg: $('goalDialog'), goalForm: $('goalForm'), gName: $('gName'), gTarget: $('gTarget'), gSaved: $('gSaved'), gDeadline: $('gDeadline'), goalCancelBtn: $('goalCancelBtn'),
  recDlg: $('recurringDialog'), recForm: $('recurringForm'), rName: $('rName'), rAmount: $('rAmount'), rDueDay: $('rDueDay'), rCategory: $('rCategory'), rCycle: $('rCycle'), recurringCancelBtn: $('recurringCancelBtn'),
  pinSetupDlg: $('pinSetupDialog'), pinSetupForm: $('pinSetupForm'), newPinInput: $('newPinInput'), pinSetupError: $('pinSetupError'), pinSetupCancelBtn: $('pinSetupCancelBtn'),
  lockOverlay: $('lockOverlay'), pinDots: $('pinDots'), lockError: $('lockError'), pinPad: $('pinPad'),
  biometricUnlockBtn: $('biometricUnlockBtn'), pinBackspaceBtn: $('pinBackspaceBtn'),
  tooltip: $('tooltip'),
};

/* ------------------------------------------------------------------ tooltip */
let hideTooltipTimer = null;
function showTooltip(evt, _htmlFor, text) {
  if (!els.tooltip) return;
  clearTimeout(hideTooltipTimer);
  els.tooltip.textContent = text.value;
  const tip2 = document.createElement('small');
  tip2.textContent = text.label;
  els.tooltip.appendChild(tip2);
  els.tooltip.hidden = false;

  const target = (evt && evt.target) ? evt.target : evt;
  const r = target && target.getBoundingClientRect ? target.getBoundingClientRect() : { left: 0, top: 0, width: 40, height: 20 };
  let x, y;
  if (evt && evt.clientX !== undefined && String(evt.type || '').startsWith('pointer')) {
    x = evt.clientX; y = evt.clientY;
  } else {
    x = r.left + r.width / 2; y = r.top;
  }
  const tw = els.tooltip.offsetWidth || 120;
  const th = els.tooltip.offsetHeight || 36;
  const left = Math.min(Math.max(8, x + 12), window.innerWidth - tw - 8);
  let topPos = y - th - 10;
  if (topPos < 8) topPos = y + r.height + 10;
  els.tooltip.style.left = left + 'px';
  els.tooltip.style.top = topPos + 'px';
}
function hideTooltip() {
  if (!els.tooltip) return;
  hideTooltipTimer = setTimeout(() => { els.tooltip.hidden = true; }, 80);
}

/* ----------------------------------------------------------------- helpers */
function sum(mIdx) {
  let s = 0;
  for (const e of expenses) if (!isIncomeRecord(e) && monthOf(e.date) === mIdx) s += e.amount;
  return s;
}
function sumIncome(mIdx) {
  let s = 0;
  for (const e of expenses) if (isIncomeRecord(e) && monthOf(e.date) === mIdx) s += e.amount;
  return s;
}
function monthExpenses(mIdx) {
  return expenses.filter(e => !isIncomeRecord(e) && monthOf(e.date) === mIdx);
}
function monthAllRecords(mIdx) {
  return expenses.filter(e => monthOf(e.date) === mIdx);
}
function categoryTotals(mIdx) {
  const t = new Array(CATEGORIES.length).fill(0);
  for (const e of monthExpenses(mIdx)) t[categoryIndex[e.category] ?? CATEGORIES.length - 1] += e.amount;
  return t;
}
function pct(cur, prev) {
  if (prev === 0) return cur === 0 ? 0 : null;
  return (cur - prev) / prev * 100;
}
const arrow = n => (n > 0 ? '▲' : n < 0 ? '▼' : '—');

/* -------------------------------------------------- navigation & tabs */
function switchTab(tab) {
  if (!VALID_TAB(tab)) tab = 'overview';
  activeTab = tab;
  prefs.activeTab = tab;
  savePrefs();
  if (els.appShell) els.appShell.setAttribute('data-active-tab', tab);

  if (els.mainWorkspace && els.mainWorkspace.classList) {
    els.mainWorkspace.classList.remove('is-entering');
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => els.mainWorkspace.classList.add('is-entering'));
    } else {
      els.mainWorkspace.classList.add('is-entering');
    }
  }

  const syncBtns = (root, cls) => {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('.' + cls).forEach(b => {
      const t = (b.dataset && b.dataset.tab) || b.getAttribute('data-tab');
      b.classList.toggle('is-active', t === tab);
    });
  };
  syncBtns(els.workspaceNav, 'ws-tab');
  syncBtns(els.bottomNav, 'bnav-item');
  NativeBridge.haptic('light');
}

/* ---------------------------------------------------- budget & intelligence */
function getBudget() {
  const b = Number(prefs.budget);
  return Number.isFinite(b) && b > 0 ? b : 0;
}

function roundNice(val) {
  if (val <= 0) return 0;
  if (val <= 100) return Math.ceil(val / 10) * 10;
  if (val <= 500) return Math.ceil(val / 25) * 25;
  if (val <= 2000) return Math.ceil(val / 50) * 50;
  return Math.ceil(val / 100) * 100;
}

function suggestBudget() {
  const now = nowMonthIndex();
  const prevTotals = [];
  for (let i = 1; i <= 4; i++) {
    const t = sum(now - i);
    if (t > 0) prevTotals.push(t);
  }
  if (prevTotals.length > 0) {
    const avg = prevTotals.reduce((a, b) => a + b, 0) / prevTotals.length;
    return roundNice(avg * 1.1);
  }
  const curr = sum(now);
  return curr > 0 ? roundNice(curr * 1.25) : 0;
}

/* Velocity-weighted month-end forecast blending cumulative average + 5-day momentum + unpaid recurring bills */
function computeVelocityForecast(mIdx) {
  const total = sum(mIdx);
  const isCurr = mIdx === nowMonthIndex();
  const dim = daysInMonth(mIdx);
  if (!isCurr) return { projected: total, dailyRate: dim ? total / dim : 0, unpaidBills: 0 };
  const elapsed = Math.max(1, Math.min(new Date().getDate(), dim));
  const daysLeft = Math.max(0, dim - elapsed);
  const linearRate = total / elapsed;

  /* 5-day recent momentum */
  const win = Math.min(5, elapsed);
  let recentSum = 0;
  for (let d = elapsed - win + 1; d <= elapsed; d++) recentSum += monthDayTotal(mIdx, d);
  const recentRate = recentSum / win;
  const blendedRate = elapsed >= 5 ? (linearRate * 0.62 + recentRate * 0.38) : linearRate;

  /* Unpaid recurring bills due after today */
  const mKey = String(mIdx);
  let unpaidBills = 0;
  for (const r of recurringBills) {
    const paid = Array.isArray(r.paidMonths) && r.paidMonths.includes(mKey);
    const monthlyEq = r.cycle === 'yearly' ? r.amount / 12 : r.amount;
    if (!paid && r.cycle !== 'yearly' && Number(r.dueDay) > elapsed) {
      unpaidBills += monthlyEq;
    }
  }
  const projected = total + blendedRate * daysLeft + unpaidBills;
  return { projected, dailyRate: blendedRate, unpaidBills };
}

function detectRecurring() {
  const expOnly = expenses.filter(e => !isIncomeRecord(e));
  const byNote = new Map();
  for (const e of expOnly) {
    const note = (e.note || '').trim().toLowerCase();
    if (!note || note.length < 3) continue;
    const m = monthOf(e.date);
    if (!byNote.has(note)) byNote.set(note, { label: e.note.trim(), months: new Set(), amounts: [] });
    const g = byNote.get(note);
    g.months.add(m);
    g.amounts.push(e.amount);
  }
  let best = null;
  for (const g of byNote.values()) {
    if (g.months.size >= 2) {
      const avg = g.amounts.reduce((a, b) => a + b, 0) / g.amounts.length;
      if (!best || avg > best.avg) best = { label: g.label, avg, months: g.months.size, kind: 'note' };
    }
  }
  if (best) return best;

  const byCat = new Map();
  for (const e of expOnly) {
    if (!byCat.has(e.category)) byCat.set(e.category, []);
    byCat.get(e.category).push(e);
  }
  for (const [cat, items] of byCat.entries()) {
    for (let i = 0; i < items.length; i++) {
      const base = items[i];
      const months = new Set([monthOf(base.date)]);
      const amounts = [base.amount];
      for (let j = 0; j < items.length; j++) {
        if (i === j) continue;
        const other = items[j];
        const m = monthOf(other.date);
        if (months.has(m)) continue;
        const diffRatio = Math.abs(other.amount - base.amount) / Math.max(base.amount, other.amount);
        if (diffRatio <= 0.15) {
          months.add(m);
          amounts.push(other.amount);
        }
      }
      if (months.size >= 2) {
        const avg = amounts.reduce((a, b) => a + b, 0) / amounts.length;
        if (!best || avg > best.avg) best = { label: cat + ' bill', avg, months: months.size, kind: 'category' };
      }
    }
  }
  return best;
}

function compute503020(mIdx) {
  const list = monthExpenses(mIdx);
  const income = sumIncome(mIdx);
  const budget = getBudget();
  let needs = 0, wants = 0, savingsTx = 0;
  for (const e of list) {
    const intent = inferIntent(e.category, e.note, e.intent);
    if (intent === 'Need') needs += e.amount;
    else if (intent === 'Savings') savingsTx += e.amount;
    else wants += e.amount;
  }
  const spent = needs + wants + savingsTx;
  const base = income > 0 ? income : (budget > 0 ? budget : Math.max(1, spent));
  const netSaved = income > 0 ? Math.max(0, income - (needs + wants)) : savingsTx;
  return {
    needs,
    wants,
    saved: netSaved,
    spent,
    income,
    base,
    needsPct: Math.min(100, (needs / base) * 100),
    wantsPct: Math.min(100, (wants / base) * 100),
    savedPct: Math.min(100, (netSaved / base) * 100),
  };
}

function renderBudget(monthTotal, mIdx) {
  const budget = getBudget();
  const isCurr = mIdx === nowMonthIndex();
  const dim = daysInMonth(mIdx);
  const elapsed = isCurr ? Math.min(new Date().getDate(), dim) : dim;
  const daysLeft = Math.max(0, dim - elapsed);

  els.budgetTrack.hidden = budget === 0;
  els.budgetStatus.hidden = budget === 0;
  els.budgetPace.hidden = budget === 0 || !isCurr;

  if (budget === 0) {
    els.budgetBtn.textContent = 'Set budget';
    els.budgetMeta.textContent = 'No target yet';
    const sug = suggestBudget();
    els.budgetFoot.textContent = sug > 0
      ? `Smart suggestion based on your history: ${moneyFmt.fmt(sug)}/month.`
      : 'Set a monthly limit to track safe-to-spend and pace warnings.';
    return;
  }

  els.budgetBtn.textContent = 'Edit budget';
  const ratio = monthTotal / budget;
  const pctUsed = Math.round(ratio * 100);
  const barWidth = Math.min(100, Math.max(monthTotal > 0 ? 2 : 0, ratio * 100));
  const { projected } = computeVelocityForecast(mIdx);
  const remaining = budget - monthTotal;

  els.budgetMeta.textContent = `${moneyFmt.fmt(monthTotal)} of ${moneyFmt.fmt(budget)} (${pctUsed}%)`;
  els.budgetTrack.setAttribute('aria-valuenow', String(Math.min(100, pctUsed)));
  els.budgetFill.style.width = barWidth + '%';

  let tone = 'good';
  let statusTxt = isCurr ? 'On track' : 'Within budget';
  if (monthTotal > budget) {
    tone = 'danger';
    statusTxt = 'Over budget';
  } else if (isCurr && projected > budget * 1.03) {
    tone = 'warn';
    statusTxt = 'Watch pace';
  }
  els.budgetFill.className = 'budget-fill is-' + tone;
  els.budgetStatus.className = 'status-pill is-' + tone;
  els.budgetStatus.textContent = statusTxt;

  if (isCurr) {
    const pacePct = Math.min(100, Math.max(0, (elapsed / dim) * 100));
    els.budgetPace.style.left = pacePct + '%';
    if (remaining >= 0) {
      const safeDaily = daysLeft > 0 ? remaining / daysLeft : remaining;
      els.budgetFoot.textContent = daysLeft > 0
        ? `${moneyFmt.fmt(remaining)} left · Safe to spend ${moneyFmt.fmt(safeDaily)}/day over ${daysLeft} day${daysLeft === 1 ? '' : 's'} · Forecast: ${moneyFmt.fmt(projected)}.`
        : `${moneyFmt.fmt(remaining)} left on the last day of ${monthName(mIdx)}.`;
    } else {
      els.budgetFoot.textContent = `Exceeded by ${moneyFmt.fmt(Math.abs(remaining))} · Projected month-end: ${moneyFmt.fmt(projected)}.`;
    }
  } else {
    els.budgetFoot.textContent = remaining >= 0
      ? `Finished ${moneyFmt.fmt(remaining)} under your ${moneyFmt.fmt(budget)} target.`
      : `Finished ${moneyFmt.fmt(Math.abs(remaining))} over your ${moneyFmt.fmt(budget)} target.`;
  }
}

function computeHealthScore(mIdx, monthTotal) {
  const list = monthExpenses(mIdx);
  if (expenses.length === 0) return null;
  const isCurr = mIdx === nowMonthIndex();
  const dim = daysInMonth(mIdx);
  const elapsed = isCurr ? Math.min(new Date().getDate(), dim) : dim;
  const prevIdx = mIdx - 1;
  const cmpDay = isCurr ? Math.min(elapsed, daysInMonth(prevIdx)) : daysInMonth(prevIdx);
  const prevAmt = sumThrough(prevIdx, cmpDay);

  let budgetPillar = 75;
  let velocityPillar = 75;
  let habitPillar = 70;
  let balancePillar = 75;
  const notes = [];

  /* 1. Budget adherence */
  const budget = getBudget();
  if (budget > 0) {
    const { projected } = computeVelocityForecast(mIdx);
    const ratio = (isCurr ? projected : monthTotal) / budget;
    if (monthTotal > budget) { budgetPillar = 30; notes.push('over budget'); }
    else if (ratio <= 0.85) { budgetPillar = 96; notes.push('well under budget'); }
    else if (ratio <= 1.0) { budgetPillar = 86; notes.push('on track for budget'); }
    else { budgetPillar = 55; notes.push('pace above budget'); }
  }

  /* 2. Month-over-month velocity */
  if (prevAmt > 0) {
    const diff = (monthTotal - prevAmt) / prevAmt;
    if (diff <= -0.10) { velocityPillar = 94; notes.push('spending down vs last month'); }
    else if (diff <= 0.05) { velocityPillar = 82; notes.push('steady pace'); }
    else if (diff >= 0.35) { velocityPillar = 45; notes.push('sharply higher pace'); }
    else if (diff >= 0.15) { velocityPillar = 60; notes.push('higher than last month'); }
  }

  /* 3. No-spend habit */
  if (elapsed >= 4) {
    let noSpend = 0;
    for (let d = 1; d <= elapsed; d++) if (monthDayTotal(mIdx, d) === 0) noSpend++;
    const quietRatio = noSpend / elapsed;
    if (quietRatio >= 0.5) { habitPillar = 95; notes.push('strong no-spend ratio'); }
    else if (quietRatio >= 0.25) { habitPillar = 80; }
    else { habitPillar = 58; }
  }

  /* 4. 50/30/20 & Category balance */
  const split = compute503020(mIdx);
  if (monthTotal > 0) {
    const wantsShare = split.wants / monthTotal;
    if (wantsShare <= 0.35) balancePillar = 92;
    else if (wantsShare <= 0.52) balancePillar = 76;
    else { balancePillar = 54; notes.push('high discretionary wants'); }
    if (list.length >= 3) {
      const totals = categoryTotals(mIdx);
      const maxShare = Math.max(...totals) / monthTotal;
      if (maxShare > 0.72) balancePillar = Math.max(40, balancePillar - 15);
    }
  }

  const score = Math.max(0, Math.min(100, Math.round(
    budgetPillar * 0.32 + velocityPillar * 0.26 + habitPillar * 0.20 + balancePillar * 0.22
  )));
  const label = score >= 85 ? 'Excellent' : score >= 70 ? 'Strong' : score >= 50 ? 'Fair' : 'Needs focus';
  const tone = score >= 75 ? 'good' : score >= 55 ? 'info' : 'warn';
  return {
    score,
    label,
    tone,
    reason: notes.slice(0, 2).join(' · ') || 'Based on multi-factor spending pace',
    pillars: [
      { name: 'Budget Discipline', val: budgetPillar },
      { name: 'Velocity Control', val: velocityPillar },
      { name: 'Habit Consistency', val: habitPillar },
      { name: 'Needs/Wants Mix', val: balancePillar },
    ]
  };
}

function computeInsights(mIdx, monthTotal) {
  const insights = [];
  const list = monthExpenses(mIdx);
  const prevIdx = mIdx - 1;
  const prevList = monthExpenses(prevIdx);
  const isCurr = mIdx === nowMonthIndex();
  const dim = daysInMonth(mIdx);
  const elapsed = isCurr ? Math.min(new Date().getDate(), dim) : dim;

  if (expenses.length === 0) {
    return [{
      tone: 'info',
      title: `Ready when you are, ${getOwnerName().split(' ')[0]}`,
      detail: 'Add an expense or click “Try sample data” to unlock velocity forecasts, 50/30/20 audits, and smart bill alerts.',
    }];
  }

  /* 1. Velocity-weighted Month-end forecast */
  if (isCurr && monthTotal > 0 && elapsed > 0) {
    const { projected, dailyRate } = computeVelocityForecast(mIdx);
    const prevFull = sum(prevIdx);
    let detail = `Velocity burn ${moneyFmt.fmt(dailyRate)}/day puts ${monthName(mIdx)} around ${moneyFmt.fmt(projected)}.`;
    let tone = 'info';
    if (prevFull > 0) {
      const diffPct = ((projected - prevFull) / prevFull) * 100;
      if (diffPct > 10) {
        tone = 'warn';
        detail = `On pace for ${moneyFmt.fmt(projected)} — about ${Math.round(diffPct)}% above ${monthName(prevIdx)}.`;
      } else if (diffPct < -5) {
        tone = 'good';
        detail = `On pace for ${moneyFmt.fmt(projected)} — about ${Math.round(Math.abs(diffPct))}% below ${monthName(prevIdx)}.`;
      } else {
        tone = 'good';
        detail = `On pace for ${moneyFmt.fmt(projected)} — closely matching ${monthName(prevIdx)}.`;
      }
    }
    insights.push({ tone, title: 'Projected month-end', detail });
  }

  /* 2. Category cap alerts or overall budget pace */
  let breachedCap = null;
  const curCats = categoryTotals(mIdx);
  for (let i = 0; i < CATEGORIES.length; i++) {
    const cap = Number(prefs.catBudgets && prefs.catBudgets[CATEGORIES[i].name]);
    if (cap > 0 && curCats[i] > cap) {
      breachedCap = { name: CATEGORIES[i].name, spent: curCats[i], cap };
      break;
    }
  }
  const budget = getBudget();
  if (breachedCap) {
    insights.push({
      tone: 'warn',
      title: `${breachedCap.name} cap exceeded`,
      detail: `${moneyFmt.fmt(breachedCap.spent)} spent vs ${moneyFmt.fmt(breachedCap.cap)} category cap (+${moneyFmt.fmt(breachedCap.spent - breachedCap.cap)}).`,
    });
  } else if (budget > 0 && isCurr) {
    const remaining = budget - monthTotal;
    const daysLeft = Math.max(0, dim - elapsed);
    if (remaining < 0) {
      insights.push({
        tone: 'warn',
        title: 'Budget exceeded',
        detail: `${moneyFmt.fmt(Math.abs(remaining))} over your ${moneyFmt.fmt(budget)} limit. Consider pausing non-essentials.`,
      });
    } else if (daysLeft > 0) {
      insights.push({
        tone: remaining / budget >= 0.2 ? 'good' : 'info',
        title: 'Safe to spend daily',
        detail: `Up to ${moneyFmt.fmt(remaining / daysLeft)}/day for the next ${daysLeft} day${daysLeft === 1 ? '' : 's'} stays within budget.`,
      });
    }
  }

  /* 3. Category spike vs last month OR biggest driver */
  const prevCats = categoryTotals(prevIdx);
  let spike = null;
  if (prevList.length > 0 && list.length > 0) {
    for (let i = 0; i < CATEGORIES.length; i++) {
      if (curCats[i] >= 10 && prevCats[i] > 0) {
        const pctDiff = ((curCats[i] - prevCats[i]) / prevCats[i]) * 100;
        if (pctDiff >= 25 && (!spike || curCats[i] - prevCats[i] > spike.diff)) {
          spike = { name: CATEGORIES[i].name, pct: pctDiff, diff: curCats[i] - prevCats[i], cur: curCats[i] };
        }
      }
    }
  }
  if (spike) {
    insights.push({
      tone: 'warn',
      title: `${spike.name} surged`,
      detail: `Up ${Math.round(spike.pct)}% vs ${monthName(prevIdx)} (${signedMoney(spike.diff)}, now ${moneyFmt.fmt(spike.cur)}).`,
    });
  } else if (monthTotal > 0) {
    let maxI = 0;
    for (let i = 1; i < curCats.length; i++) if (curCats[i] > curCats[maxI]) maxI = i;
    const share = Math.round((curCats[maxI] / monthTotal) * 100);
    insights.push({
      tone: 'info',
      title: `Top driver: ${CATEGORIES[maxI].name}`,
      detail: `Accounts for ${share}% of ${monthName(mIdx)} spending (${moneyFmt.fmt(curCats[maxI])}).`,
    });
  }

  /* 4. No-spend days & streak */
  if (elapsed >= 3) {
    let noSpend = 0;
    let streak = 0;
    let countingStreak = true;
    for (let d = elapsed; d >= 1; d--) {
      if (monthDayTotal(mIdx, d) === 0) {
        noSpend++;
        if (countingStreak) streak++;
      } else {
        countingStreak = false;
      }
    }
    if (els.streakBadge) {
      if (streak >= 2 && isCurr) {
        els.streakBadge.hidden = false;
        els.streakBadge.textContent = `${streak}-day no-spend streak`;
      } else {
        els.streakBadge.hidden = true;
      }
    }
    if (noSpend > 0) {
      insights.push({
        tone: noSpend / elapsed >= 0.4 ? 'good' : 'info',
        title: `${noSpend} no-spend day${noSpend === 1 ? '' : 's'}`,
        detail: streak >= 2
          ? `Current quiet streak: ${streak} days in a row in ${monthName(mIdx)}.`
          : `Zero spent on ${Math.round((noSpend / elapsed) * 100)}% of days tracked this month.`,
      });
    }
  } else if (els.streakBadge) {
    els.streakBadge.hidden = true;
  }

  /* 5. Weekend vs weekday pattern */
  if (list.length >= 3) {
    const { y, m } = monthStart(mIdx);
    let wkEndSum = 0, wkEndDays = 0, wkDaySum = 0, wkDayDays = 0;
    for (let d = 1; d <= elapsed; d++) {
      const dow = new Date(y, m, d).getDay();
      const val = monthDayTotal(mIdx, d);
      if (dow === 0 || dow === 6) { wkEndSum += val; wkEndDays++; }
      else { wkDaySum += val; wkDayDays++; }
    }
    const wkEndAvg = wkEndDays ? wkEndSum / wkEndDays : 0;
    const wkDayAvg = wkDayDays ? wkDaySum / wkDayDays : 0;
    if (wkEndAvg > 0 && wkDayAvg > 0) {
      const ratio = wkEndAvg / wkDayAvg;
      if (ratio >= 1.35) {
        insights.push({
          tone: 'warn',
          title: 'Weekend spending pattern',
          detail: `Weekends average ${moneyFmt.fmt(wkEndAvg)}/day — ${ratio.toFixed(1)}× higher than weekdays.`,
        });
      } else if (ratio <= 0.65) {
        insights.push({
          tone: 'good',
          title: 'Calm weekends',
          detail: `Weekends average ${moneyFmt.fmt(wkEndAvg)}/day — lower than weekdays (${moneyFmt.fmt(wkDayAvg)}/day).`,
        });
      }
    }
  }

  /* 6. Anomaly / unusual single purchase detection */
  if (list.length >= 3) {
    const avgTx = monthTotal / list.length;
    const biggest = list.reduce((a, b) => (b.amount > a.amount ? b : a), list[0]);
    if (avgTx > 0 && biggest.amount >= avgTx * 2.2) {
      insights.push({
        tone: 'warn',
        title: `Unusual expense: ${biggest.note || biggest.category}`,
        detail: `${moneyFmt.fmt(biggest.amount)} on ${fmtDate(biggest.date)} — ${(biggest.amount / avgTx).toFixed(1)}× your typical purchase.`,
      });
    }
  }

  /* 7. Likely recurring expense */
  const rec = detectRecurring();
  if (rec) {
    insights.push({
      tone: 'info',
      title: `Likely recurring: ${rec.label}`,
      detail: `~${moneyFmt.fmt(rec.avg)}/month spotted across ${rec.months} months.`,
    });
  }

  return insights.slice(0, 4);
}

function renderInsights(monthTotal, mIdx) {
  const insights = computeInsights(mIdx, monthTotal);
  els.insightsGrid.innerHTML = '';
  els.insightsSub.textContent = expenses.length
    ? `${monthWords(mIdx)} · ${insights.length} live insight${insights.length === 1 ? '' : 's'}`
    : 'Personalized guidance';

  const hs = computeHealthScore(mIdx, monthTotal);
  if (els.healthScorePill) {
    if (hs) {
      els.healthScorePill.hidden = false;
      els.healthScorePill.className = 'status-pill is-' + hs.tone;
      els.healthScorePill.textContent = `Score ${hs.score}/100 · ${hs.label}`;
      els.healthScorePill.setAttribute('title', hs.reason);
      els.healthScorePill.setAttribute('aria-label', `Financial health score ${hs.score} out of 100, ${hs.label}: ${hs.reason}`);
    } else {
      els.healthScorePill.hidden = true;
    }
  }

  if (els.healthPillars) {
    if (hs && hs.pillars) {
      els.healthPillars.hidden = false;
      els.healthPillars.innerHTML = '';
      for (const p of hs.pillars) {
        const item = document.createElement('div');
        item.className = 'hp-item';
        const top = document.createElement('div');
        top.className = 'hp-top';
        const nm = document.createElement('span');
        nm.textContent = p.name;
        const vl = document.createElement('span');
        vl.textContent = `${p.val}%`;
        top.appendChild(nm); top.appendChild(vl);
        const bar = document.createElement('div');
        bar.className = 'hp-bar';
        const fill = document.createElement('div');
        fill.className = 'hp-fill';
        fill.style.width = p.val + '%';
        bar.appendChild(fill);
        item.appendChild(top); item.appendChild(bar);
        els.healthPillars.appendChild(item);
      }
    } else {
      els.healthPillars.hidden = true;
    }
  }

  for (const ins of insights) {
    const card = document.createElement('div');
    card.className = 'insight-item is-' + ins.tone;

    const dot = document.createElement('span');
    dot.className = 'insight-dot is-' + ins.tone;
    const body = document.createElement('div');
    const title = document.createElement('p');
    title.className = 'insight-title';
    title.textContent = ins.title;
    const detail = document.createElement('p');
    detail.className = 'insight-detail';
    detail.textContent = ins.detail;
    body.appendChild(title);
    body.appendChild(detail);

    card.appendChild(dot);
    card.appendChild(body);
    els.insightsGrid.appendChild(card);
  }
}

/* ----------------------------------------------------- hero + cashflow + stats */
function renderHero(monthTotal, mIdx) {
  const isCurr = mIdx === nowMonthIndex();
  const todayDOM = new Date().getDate();
  const prevIdx = mIdx - 1;
  const cmpDay = isCurr ? Math.min(todayDOM, daysInMonth(prevIdx)) : daysInMonth(prevIdx);
  const curAmt = monthTotal;
  const prevAmt = sumThrough(prevIdx, cmpDay);
  const refLabel = isCurr ? 'this time last month' : monthName(prevIdx);
  const diff = curAmt - prevAmt;

  els.heroMonthName.textContent = monthWords(mIdx);
  els.heroAmount.textContent = moneyFmt.fmt(curAmt);

  els.heroDelta.innerHTML = '';
  const span = document.createElement('span');
  if (curAmt === 0 && prevAmt === 0) {
    span.className = 'delta-flat';
    span.textContent = 'No expenses yet in ' + monthName(mIdx);
  } else if (curAmt > 0 && prevAmt === 0) {
    span.className = 'delta-flat';
    span.textContent = `First spending month — nothing in ${refLabel}`;
  } else if (curAmt === 0 && prevAmt > 0) {
    span.className = 'delta-up-good';
    span.textContent = `▼ 100% less than ${refLabel} (${signedMoney(diff)})`;
  } else {
    const d = pct(curAmt, prevAmt);
    if (d > 0) {
      span.className = 'delta-down-bad';
      span.textContent = `▲ ${d.toFixed(0)}% more than ${refLabel} (${signedMoney(diff)})`;
    } else if (d < 0) {
      span.className = 'delta-up-good';
      span.textContent = `▼ ${Math.abs(d).toFixed(0)}% less than ${refLabel} (${signedMoney(diff)})`;
    } else {
      span.className = 'delta-flat';
      span.textContent = `Same as ${refLabel}`;
    }
  }
  els.heroDelta.appendChild(span);

  /* Executive Cashflow Widget */
  const inc = sumIncome(mIdx);
  const net = inc - curAmt;
  const budget = getBudget();
  const dim = daysInMonth(mIdx);
  const elapsed = isCurr ? Math.min(todayDOM, dim) : dim;
  const daysLeft = Math.max(0, dim - elapsed);

  if (els.heroIncomeVal) els.heroIncomeVal.textContent = inc > 0 ? moneyFmt.fmt(inc) : moneyFmt.fmt(0);
  if (els.heroNetVal) {
    if (inc > 0) {
      els.heroNetVal.textContent = (net >= 0 ? '+' : '−') + moneyFmt.fmt(Math.abs(net));
      els.heroNetVal.className = 'cf-val ' + (net >= 0 ? 'is-pos' : 'is-neg');
    } else {
      els.heroNetVal.textContent = 'Log income';
      els.heroNetVal.className = 'cf-val';
    }
  }
  if (els.heroSavingsRate) {
    if (inc > 0) {
      const rate = Math.round(((inc - curAmt) / inc) * 100);
      els.heroSavingsRate.textContent = `${rate}%`;
      els.heroSavingsRate.className = 'cf-val ' + (rate >= 20 ? 'is-pos' : rate < 0 ? 'is-neg' : '');
    } else {
      els.heroSavingsRate.textContent = '—';
      els.heroSavingsRate.className = 'cf-val';
    }
  }
  if (els.heroSafeDaily) {
    const cap = budget > 0 ? budget : inc;
    if (cap > 0 && isCurr && daysLeft > 0) {
      const rem = Math.max(0, cap - curAmt);
      els.heroSafeDaily.textContent = moneyFmt.fmt(rem / daysLeft);
    } else if (cap > 0) {
      els.heroSafeDaily.textContent = moneyFmt.fmt(Math.max(0, cap - curAmt));
    } else {
      els.heroSafeDaily.textContent = 'Set budget';
    }
  }
}

function renderToday() {
  const today = todayISO();
  const yest = yesterdayISO();
  const t = dayTotal(today);
  const y = dayTotal(yest);

  els.todayValue.textContent = moneyFmt.fmt(t);
  els.todayHint.textContent = `${fmtDate(today)} vs ${fmtDate(yest)}`;

  els.todayDelta.innerHTML = '';
  const span = document.createElement('span');
  if (t === 0 && y === 0) {
    span.className = 'delta-flat';
    span.textContent = 'No spending today';
  } else if (t > 0 && y === 0) {
    span.className = 'delta-down-bad';
    span.textContent = `▲ ${moneyFmt.fmt(t)} — nothing yesterday`;
  } else if (t === 0 && y > 0) {
    span.className = 'delta-up-good';
    span.textContent = `▼ 100% vs yesterday`;
  } else {
    const d = pct(t, y);
    if (d > 0) {
      span.className = 'delta-down-bad';
      span.textContent = `▲ ${d.toFixed(0)}% more than yesterday (${signedMoney(t - y)})`;
    } else if (d < 0) {
      span.className = 'delta-up-good';
      span.textContent = `▼ ${Math.abs(d).toFixed(0)}% less than yesterday`;
    } else {
      span.className = 'delta-flat';
      span.textContent = 'Same as yesterday';
    }
  }
  els.todayDelta.appendChild(span);
}

function renderStats(mIdx) {
  const list = monthExpenses(mIdx);
  const totals = categoryTotals(mIdx);

  const cutoff = mIdx === nowMonthIndex() ? new Date().getDate() : 31;
  const prevList = monthExpenses(mIdx - 1).filter(e => Number(e.date.slice(8)) <= cutoff).length;
  els.statTx.textContent = String(list.length);
  els.statTxDelta.textContent = '';
  const dTx = list.length - prevList;
  const txSpan = document.createElement('span');
  if (dTx === 0) {
    txSpan.style.color = 'var(--ink-3)';
    txSpan.textContent = 'same as last month’s pace';
  } else {
    txSpan.textContent = `${arrow(dTx)} ${Math.abs(dTx)} ${dTx > 0 ? 'more' : 'fewer'} entries vs last month`;
  }
  els.statTxDelta.appendChild(txSpan);

  const today = new Date().getDate();
  const days = mIdx === nowMonthIndex() ? today : daysInMonth(mIdx);
  const avg = list.length ? sum(mIdx) / days : 0;
  els.statDaily.textContent = moneyFmt.fmt(avg);
  els.statDailyHint.textContent = mIdx === nowMonthIndex()
    ? `÷ ${days} days so far`
    : `÷ ${days} days in the month`;

  let maxI = -1, maxV = 0;
  totals.forEach((v, i) => { if (v > maxV) { maxV = v; maxI = i; } });
  els.statTopCat.textContent = maxI === -1 ? '—' : CATEGORIES[maxI].name;
  els.statTopCatAmt.textContent = maxI === -1 ? '' : moneyFmt.fmt(maxV);

  const used = totals.filter(v => v > 0).length;
  els.statCats.textContent = used ? String(used) : '—';
  els.statCatsHint.textContent = `of ${CATEGORIES.length} tracked`;

  if (els.statForecast) {
    const { projected, unpaidBills } = computeVelocityForecast(mIdx);
    els.statForecast.textContent = list.length || unpaidBills > 0 ? moneyFmt.fmt(projected) : '—';
    if (els.statForecastHint) {
      els.statForecastHint.textContent = mIdx === nowMonthIndex()
        ? (unpaidBills > 0 ? `Includes ${moneyFmt.fmt(unpaidBills)} due bills` : 'Based on recent daily spend')
        : 'Completed month total';
    }
  }
}

/* ------------------------------------------------------------- trend chart */
function lastSixMonths(mIdx) {
  const out = [];
  for (let i = 5; i >= 0; i--) out.push({ idx: mIdx - i, total: sum(mIdx - i) });
  return out;
}

function renderTrend(mIdx) {
  const data = lastSixMonths(mIdx);
  const max = Math.max(1, ...data.map(d => d.total));
  const container = els.trendChart;
  container.innerHTML = '';
  container.setAttribute('aria-label', `Bar chart of monthly spending, last six months. ${data.map(d => `${monthName(d.idx)} ${moneyFmt.fmt(d.total)}`).join('. ')}`);

  const wrap = document.createElement('div');
  wrap.className = 'trend';

  for (const d of data) {
    const col = document.createElement('div');
    col.className = 'trend-col' + (d.idx === nowMonthIndex() ? ' is-current' : '');
    col.setAttribute('role', 'img');
    col.tabIndex = 0;
    const h = d.total === 0 ? 0 : Math.max(3, (d.total / max) * 100);

    const val = document.createElement('span');
    val.className = 'trend-val';
    val.textContent = d.total === 0 ? '' : moneyFmt.fmt(d.total);
    col.appendChild(val);

    const bw = document.createElement('div');
    bw.className = 'trend-bar-wrap';
    const bar = document.createElement('div');
    bar.className = 'trend-bar';
    bar.style.height = h + '%';
    const isNow = d.idx === nowMonthIndex();
    const labelTxt = isNow ? 'this month' : monthName(d.idx);
    bar.setAttribute('aria-label', labelTxt + ': ' + moneyFmt.fmt(d.total));
    bw.appendChild(bar);
    col.appendChild(bw);

    const cap = document.createElement('span');
    cap.className = 'trend-caption';
    if (isNow) {
      const s = document.createElement('strong');
      s.textContent = monthName(d.idx);
      cap.appendChild(s);
    } else if ((d.idx % 12) === 0) {
      const { y } = monthStart(d.idx);
      const small = document.createElement('span');
      small.textContent = monthName(d.idx) + ' ' + y;
      cap.appendChild(small);
    } else {
      cap.textContent = monthName(d.idx);
    }
    col.appendChild(cap);

    const tipInfo = { value: moneyFmt.fmt(d.total), label: labelTxt };
    col.addEventListener('pointerenter', e => showTooltip(e, null, tipInfo));
    col.addEventListener('pointermove', e => showTooltip(e, null, tipInfo));
    col.addEventListener('pointerleave', hideTooltip);
    col.addEventListener('focus', e => showTooltip(e, null, tipInfo));
    col.addEventListener('blur', hideTooltip);

    wrap.appendChild(col);
  }

  const bl = document.createElement('div');
  bl.className = 'trend-baseline';
  container.appendChild(wrap);
  container.appendChild(bl);

  els.trendTableBody.innerHTML = '';
  for (const d of data) {
    const tr = document.createElement('tr');
    const tdName = document.createElement('td');
    tdName.textContent = monthWords(d.idx);
    const tdVal = document.createElement('td');
    tdVal.className = 'num';
    tdVal.textContent = moneyFmt.fmt(d.total);
    tr.appendChild(tdName); tr.appendChild(tdVal);
    els.trendTableBody.appendChild(tr);
  }
  els.trendSub.textContent = `Last 6 months · ending ${monthWords(mIdx)}`;
}

/* ------------------------------------------- SVG Donut + Category breakdown */
function renderDonut(rows, monthTotal) {
  if (!els.donutBox) return;
  if (!rows.length || monthTotal <= 0 || typeof document.createElementNS !== 'function') {
    els.donutBox.hidden = true;
    els.donutBox.innerHTML = '';
    return;
  }
  els.donutBox.hidden = false;
  els.donutBox.innerHTML = '';
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('class', 'donut-svg');

  const r = 44;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  for (const item of rows) {
    const cat = CATEGORIES[item.i];
    const frac = item.v / monthTotal;
    const seg = frac * circ;
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '60');
    circle.setAttribute('cy', '60');
    circle.setAttribute('r', String(r));
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke', `var(--series-${(item.i % 8) + 1})`);
    circle.setAttribute('stroke-width', '15');
    circle.setAttribute('stroke-dasharray', `${Math.max(1, seg - 1.5)} ${circ}`);
    circle.setAttribute('stroke-dashoffset', String(-offset));
    circle.setAttribute('transform', 'rotate(-90 60 60)');
    svg.appendChild(circle);
    offset += seg;
  }

  const topShare = Math.round((rows[0].v / monthTotal) * 100);
  const t1 = document.createElementNS(ns, 'text');
  t1.setAttribute('x', '60');
  t1.setAttribute('y', '57');
  t1.setAttribute('text-anchor', 'middle');
  t1.setAttribute('fill', 'currentColor');
  t1.setAttribute('font-size', '16');
  t1.setAttribute('font-weight', '700');
  t1.textContent = `${topShare}%`;

  const t2 = document.createElementNS(ns, 'text');
  t2.setAttribute('x', '60');
  t2.setAttribute('y', '72');
  t2.setAttribute('text-anchor', 'middle');
  t2.setAttribute('fill', 'currentColor');
  t2.setAttribute('opacity', '0.68');
  t2.setAttribute('font-size', '9.5');
  t2.textContent = CATEGORIES[rows[0].i].name.slice(0, 11);

  svg.appendChild(t1);
  svg.appendChild(t2);
  els.donutBox.appendChild(svg);
}

function renderBreakdown(mIdx) {
  const totals = categoryTotals(mIdx);
  const monthTotal = sum(mIdx);
  const rows = totals
    .map((v, i) => ({ v, i }))
    .filter(r => r.v > 0)
    .sort((a, b) => b.v - a.v);

  renderDonut(rows, monthTotal);

  const container = els.breakdownChart;
  container.innerHTML = '';
  container.setAttribute('aria-label', rows.length
    ? 'Ranked bar chart of spending by category. ' + rows.map(r => `${CATEGORIES[r.i].name}: ${moneyFmt.fmt(r.v)}`).join('. ')
    : 'No spending recorded for this month.');

  if (rows.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'bd-empty';
    empty.textContent = 'No spending in ' + monthName(mIdx) + ' yet.';
    container.appendChild(empty);
  } else {
    const max = rows[0].v;
    const list = document.createElement('div');
    list.className = 'breakdown-rows';

    for (const r of rows) {
      const cat = CATEGORIES[r.i];
      const row = document.createElement('div');
      row.className = 'bd-row' + (txCatFilterValue === cat.name ? ' is-active' : '');
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-pressed', String(txCatFilterValue === cat.name));
      row.setAttribute('title', txCatFilterValue === cat.name ? `Clear ${cat.name} filter` : `Filter transactions by ${cat.name}`);
      const toggleCatFilter = () => {
        txCatFilterValue = txCatFilterValue === cat.name ? '' : cat.name;
        els.txCatFilter.value = txCatFilterValue;
        NativeBridge.haptic('light');
        renderBreakdown(mIdx);
        renderList(mIdx);
      };
      row.addEventListener('click', toggleCatFilter);
      row.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCatFilter(); }
      });

      const name = document.createElement('div');
      name.className = 'bd-name';
      const dot = document.createElement('span');
      dot.className = 'swatch';
      dot.style.background = cat.swatch;
      const nm = document.createElement('span');
      nm.textContent = cat.name;
      name.appendChild(dot); name.appendChild(nm);
      row.appendChild(name);

      const track = document.createElement('div');
      track.className = 'bd-track';
      const bar = document.createElement('div');
      bar.className = 'bd-bar';
      bar.style.width = Math.max(2, (r.v / max) * 100) + '%';
      bar.style.background = cat.swatch;
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', `${cat.name}: ${moneyFmt.fmt(r.v)} (${(r.v / monthTotal * 100).toFixed(0)}% of ${moneyFmt.fmt(monthTotal)})`);
      track.appendChild(bar);
      row.appendChild(track);

      const val = document.createElement('div');
      val.className = 'bd-val';
      val.textContent = moneyFmt.fmt(r.v);
      row.appendChild(val);

      const tipInfo = {
        value: moneyFmt.fmt(r.v),
        label: `${cat.name} · ${(r.v / monthTotal * 100).toFixed(0)}% of ${moneyFmt.fmt(monthTotal)}`,
      };
      bar.addEventListener('pointerenter', e => showTooltip(e, null, tipInfo));
      bar.addEventListener('pointermove', e => showTooltip(e, null, tipInfo));
      bar.addEventListener('pointerleave', hideTooltip);
      row.addEventListener('focus', e => showTooltip(e, null, tipInfo));
      row.addEventListener('blur', hideTooltip);

      list.appendChild(row);
    }
    container.appendChild(list);
  }

  els.breakdownTableBody.innerHTML = '';
  if (rows.length) {
    for (const r of rows) {
      const tr = document.createElement('tr');
      const tdName = document.createElement('td');
      tdName.textContent = CATEGORIES[r.i].name;
      const tdVal = document.createElement('td');
      tdVal.className = 'num';
      tdVal.textContent = moneyFmt.fmt(r.v);
      const tdShare = document.createElement('td');
      tdShare.className = 'num';
      tdShare.textContent = (r.v / monthTotal * 100).toFixed(1) + '%';
      tr.appendChild(tdName); tr.appendChild(tdVal); tr.appendChild(tdShare);
      els.breakdownTableBody.appendChild(tr);
    }
  } else {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.setAttribute('colspan', '3');
    td.textContent = 'No spending in ' + monthName(mIdx) + ' yet.';
    tr.appendChild(td);
    els.breakdownTableBody.appendChild(tr);
  }
  els.breakdownSub.textContent = `${monthWords(mIdx)} · ${rows.length || 0} categories`;
}

/* --------------------------------------------------------- spending by day */
function renderDailyStrip(mIdx) {
  const now = nowMonthIndex();
  const lastDom = mIdx === now
    ? Math.min(new Date().getDate(), daysInMonth(mIdx))
    : daysInMonth(mIdx);
  const prevMax = daysInMonth(mIdx - 1);

  const totals = [];
  let max = 0;
  for (let dom = 1; dom <= lastDom; dom++) {
    const v = monthDayTotal(mIdx, dom);
    totals.push(v);
    if (v > max) max = v;
  }

  const container = els.dayChart;
  container.innerHTML = '';
  container.setAttribute('aria-label',
    'Daily spending bars for ' + monthWords(mIdx) + '. ' +
    'Day totals: ' + totals.map((v, i) => `${i + 1}: ${moneyFmt.fmt(v)}`).join(', '));

  const wrap = document.createElement('div');
  wrap.className = 'day-scroll';
  const strip = document.createElement('div');
  strip.className = 'day-strip';

  for (let i = 0; i < totals.length; i++) {
    const v = totals[i];
    const dom = i + 1;
    const isToday = mIdx === now && dom === new Date().getDate();

    const col = document.createElement('div');
    col.className = 'day-col' + (isToday ? ' is-today' : '');
    col.tabIndex = 0;

    const barWrap = document.createElement('div');
    barWrap.className = 'day-bar-wrap';
    const bar = document.createElement('div');
    bar.className = 'day-bar';
    bar.style.height = (v === 0 ? 0 : Math.max(8, (v / max) * 100)) + '%';
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `${fmtDate(monthNameDate(mIdx, dom))}: ${moneyFmt.fmt(v)}`);
    barWrap.appendChild(bar);
    col.appendChild(barWrap);

    const cap = document.createElement('span');
    cap.className = 'day-cap';
    if (dom === 1 || dom % 7 === 0 || dom === lastDom) cap.textContent = String(dom);
    col.appendChild(cap);

    const prevAmt = dom === 1 ? monthDayTotal(mIdx - 1, prevMax) : totals[dom - 2];
    let chg = '—';
    if (v > 0 && prevAmt > 0) {
      const d = (v - prevAmt) / prevAmt * 100;
      chg = d > 0 ? `▲ ${d.toFixed(0)}% vs prev day`
        : d < 0 ? `▼ ${Math.abs(d).toFixed(0)}% vs prev day`
          : 'same as prev day';
    } else if (v > 0 && prevAmt === 0) {
      chg = 'first spend (nothing prev day)';
    } else if (v === 0 && prevAmt > 0) {
      chg = '▼ 100% vs prev day';
    }

    const tipInfo = {
      value: moneyFmt.fmt(v),
      label: `${fmtDate(monthNameDate(mIdx, dom))} · ${chg}`,
    };
    col.addEventListener('pointerenter', e => showTooltip(e, null, tipInfo));
    col.addEventListener('pointermove', e => showTooltip(e, null, tipInfo));
    col.addEventListener('pointerleave', hideTooltip);
    col.addEventListener('focus', e => showTooltip(e, null, tipInfo));
    col.addEventListener('blur', hideTooltip);

    strip.appendChild(col);
  }

  const bl = document.createElement('div');
  bl.className = 'day-baseline';
  wrap.appendChild(strip);
  wrap.appendChild(bl);
  container.appendChild(wrap);
  wrap.scrollLeft = wrap.scrollWidth;

  els.dayTableBody.innerHTML = '';
  for (let i = 0; i < totals.length; i++) {
    const v = totals[i];
    const dom = i + 1;
    const prevAmt = dom === 1 ? monthDayTotal(mIdx - 1, prevMax) : totals[dom - 2];

    const tr = document.createElement('tr');
    const tdD = document.createElement('td');
    tdD.textContent = fmtDate(monthNameDate(mIdx, dom));
    const tdA = document.createElement('td');
    tdA.className = 'num';
    tdA.textContent = moneyFmt.fmt(v);
    const tdC = document.createElement('td');
    tdC.className = 'num';
    if (v > 0 && prevAmt > 0) {
      const d = (v - prevAmt) / prevAmt * 100;
      tdC.textContent = d > 0 ? `▲ ${d.toFixed(0)}%` : d < 0 ? `▼ ${Math.abs(d).toFixed(0)}%` : '—';
      tdC.style.color = d > 0 ? 'var(--danger)' : d < 0 ? 'var(--success)' : 'var(--ink-3)';
    } else if (v > 0 && prevAmt === 0) {
      tdC.textContent = 'new';
      tdC.style.color = 'var(--danger)';
    } else if (v === 0 && prevAmt > 0) {
      tdC.textContent = '▼ 100%';
      tdC.style.color = 'var(--success)';
    } else {
      tdC.textContent = '—';
    }
    tr.appendChild(tdD); tr.appendChild(tdA); tr.appendChild(tdC);
    els.dayTableBody.appendChild(tr);
  }

  let peakSub = 'No spending yet';
  if (max > 0) {
    const peakDom = totals.indexOf(max) + 1;
    peakSub = `Peak: ${fmtDate(monthNameDate(mIdx, peakDom))} · ${moneyFmt.fmt(max)}`;
  }
  els.daySub.textContent = `${monthWords(mIdx)} · up to day ${lastDom} · ${peakSub}`;
}

function renderOverviewMix(mIdx) {
  if (!els.overviewMixBody) return;
  const totals = categoryTotals(mIdx);
  const monthTotal = sum(mIdx);
  const rows = totals
    .map((v, i) => ({ v, i }))
    .filter(r => r.v > 0)
    .sort((a, b) => b.v - a.v)
    .slice(0, 5);

  els.overviewMixBody.innerHTML = '';
  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'split-sub';
    empty.textContent = `No expenses recorded in ${monthName(mIdx)} yet.`;
    els.overviewMixBody.appendChild(empty);
    if (els.overviewMixSub) els.overviewMixSub.textContent = 'Top categories this month';
    return;
  }

  const max = rows[0].v;
  for (const r of rows) {
    const cat = CATEGORIES[r.i];
    const row = document.createElement('div');
    row.className = 'mix-row';

    const name = document.createElement('div');
    name.className = 'mix-name';
    const dot = document.createElement('span');
    dot.className = 'swatch';
    dot.style.background = cat.swatch;
    const lbl = document.createElement('span');
    lbl.textContent = cat.name;
    name.appendChild(dot); name.appendChild(lbl);

    const track = document.createElement('div');
    track.className = 'mix-track';
    const fill = document.createElement('div');
    fill.className = 'mix-fill';
    fill.style.width = `${Math.max(3, (r.v / max) * 100)}%`;
    fill.style.background = cat.swatch;
    track.appendChild(fill);

    const val = document.createElement('div');
    val.className = 'mix-val';
    const pctNum = monthTotal > 0 ? Math.round((r.v / monthTotal) * 100) : 0;
    val.textContent = `${moneyFmt.fmt(r.v)} · ${pctNum}%`;

    row.appendChild(name); row.appendChild(track); row.appendChild(val);
    els.overviewMixBody.appendChild(row);
  }
  if (els.overviewMixSub) {
    els.overviewMixSub.textContent = `${rows.length} leading categor${rows.length === 1 ? 'y' : 'ies'} in ${monthName(mIdx)}`;
  }
}

/* -------------------------- Deep Analytics (Weekday + 50/30/20 + Payments) */
function renderDeepAnalytics(mIdx) {
  const list = monthExpenses(mIdx);

  /* 1. Weekday Heatmap */
  if (els.weekdayHeatmap) {
    els.weekdayHeatmap.innerHTML = '';
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const sums = [0, 0, 0, 0, 0, 0, 0];
    for (const e of list) {
      const [y, m, d] = e.date.split('-').map(Number);
      sums[new Date(y, m - 1, d).getDay()] += e.amount;
    }
    const maxW = Math.max(1, ...sums);
    for (let i = 0; i < 7; i++) {
      const cell = document.createElement('div');
      cell.className = 'wd-cell';
      const lbl = document.createElement('span');
      lbl.className = 'wd-day';
      lbl.textContent = days[i];
      const orb = document.createElement('span');
      orb.className = 'wd-orb';
      const intensity = sums[i] === 0 ? 0.12 : (0.28 + 0.72 * (sums[i] / maxW));
      orb.style.opacity = intensity.toFixed(2);
      orb.style.transform = `scale(${(0.75 + 0.35 * (sums[i] / maxW)).toFixed(2)})`;
      const amt = document.createElement('span');
      amt.className = 'wd-amt';
      amt.textContent = sums[i] > 0 ? moneyFmt.fmt(sums[i]) : '—';
      cell.appendChild(lbl); cell.appendChild(orb); cell.appendChild(amt);
      els.weekdayHeatmap.appendChild(cell);
    }
  }

  /* 2. 50 / 30 / 20 Balance */
  if (els.rule503020Body) {
    els.rule503020Body.innerHTML = '';
    const sp = compute503020(mIdx);
    const items = [
      { label: 'Essential Needs (Target ≤50%)', val: sp.needs, pct: sp.needsPct, color: 'var(--series-1)' },
      { label: 'Discretionary Wants (Target ≤30%)', val: sp.wants, pct: sp.wantsPct, color: 'var(--series-4)' },
      { label: 'Savings & Surplus (Target ≥20%)', val: sp.saved, pct: sp.savedPct, color: 'var(--series-3)' },
    ];
    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'split-row';
      const head = document.createElement('div');
      head.className = 'split-head';
      const nm = document.createElement('span');
      nm.textContent = it.label;
      const vl = document.createElement('span');
      vl.textContent = `${moneyFmt.fmt(it.val)} (${Math.round(it.pct)}%)`;
      head.appendChild(nm); head.appendChild(vl);
      const track = document.createElement('div');
      track.className = 'split-track';
      const fill = document.createElement('div');
      fill.className = 'split-fill';
      fill.style.width = `${Math.max(it.val > 0 ? 3 : 0, it.pct)}%`;
      fill.style.background = it.color;
      track.appendChild(fill);
      row.appendChild(head); row.appendChild(track);
      els.rule503020Body.appendChild(row);
    }
    const hint = document.createElement('p');
    hint.className = 'split-sub';
    hint.textContent = sp.income > 0
      ? `Calculated against ${moneyFmt.fmt(sp.income)} monthly income.`
      : (getBudget() > 0 ? `Calculated against ${moneyFmt.fmt(getBudget())} monthly budget.` : 'Log income or set a budget for benchmark percentages.');
    els.rule503020Body.appendChild(hint);
  }

  /* 3. Payment Methods */
  if (els.paymentMethodBody) {
    els.paymentMethodBody.innerHTML = '';
    const map = new Map();
    let total = 0;
    for (const e of list) {
      const m = e.payMethod || 'UPI / Card';
      map.set(m, (map.get(m) || 0) + e.amount);
      total += e.amount;
    }
    if (total === 0) {
      const p = document.createElement('p');
      p.className = 'split-sub';
      p.textContent = 'No payment channel activity recorded this month.';
      els.paymentMethodBody.appendChild(p);
    } else {
      const entries = [...map.entries()].sort((a, b) => b[1] - a[1]);
      entries.forEach(([method, amt], idx) => {
        const share = (amt / total) * 100;
        const row = document.createElement('div');
        row.className = 'split-row';
        const head = document.createElement('div');
        head.className = 'split-head';
        const nm = document.createElement('span');
        nm.textContent = method;
        const vl = document.createElement('span');
        vl.textContent = `${moneyFmt.fmt(amt)} · ${Math.round(share)}%`;
        head.appendChild(nm); head.appendChild(vl);
        const track = document.createElement('div');
        track.className = 'split-track';
        const fill = document.createElement('div');
        fill.className = 'split-fill';
        fill.style.width = `${Math.max(3, share)}%`;
        fill.style.background = `var(--series-${(idx % 8) + 1})`;
        track.appendChild(fill);
        row.appendChild(head); row.appendChild(track);
        els.paymentMethodBody.appendChild(row);
      });
    }
  }
}

/* --------------------- Category Guardrails, Goals & Recurring Subscriptions */
function renderGoalsAndBudgets(mIdx) {
  const curCats = categoryTotals(mIdx);

  /* 1. Category Sub-Budgets */
  if (els.catBudgetsList) {
    els.catBudgetsList.innerHTML = '';
    let configuredCount = 0;
    CATEGORIES.forEach((cat, idx) => {
      const cap = Number(prefs.catBudgets && prefs.catBudgets[cat.name]) || 0;
      const spent = curCats[idx];
      if (cap <= 0 && spent <= 0) return;
      if (cap > 0) configuredCount++;

      const box = document.createElement('div');
      box.className = 'cb-item';
      const top = document.createElement('div');
      top.className = 'cb-top';

      const nm = document.createElement('span');
      nm.className = 'cb-name';
      const dot = document.createElement('span');
      dot.className = 'swatch';
      dot.style.background = cat.swatch;
      const txt = document.createElement('span');
      txt.textContent = cat.name;
      nm.appendChild(dot); nm.appendChild(txt);

      const meta = document.createElement('span');
      meta.className = 'cb-meta';
      meta.textContent = cap > 0
        ? `${moneyFmt.fmt(spent)} / ${moneyFmt.fmt(cap)} (${Math.round((spent / cap) * 100)}%)`
        : `${moneyFmt.fmt(spent)} · No cap`;
      top.appendChild(nm); top.appendChild(meta);
      box.appendChild(top);

      if (cap > 0) {
        const track = document.createElement('div');
        track.className = 'split-track';
        const fill = document.createElement('div');
        fill.className = 'split-fill';
        const ratio = (spent / cap) * 100;
        fill.style.width = `${Math.min(100, Math.max(spent > 0 ? 3 : 0, ratio))}%`;
        fill.style.background = spent > cap ? 'var(--danger)' : ratio >= 85 ? '#d97706' : 'var(--success)';
        track.appendChild(fill);
        box.appendChild(track);
      }
      els.catBudgetsList.appendChild(box);
    });
    if (!els.catBudgetsList.children.length) {
      const p = document.createElement('p');
      p.className = 'split-sub';
      p.textContent = 'Tap “Configure caps” to set monthly guardrails for Food, Shopping, Transport, and more.';
      els.catBudgetsList.appendChild(p);
    }
    if (els.catBudgetsSub) {
      els.catBudgetsSub.textContent = configuredCount > 0 ? `${configuredCount} active category cap${configuredCount === 1 ? '' : 's'}` : 'Optional per-category limits';
    }
  }

  /* 2. Savings Goals */
  if (els.goalsList) {
    els.goalsList.innerHTML = '';
    if (!goals.length) {
      const p = document.createElement('p');
      p.className = 'split-sub';
      p.textContent = 'No savings goals yet. Create an Emergency Fund, Gadget, or Travel target!';
      els.goalsList.appendChild(p);
    } else {
      for (const g of goals) {
        const pctDone = Math.min(100, Math.round((g.saved / g.target) * 100));
        const box = document.createElement('div');
        box.className = 'goal-item';

        const top = document.createElement('div');
        top.className = 'goal-top';
        const nm = document.createElement('span');
        nm.className = 'goal-name';
        nm.textContent = g.name;
        const meta = document.createElement('span');
        meta.className = 'goal-meta';
        meta.textContent = `${moneyFmt.fmt(g.saved)} / ${moneyFmt.fmt(g.target)} (${pctDone}%)`;
        top.appendChild(nm); top.appendChild(meta);

        const track = document.createElement('div');
        track.className = 'split-track';
        const fill = document.createElement('div');
        fill.className = 'split-fill';
        fill.style.width = `${Math.max(g.saved > 0 ? 3 : 0, pctDone)}%`;
        fill.style.background = pctDone >= 100 ? 'var(--success)' : 'var(--accent)';
        track.appendChild(fill);

        const acts = document.createElement('div');
        acts.className = 'goal-actions';
        const addFund = document.createElement('button');
        addFund.type = 'button';
        addFund.className = 'ghost-btn btn-sm';
        addFund.textContent = '＋ Add funds';
        addFund.addEventListener('click', () => {
          const raw = prompt(`Add contribution to "${g.name}" (${moneyFmt.symbol()}):`, '500');
          const val = evalMathExpr(raw) || parseFloat(raw || '');
          if (Number.isFinite(val) && val > 0) {
            g.saved = Math.round((g.saved + val) * 100) / 100;
            saveGoals();
            NativeBridge.haptic('success');
            renderAll();
            toast(`Added ${moneyFmt.fmt(val)} to ${g.name}!`);
          }
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'ghost-btn btn-sm danger';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', () => {
          goals = goals.filter(x => x.id !== g.id);
          saveGoals();
          renderAll();
        });

        acts.appendChild(addFund);
        if (g.deadline) {
          const dl = document.createElement('span');
          dl.className = 'split-sub';
          dl.style.marginLeft = 'auto';
          dl.textContent = `Target: ${fmtDate(g.deadline)}`;
          acts.appendChild(dl);
        }
        acts.appendChild(delBtn);

        box.appendChild(top); box.appendChild(track); box.appendChild(acts);
        els.goalsList.appendChild(box);
      }
    }
    if (els.goalsSub) {
      const totSaved = goals.reduce((s, g) => s + g.saved, 0);
      els.goalsSub.textContent = goals.length ? `${goals.length} goal${goals.length === 1 ? '' : 's'} · ${moneyFmt.fmt(totSaved)} saved` : 'Targets & wishlists';
    }
  }

  /* 3. Recurring Subscriptions & Upcoming Strip */
  const mKey = String(mIdx);
  const todayDom = new Date().getDate();
  const isCurr = mIdx === nowMonthIndex();
  let fixedMonthlyBurn = 0;
  const upcoming = [];

  if (els.recurringList) els.recurringList.innerHTML = '';
  for (const r of recurringBills) {
    const monthlyEq = r.cycle === 'yearly' ? r.amount / 12 : r.amount;
    fixedMonthlyBurn += monthlyEq;
    const paid = Array.isArray(r.paidMonths) && r.paidMonths.includes(mKey);
    const daysUntil = Number(r.dueDay) - todayDom;
    if (isCurr && !paid && daysUntil >= -2 && daysUntil <= 7) {
      upcoming.push({ bill: r, daysUntil });
    }

    if (els.recurringList) {
      const box = document.createElement('div');
      box.className = 'rec-item';
      const top = document.createElement('div');
      top.className = 'rec-top';
      const nm = document.createElement('span');
      nm.className = 'rec-name';
      nm.textContent = r.name;
      const amt = document.createElement('span');
      amt.className = 'rec-meta';
      amt.textContent = `${moneyFmt.fmt(r.amount)}/${r.cycle === 'yearly' ? 'yr' : 'mo'}`;
      top.appendChild(nm); top.appendChild(amt);

      const sub = document.createElement('div');
      sub.className = 'split-sub';
      sub.textContent = `${r.category} · Due day ${r.dueDay} · ${paid ? '✓ Paid this month' : 'Pending'}`;

      const acts = document.createElement('div');
      acts.className = 'rec-actions';
      const payBtn = document.createElement('button');
      payBtn.type = 'button';
      payBtn.className = paid ? 'ghost-btn btn-sm' : 'primary-btn btn-sm';
      payBtn.textContent = paid ? '✓ Logged' : 'Log Paid';
      payBtn.disabled = paid;
      payBtn.addEventListener('click', () => {
        if (!Array.isArray(r.paidMonths)) r.paidMonths = [];
        if (!r.paidMonths.includes(mKey)) r.paidMonths.push(mKey);
        const dom = Math.min(daysInMonth(mIdx), Math.max(1, Number(r.dueDay) || 1));
        expenses.push({
          id: Date.now(),
          amount: r.amount,
          category: r.category || 'Bills & Utilities',
          date: isCurr ? todayISO() : monthNameDate(mIdx, dom),
          note: `${r.name} (Recurring)`,
          type: 'expense',
          payMethod: 'UPI',
          intent: inferIntent(r.category, r.name),
        });
        saveRecurring();
        saveExpenses();
        NativeBridge.haptic('success');
        renderAll();
        toast(`Logged ${r.name} (${moneyFmt.fmt(r.amount)})`);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'ghost-btn btn-sm danger';
      delBtn.textContent = 'Remove';
      delBtn.addEventListener('click', () => {
        recurringBills = recurringBills.filter(x => x.id !== r.id);
        saveRecurring();
        renderAll();
      });

      acts.appendChild(payBtn); acts.appendChild(delBtn);
      box.appendChild(top); box.appendChild(sub); box.appendChild(acts);
      els.recurringList.appendChild(box);
    }
  }

  if (els.recurringList && !recurringBills.length) {
    const p = document.createElement('p');
    p.className = 'split-sub';
    p.textContent = 'Track fixed bills (Rent, Wi-Fi, Netflix, Gym) for due-date alerts and 1-tap logging.';
    els.recurringList.appendChild(p);
  }
  if (els.recurringSub) {
    els.recurringSub.textContent = recurringBills.length
      ? `${recurringBills.length} active · Fixed burn ${moneyFmt.fmt(fixedMonthlyBurn)}/month`
      : 'Track fixed monthly commitments';
  }

  if (els.upcomingBillsStrip && els.upcomingStripContent) {
    if (upcoming.length > 0) {
      els.upcomingBillsStrip.hidden = false;
      els.upcomingStripContent.innerHTML = '';
      const lbl = document.createElement('strong');
      lbl.textContent = `Upcoming bills (${upcoming.length}):`;
      const row = document.createElement('div');
      row.className = 'upcoming-items';
      for (const u of upcoming) {
        const chip = document.createElement('span');
        chip.className = 'upcoming-tag';
        const when = u.daysUntil === 0 ? 'Due today' : (u.daysUntil < 0 ? 'Overdue' : `In ${u.daysUntil}d`);
        chip.textContent = `${u.bill.name} · ${moneyFmt.fmt(u.bill.amount)} (${when})`;
        row.appendChild(chip);
      }
      els.upcomingStripContent.appendChild(lbl);
      els.upcomingStripContent.appendChild(row);
    } else {
      els.upcomingBillsStrip.hidden = true;
    }
  }
}

/* --------------------- Intelligent Financial Advisor & What-If Simulator */
function answerFinancialQuery(rawQ) {
  const q = String(rawQ || '').trim();
  const ql = q.toLowerCase();
  const mIdx = selectedMonth;
  const spent = sum(mIdx);
  const inc = sumIncome(mIdx);
  const budget = getBudget();
  const { projected, dailyRate } = computeVelocityForecast(mIdx);
  const split = compute503020(mIdx);
  const curCats = categoryTotals(mIdx);
  const prevCats = categoryTotals(mIdx - 1);
  const dim = daysInMonth(mIdx);
  const isCurr = mIdx === nowMonthIndex();
  const elapsed = isCurr ? Math.min(new Date().getDate(), dim) : dim;
  const daysLeft = Math.max(0, dim - elapsed);

  /* 1. Affordability Check (detects number + afford/buy/spend) */
  const numMatch = ql.replace(/,/g, '').match(/(\d+(\.\d+)?)/);
  if (/\b(afford|buy|purchase|worth|ok to spend)\b/.test(ql) && numMatch && !/50\s*\/?\s*30/.test(ql)) {
    const cost = parseFloat(numMatch[1]);
    const cap = budget > 0 ? budget : (inc > 0 ? inc * 0.8 : 0);
    if (cap <= 0) {
      return {
        title: `Affordability Check: ${moneyFmt.fmt(cost)}`,
        body: `You haven't set a monthly budget or logged income yet. Compared to your current ${monthName(mIdx)} spend (${moneyFmt.fmt(spent)}), this purchase adds ${spent > 0 ? Math.round((cost / spent) * 100) : 100}% to your month. Set a budget for exact daily safe-to-spend impact!`
      };
    }
    const afterRemaining = cap - (spent + cost);
    const newDaily = daysLeft > 0 ? Math.max(0, afterRemaining / daysLeft) : afterRemaining;
    if (afterRemaining < 0) {
      return {
        title: `Caution — Exceeds Target by ${moneyFmt.fmt(Math.abs(afterRemaining))}`,
        body: `Buying ${moneyFmt.fmt(cost)} today pushes your ${monthName(mIdx)} total to ${moneyFmt.fmt(spent + cost)}, crossing your ${moneyFmt.fmt(cap)} guardrail. Delaying until next month or trimming Wants first is recommended.`
      };
    }
    return {
      title: `Yes — Fits Within Guardrail`,
      body: `After spending ${moneyFmt.fmt(cost)}, you will still have ${moneyFmt.fmt(afterRemaining)} left for ${monthName(mIdx)} (${daysLeft > 0 ? `new safe daily allowance: ${moneyFmt.fmt(newDaily)}/day over ${daysLeft} days` : 'end of month'}).`
    };
  }

  /* 2. Specific Category Lookup / Comparison */
  for (let i = 0; i < CATEGORIES.length; i++) {
    const cName = CATEGORIES[i].name;
    if (ql.includes(cName.toLowerCase().split(' ')[0])) {
      const cur = curCats[i];
      const prev = prevCats[i];
      const delta = prev > 0 ? `${cur >= prev ? 'up' : 'down'} ${Math.round(Math.abs(((cur - prev) / prev) * 100))}% vs ${monthName(mIdx - 1)} (${moneyFmt.fmt(prev)})` : `no spend recorded in ${monthName(mIdx - 1)}`;
      const cap = Number(prefs.catBudgets && prefs.catBudgets[cName]) || 0;
      return {
        title: `${cName} Deep-Dive (${monthWords(mIdx)})`,
        body: `Spent ${moneyFmt.fmt(cur)} (${spent > 0 ? Math.round((cur / spent) * 100) : 0}% of total spend), ${delta}.${cap > 0 ? ` Category guardrail: ${moneyFmt.fmt(cur)} of ${moneyFmt.fmt(cap)}.` : ''}`
      };
    }
  }

  /* 3. 50/30/20 Balance Check */
  if (/50|needs|wants|balance|ratio/.test(ql)) {
    return {
      title: `50 / 30 / 20 Allocation Audit`,
      body: `Needs: ${moneyFmt.fmt(split.needs)} (${Math.round(split.needsPct)}%) · Wants: ${moneyFmt.fmt(split.wants)} (${Math.round(split.wantsPct)}%) · Savings/Surplus: ${moneyFmt.fmt(split.saved)} (${Math.round(split.savedPct)}%). ${split.wants > split.needs ? 'Your discretionary Wants currently exceed Essential Needs — trimming Wants by 20% unlocks immediate savings.' : 'Your Essential Needs vs Discretionary Wants balance looks disciplined.'}`
    };
  }

  /* 4. Money Leaks & Optimization */
  if (/leak|cut|save|reduce|spike|waste/.test(ql)) {
    let topIdx = 0;
    for (let i = 1; i < curCats.length; i++) if (curCats[i] > curCats[topIdx]) topIdx = i;
    const recBurn = recurringBills.reduce((s, r) => s + (r.cycle === 'yearly' ? r.amount / 12 : r.amount), 0);
    return {
      title: `Top Optimization Opportunities`,
      body: `1) Top category is ${CATEGORIES[topIdx].name} at ${moneyFmt.fmt(curCats[topIdx])}. 2) Discretionary "Wants" total ${moneyFmt.fmt(split.wants)} — a 20% trim saves ${moneyFmt.fmt(split.wants * 0.2 * 12)}/year. ${recBurn > 0 ? `3) Fixed subscriptions burn ${moneyFmt.fmt(recBurn)}/month (${moneyFmt.fmt(recBurn * 12)}/yr).` : ''}`
    };
  }

  /* 5. Forecast */
  if (/forecast|pace|end|project/.test(ql)) {
    return {
      title: `Velocity Forecast for ${monthWords(mIdx)}`,
      body: `At your blended burn rate of ${moneyFmt.fmt(dailyRate)}/day, ${monthName(mIdx)} is projected to close at ${moneyFmt.fmt(projected)}.${budget > 0 ? (projected > budget ? ` That is ${moneyFmt.fmt(projected - budget)} over your ${moneyFmt.fmt(budget)} budget.` : ` That finishes ${moneyFmt.fmt(budget - projected)} safely under your ${moneyFmt.fmt(budget)} budget!`) : ''}`
    };
  }

  /* Default: Executive Month Briefing */
  const hs = computeHealthScore(mIdx, spent);
  return {
    title: `Month summary · ${monthWords(mIdx)}`,
    body: `Spent ${moneyFmt.fmt(spent)} across ${monthExpenses(mIdx).length} expense(s)${inc > 0 ? ` against ${moneyFmt.fmt(inc)} income (Net: ${signedMoney(inc - spent)})` : ''}. Projected close: ${moneyFmt.fmt(projected)}.${hs ? ` Financial Health Score: ${hs.score}/100 (${hs.label}).` : ''}`
  };
}

function appendAdvisorMessage(role, title, body) {
  if (!els.advisorFeed) return;
  const div = document.createElement('div');
  div.className = 'adv-msg' + (role === 'user' ? ' is-user' : '');
  if (role === 'user') {
    div.textContent = body;
  } else {
    const t = document.createElement('div');
    t.className = 'adv-msg-title';
    t.textContent = title;
    const b = document.createElement('div');
    b.textContent = body;
    div.appendChild(t);
    div.appendChild(b);
  }
  els.advisorFeed.appendChild(div);
  els.advisorFeed.scrollTop = els.advisorFeed.scrollHeight;
}

function askAdvisor(query) {
  if (!query || !query.trim()) return;
  appendAdvisorMessage('user', '', query.trim());
  const ans = answerFinancialQuery(query);
  appendAdvisorMessage('assistant', ans.title, ans.body);
  NativeBridge.haptic('light');
}

function renderSimulator(mIdx) {
  if (!els.simResults || !els.simRange || !els.simTargetSelect) return;
  const pctCut = Number(els.simRange.value) || 20;
  if (els.simPctLabel) els.simPctLabel.textContent = `${pctCut}%`;
  const target = els.simTargetSelect.value || 'wants';
  const split = compute503020(mIdx);
  const curCats = categoryTotals(mIdx);
  const topVal = Math.max(0, ...curCats);
  const basePool = target === 'wants' ? split.wants : (target === 'top' ? topVal : sum(mIdx));
  const monthlyGain = (basePool * pctCut) / 100;
  const yearlyGain = monthlyGain * 12;
  /* 5-year monthly compounding at 8% p.a. */
  const r = 0.08 / 12;
  const fiveYr = monthlyGain > 0 ? monthlyGain * ((Math.pow(1 + r, 60) - 1) / r) : 0;

  els.simResults.innerHTML = '';
  const cards = [
    { lbl: 'Monthly Freed Cash', val: moneyFmt.fmt(monthlyGain) },
    { lbl: '1-Year Direct Savings', val: moneyFmt.fmt(yearlyGain) },
    { lbl: '5-Year Invested (@8%)', val: moneyFmt.fmt(fiveYr) },
    { lbl: 'Base Pool Trimmed', val: moneyFmt.fmt(basePool) },
  ];
  for (const c of cards) {
    const box = document.createElement('div');
    box.className = 'sim-stat';
    const l = document.createElement('div');
    l.className = 'sim-stat-lbl';
    l.textContent = c.lbl;
    const v = document.createElement('div');
    v.className = 'sim-stat-val';
    v.textContent = c.val;
    box.appendChild(l); box.appendChild(v);
    els.simResults.appendChild(box);
  }
}

/* ----------------------------------------------------- Theme Studio Gallery */
function renderThemeGallery() {
  if (!els.themeGalleryGrid) return;
  els.themeGalleryGrid.innerHTML = '';
  const isDark = document.documentElement.getAttribute('data-mode') === 'dark';

  for (const t of THEME_CATALOG) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'theme-swatch-card' + (prefs.flavor === t.id ? ' is-selected' : '');
    btn.addEventListener('click', () => {
      applyFlavor(t.id);
      NativeBridge.haptic('medium');
      renderThemeGallery();
    });

    const prevBg = (t.locked || isDark) ? t.bgD : t.bgL;
    const prevLight = isHexLight(prevBg);

    const prev = document.createElement('div');
    prev.className = 'ts-preview';
    prev.style.background = prevBg;

    const dots = document.createElement('div');
    dots.className = 'ts-dots';
    [t.c1, t.c2, t.c3].forEach(col => {
      const d = document.createElement('span');
      d.className = 'ts-dot';
      d.style.background = col;
      dots.appendChild(d);
    });

    const tier = document.createElement('span');
    tier.className = 'ts-tier';
    tier.textContent = t.locked ? t.locked : t.tier;
    tier.style.background = prevLight ? 'rgba(15, 23, 42, 0.09)' : 'rgba(255, 255, 255, 0.14)';
    tier.style.color = prevLight ? '#1f2937' : '#f3f4f6';
    prev.appendChild(dots);
    prev.appendChild(tier);

    const meta = document.createElement('div');
    meta.className = 'ts-meta';
    const nm = document.createElement('span');
    nm.className = 'ts-name';
    nm.textContent = t.name;
    const ds = document.createElement('span');
    ds.className = 'ts-desc';
    ds.textContent = t.desc;
    meta.appendChild(nm);
    meta.appendChild(ds);

    btn.appendChild(prev);
    btn.appendChild(meta);
    els.themeGalleryGrid.appendChild(btn);
  }
}

/* ----------------------------------------------------- Quick-Add Chips */
const DEFAULT_QUICK_CHIPS = [
  { iconKey: 'coffee',    note: 'Coffee',    category: 'Food',              amount: 0 },
  { iconKey: 'meal',      note: 'Lunch',     category: 'Food',              amount: 0 },
  { iconKey: 'transit',   note: 'Cab ride',  category: 'Transport',         amount: 0 },
  { iconKey: 'groceries', note: 'Groceries', category: 'Food',              amount: 0 },
  { iconKey: 'utility',   note: 'Utility',   category: 'Bills & Utilities', amount: 0 },
];

function renderQuickAddChips() {
  const row = $('quickAddRow');
  if (!row) return;
  row.innerHTML = '';
  const lbl = document.createElement('span');
  lbl.className = 'quick-add-label';
  lbl.textContent = 'Quick add';
  row.appendChild(lbl);

  const allChips = [...DEFAULT_QUICK_CHIPS, ...(prefs.customChips || [])];
  allChips.forEach((c, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quick-chip';
    const ico = makeSvgIcon(ICONS[c.iconKey] || ICONS.custom, 13);
    if (ico) btn.appendChild(ico);
    const txt = document.createElement('span');
    txt.textContent = `${c.note}${c.amount > 0 ? ' · ' + moneyFmt.fmt(c.amount) : ''}`;
    btn.appendChild(txt);
    btn.addEventListener('click', () => {
      NativeBridge.haptic('light');
      openAddDialog({ note: c.note, category: c.category, amount: c.amount || '' });
    });
    if (idx >= DEFAULT_QUICK_CHIPS.length) {
      btn.title = 'Right-click or long-press to remove preset';
      btn.addEventListener('contextmenu', e => {
        e.preventDefault();
        prefs.customChips.splice(idx - DEFAULT_QUICK_CHIPS.length, 1);
        savePrefs();
        renderQuickAddChips();
      });
    }
    row.appendChild(btn);
  });
}

/* ---------------------------------------------------------- transaction list */
function renderList(mIdx) {
  const monthAll = monthAllRecords(mIdx);
  if (els.ledgerCountBadge) els.ledgerCountBadge.textContent = String(monthAll.length);

  const sorted = [...monthAll].sort((a, b) => {
    if (txSortValue === 'oldest') return a.date === b.date ? a.id - b.id : (a.date < b.date ? -1 : 1);
    if (txSortValue === 'highest') return b.amount - a.amount;
    if (txSortValue === 'lowest') return a.amount - b.amount;
    return b.date === a.date ? b.id - a.id : (b.date < a.date ? -1 : 1);
  });

  const q = txSearchQuery.trim().toLowerCase();
  const catFilter = txCatFilterValue;
  const typeFilter = txTypeFilterValue;

  const list = sorted.filter(e => {
    const inc = isIncomeRecord(e);
    const intent = inc ? 'Income' : inferIntent(e.category, e.note, e.intent);
    if (catFilter && e.category !== catFilter) return false;
    if (typeFilter === 'expense' && inc) return false;
    if (typeFilter === 'income' && !inc) return false;
    if ((typeFilter === 'Need' || typeFilter === 'Want') && intent !== typeFilter) return false;
    if (!q) return true;
    return (
      e.category.toLowerCase().includes(q) ||
      (e.note || '').toLowerCase().includes(q) ||
      (e.payMethod || '').toLowerCase().includes(q) ||
      intent.toLowerCase().includes(q) ||
      e.date.includes(q) ||
      fmtDate(e.date).toLowerCase().includes(q) ||
      String(e.amount).includes(q) ||
      moneyFmt.fmt(e.amount).toLowerCase().includes(q)
    );
  });

  els.listSub.textContent = monthWords(mIdx);
  els.txToolbar.hidden = monthAll.length === 0;
  const hasFilters = !!(q || catFilter || typeFilter);
  if (els.clearFilterBtn) els.clearFilterBtn.hidden = !hasFilters;
  if (monthAll.length > 0) {
    const shownTotal = list.reduce((s, e) => s + (isIncomeRecord(e) ? 0 : e.amount), 0);
    els.txFilterSummary.textContent = hasFilters
      ? `Showing ${list.length} of ${monthAll.length} · ${moneyFmt.fmt(shownTotal)}`
      : `${monthAll.length} item${monthAll.length === 1 ? '' : 's'} · ${moneyFmt.fmt(shownTotal)}`;
  }

  const hasAny = expenses.length > 0;
  els.emptyList.hidden = list.length > 0;
  els.listWrap.hidden = list.length === 0;
  if (monthAll.length > 0 && list.length === 0) {
    els.emptyList.querySelector('.empty-title').textContent = 'No matching transactions';
    els.emptyList.querySelector('.empty-sub').textContent = 'Try clearing your search or filters.';
    els.emptyList.querySelector('#sampleBtn').hidden = true;
    els.emptyList.querySelector('#emptyAdd').style.display = 'none';
  } else if (hasAny && monthAll.length === 0) {
    els.emptyList.querySelector('.empty-title').textContent = 'Nothing here yet';
    els.emptyList.querySelector('.empty-sub').textContent = 'No records for ' + monthWords(mIdx) + '.';
    els.emptyList.querySelector('#sampleBtn').hidden = true;
    els.emptyList.querySelector('#emptyAdd').style.display = '';
  } else if (!hasAny) {
    els.emptyList.querySelector('.empty-title').textContent = `Welcome, ${getOwnerName()}`;
    els.emptyList.querySelector('.empty-sub').textContent = 'Record your first expense — or load sample data to explore smart insights.';
    els.emptyList.querySelector('#sampleBtn').hidden = false;
    els.emptyList.querySelector('#emptyAdd').style.display = '';
  }

  els.txBody.innerHTML = '';
  for (const e of list) {
    const inc = isIncomeRecord(e);
    const tr = document.createElement('tr');

    const tdD = document.createElement('td');
    tdD.className = 'tx-date';
    tdD.textContent = fmtDate(e.date);

    const tdC = document.createElement('td');
    tdC.className = 'tx-cat';
    const dot = document.createElement('span');
    dot.className = 'swatch';
    dot.style.background = inc ? 'var(--success)' : CATEGORIES[categoryIndex[e.category] ?? CATEGORIES.length - 1].swatch;
    dot.style.width = '10px'; dot.style.height = '10px';
    const cn = document.createElement('span');
    cn.textContent = e.category;
    tdC.appendChild(dot); tdC.appendChild(cn);

    const tdN = document.createElement('td');
    tdN.className = 'tx-note';
    const noteText = document.createElement('span');
    noteText.textContent = e.note || '—';
    if (!e.note) noteText.style.color = 'var(--ink-3)';
    tdN.appendChild(noteText);

    const badges = document.createElement('span');
    badges.className = 'tx-badges';
    if (inc) {
      const p = document.createElement('span');
      p.className = 'tx-pill is-income';
      p.textContent = 'Income';
      badges.appendChild(p);
    } else {
      const intent = inferIntent(e.category, e.note, e.intent);
      const ip = document.createElement('span');
      ip.className = 'tx-pill ' + (intent === 'Need' ? 'is-need' : 'is-want');
      ip.textContent = intent;
      badges.appendChild(ip);
      if (e.payMethod) {
        const mp = document.createElement('span');
        mp.className = 'tx-pill';
        mp.textContent = e.payMethod;
        badges.appendChild(mp);
      }
    }
    tdN.appendChild(badges);

    const tdA = document.createElement('td');
    tdA.className = 'num tx-amount' + (inc ? ' is-income' : '');
    tdA.textContent = (inc ? '+' : '') + moneyFmt.fmt(e.amount);

    const tdX = document.createElement('td');
    tdX.className = 'act tx-actions';

    const edit = document.createElement('button');
    edit.className = 'icon-edit';
    edit.type = 'button';
    const editSvg = makeSvgIcon(ICONS.edit, 15);
    if (editSvg) edit.appendChild(editSvg); else edit.textContent = 'Edit';
    edit.setAttribute('aria-label', `Edit ${moneyFmt.fmt(e.amount)} ${e.category} on ${fmtDate(e.date)}`);
    edit.addEventListener('click', () => openEditDialog(e.id));

    const del = document.createElement('button');
    del.className = 'icon-del';
    del.type = 'button';
    const delSvg = makeSvgIcon(ICONS.trash, 15);
    if (delSvg) del.appendChild(delSvg); else del.textContent = 'Del';
    del.setAttribute('aria-label', `Delete ${moneyFmt.fmt(e.amount)} ${e.category} on ${fmtDate(e.date)}`);
    del.addEventListener('click', () => deleteExpense(e.id));

    tdX.appendChild(edit);
    tdX.appendChild(del);

    tr.appendChild(tdD); tr.appendChild(tdC); tr.appendChild(tdN); tr.appendChild(tdA); tr.appendChild(tdX);
    els.txBody.appendChild(tr);
  }
}

function deleteExpense(id) {
  const removed = expenses.find(e => e.id === id);
  if (!removed) return;
  expenses = expenses.filter(e => e.id !== id);
  saveExpenses();
  NativeBridge.haptic('warning');
  renderAll();
  toast(isIncomeRecord(removed) ? 'Income deleted.' : 'Expense deleted.', () => {
    expenses.push(removed);
    saveExpenses();
    renderAll();
  });
}

/* ----------------------------------------------------------------- dialogs */
function populateDialogCategories(txType) {
  if (!els.fCategory) return;
  const prev = els.fCategory.value;
  els.fCategory.innerHTML = '';
  const items = txType === 'income' ? INCOME_CATEGORIES : CATEGORIES.map(c => c.name);
  for (const name of items) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    els.fCategory.appendChild(opt);
  }
  if (items.includes(prev)) els.fCategory.value = prev;
}

function setDialogTxType(txType) {
  dialogTxType = txType === 'income' ? 'income' : 'expense';
  if (els.typeExpenseBtn) els.typeExpenseBtn.classList.toggle('is-active', dialogTxType === 'expense');
  if (els.typeIncomeBtn) els.typeIncomeBtn.classList.toggle('is-active', dialogTxType === 'income');
  if (els.expenseMetaRow) els.expenseMetaRow.hidden = dialogTxType === 'income';
  populateDialogCategories(dialogTxType);
  if (editingId === null) {
    els.dlgTitle.textContent = dialogTxType === 'income' ? 'Log income' : 'Add expense';
    els.saveBtn.textContent = dialogTxType === 'income' ? 'Save income' : 'Save expense';
  }
}

function updateCategorySuggestion() {
  const sug = suggestCategory(els.fNote.value, dialogTxType);
  if (!sug) {
    els.catSuggest.hidden = true;
    els.catSuggest.textContent = '';
    return;
  }
  if (editingId === null && !userPickedCategory) {
    els.fCategory.value = sug;
    els.catSuggest.textContent = `Smart category: ${sug}`;
    els.catSuggest.hidden = false;
  } else if (els.fCategory.value !== sug) {
    els.catSuggest.textContent = `Suggested: ${sug}`;
    els.catSuggest.hidden = false;
  } else {
    els.catSuggest.hidden = true;
    els.catSuggest.textContent = '';
  }
}

function defaultDateForSelectedMonth() {
  const now = nowMonthIndex();
  if (selectedMonth >= now) return todayISO();
  return monthNameDate(selectedMonth, daysInMonth(selectedMonth));
}

function openAddDialog(preset) {
  editingId = null;
  const txType = (preset && preset.type === 'income') ? 'income' : 'expense';
  setDialogTxType(txType);
  const hasPreset = preset && typeof preset.note === 'string';
  userPickedCategory = !!(hasPreset && preset.category);
  els.fAmount.value = (preset && preset.amount) ? String(preset.amount) : '';
  els.fNote.value = hasPreset ? preset.note : '';
  els.fDate.value = defaultDateForSelectedMonth();
  els.fDate.max = todayISO();
  if (els.fPayMethod) els.fPayMethod.value = 'UPI';
  if (els.fIntent) els.fIntent.value = 'auto';
  if (els.calcBar) els.calcBar.hidden = true;
  if (els.calcExprInput) els.calcExprInput.value = '';
  els.fCategory.value = (hasPreset && preset.category) ? preset.category : (txType === 'income' ? INCOME_CATEGORIES[0] : 'Food');
  els.catSuggest.hidden = true;
  if (hasPreset && preset.category) {
    els.catSuggest.textContent = `Preset: ${preset.category}`;
    els.catSuggest.hidden = false;
  }
  els.formError.hidden = true;
  els.dlg.showModal();
  els.fAmount.focus();
}

function openEditDialog(id) {
  const e = expenses.find(x => x.id === id);
  if (!e) return;
  editingId = id;
  userPickedCategory = true;
  setDialogTxType(isIncomeRecord(e) ? 'income' : 'expense');
  els.dlgTitle.textContent = isIncomeRecord(e) ? 'Edit income' : 'Edit expense';
  els.saveBtn.textContent = 'Save changes';
  els.fAmount.value = String(e.amount);
  els.fNote.value = e.note || '';
  els.fDate.value = e.date;
  els.fDate.max = todayISO();
  els.fCategory.value = e.category;
  if (els.fPayMethod) els.fPayMethod.value = e.payMethod || 'UPI';
  if (els.fIntent) els.fIntent.value = e.intent || 'auto';
  if (els.calcBar) els.calcBar.hidden = true;
  els.catSuggest.hidden = true;
  els.formError.hidden = true;
  els.dlg.showModal();
  els.fAmount.focus();
}

function openBudgetDialog() {
  const current = getBudget();
  const sug = suggestBudget();
  els.budgetPrefix.textContent = moneyFmt.symbol();
  els.bAmount.value = current > 0 ? String(current) : (sug > 0 ? String(sug) : '');
  els.budgetClearBtn.hidden = current === 0;
  els.budgetSuggestHint.hidden = false;
  els.budgetSuggestHint.disabled = sug === 0;
  els.budgetSuggestHint.dataset.suggest = sug > 0 ? String(sug) : '';
  els.budgetSuggestHint.textContent = sug > 0
    ? `Use smart suggestion: ${moneyFmt.fmt(sug)}/month`
    : 'Pick a comfortable monthly target you want to stay under.';
  els.budgetError.hidden = true;
  els.budgetDlg.showModal();
  els.bAmount.focus();
}

function submitBudget(evt) {
  evt.preventDefault();
  const val = parseFloat(els.bAmount.value);
  if (!Number.isFinite(val) || val <= 0) {
    els.budgetError.textContent = 'Enter a budget amount greater than zero.';
    els.budgetError.hidden = false;
    els.bAmount.focus();
    return;
  }
  prefs.budget = Math.round(val * 100) / 100;
  savePrefs();
  els.budgetDlg.close();
  NativeBridge.haptic('success');
  renderAll();
}

function clearBudget() {
  prefs.budget = 0;
  savePrefs();
  els.budgetDlg.close();
  renderAll();
}

function submitForm(evt) {
  evt.preventDefault();
  let amount = parseFloat(els.fAmount.value);
  if ((!Number.isFinite(amount) || amount <= 0) && els.calcExprInput && els.calcExprInput.value) {
    const calcVal = evalMathExpr(els.calcExprInput.value);
    if (calcVal) amount = calcVal;
  }
  const category = els.fCategory.value;
  const date = els.fDate.value;
  const note = els.fNote.value.trim();
  const payMethod = els.fPayMethod ? els.fPayMethod.value : 'UPI';
  const rawIntent = els.fIntent ? els.fIntent.value : 'auto';
  const intent = dialogTxType === 'income' ? 'Income' : inferIntent(category, note, rawIntent);

  if (!Number.isFinite(amount) || amount <= 0) {
    els.formError.textContent = 'Enter an amount greater than zero.';
    els.formError.hidden = false;
    els.fAmount.focus();
    return;
  }
  if (!date) {
    els.formError.textContent = 'Pick a date (defaults to today).';
    els.formError.hidden = false;
    return;
  }

  if (editingId !== null) {
    const e = expenses.find(x => x.id === editingId);
    if (e) {
      e.amount = amount;
      e.category = category;
      e.date = date;
      e.note = note;
      e.type = dialogTxType;
      e.payMethod = payMethod;
      e.intent = intent;
    }
  } else {
    expenses.push({ id: Date.now(), amount, category, date, note, type: dialogTxType, payMethod, intent });
  }
  saveExpenses();
  els.dlg.close();
  NativeBridge.haptic('success');
  selectedMonth = monthOf(date);
  renderAll();
}

/* ------------------------------------------------------------- sample data */
function loadSampleData() {
  if (expenses.length && typeof confirm === 'function' && !confirm('Replace your current data with sample data?')) return;
  const now = new Date();
  const Y = now.getFullYear();
  const M = now.getMonth();
  const mk = (mDelta, d, amount, category, note, payMethod = 'UPI') => {
    const dt = new Date(Y, M + mDelta, d);
    const iso = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    expenses.push({
      id: Date.now() + Math.random() * 1000,
      amount,
      category,
      date: iso,
      note,
      type: 'expense',
      payMethod,
      intent: inferIntent(category, note),
    });
  };
  expenses = [];
  mk(0, 2, 12.5, 'Food', 'Lunch', 'UPI');
  mk(0, 4, 4.2, 'Transport', 'Metro card', 'Wallet');
  mk(0, 5, 34.99, 'Shopping', 'New headphones', 'Card');
  mk(0, 7, 21.1, 'Food', 'Groceries', 'UPI');
  mk(0, 9, 55.0, 'Bills & Utilities', 'Electricity', 'Bank');
  mk(0, 11, 9.99, 'Entertainment', 'Movie night', 'UPI');
  mk(0, 14, 6.75, 'Food', 'Coffee', 'Cash');
  mk(0, 16, 18.4, 'Transport', 'Taxi', 'UPI');
  mk(0, 18, 41.2, 'Shopping', 'Running shoes', 'Card');
  mk(-1, 3, 33.0, 'Food', 'Restaurant', 'Card');
  mk(-1, 9, 60.0, 'Bills & Utilities', 'Internet', 'Bank');
  mk(-1, 15, 12.9, 'Health', 'Pharmacy', 'UPI');
  mk(-2, 6, 120.0, 'Bills & Utilities', 'Rent share', 'Bank');
  mk(-2, 12, 24.5, 'Shopping', 'Books', 'Card');
  mk(-3, 8, 78.0, 'Entertainment', 'Concert', 'Card');
  mk(-3, 10, 8.4, 'Food', 'Breakfast', 'UPI');
  mk(-4, 5, 45.6, 'Shopping', 'Winter jacket', 'Card');
  mk(-5, 4, 30.0, 'Entertainment', 'Games', 'UPI');

  if (!goals.length) {
    goals = [
      { id: Date.now() + 1, name: 'Emergency Reserve', target: 1500, saved: 650, deadline: '' },
      { id: Date.now() + 2, name: 'Workstation Upgrade', target: 900, saved: 320, deadline: '' },
    ];
    saveGoals();
  }
  if (!recurringBills.length) {
    recurringBills = [
      { id: Date.now() + 3, name: 'Fiber Broadband', amount: 60, dueDay: Math.min(28, now.getDate() + 3), category: 'Bills & Utilities', cycle: 'monthly', paidMonths: [] },
      { id: Date.now() + 4, name: 'Music & Cloud Pro', amount: 11.99, dueDay: 15, category: 'Entertainment', cycle: 'monthly', paidMonths: [] },
    ];
    saveRecurring();
  }
  saveExpenses();
  selectedMonth = nowMonthIndex();
  advisorInitialized = false;
  if (els.advisorFeed) els.advisorFeed.innerHTML = '';
  renderAll();
}

/* ------------------------------------------- export / share / print / import */
function buildFullBackupPayload() {
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    owner: getOwnerName(),
    prefs,
    expenses,
    goals,
    recurringBills,
  };
}

function exportJSON(mode = 'save') {
  const payload = JSON.stringify(buildFullBackupPayload(), null, 2);
  NativeBridge.exportFile('spendtrack-pro-backup.json', 'application/json', payload, mode);
}

function csvCell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}
function buildCSVString() {
  const rows = [['Date', 'Type', 'Category', 'Amount', 'Currency', 'PaymentMethod', 'Classification', 'Note']];
  const sorted = [...expenses].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  for (const e of sorted) {
    const inc = isIncomeRecord(e);
    rows.push([
      e.date,
      inc ? 'Income' : 'Expense',
      e.category,
      e.amount.toFixed(2),
      prefs.currency,
      e.payMethod || '',
      inc ? 'Income' : inferIntent(e.category, e.note, e.intent),
      e.note || '',
    ]);
  }
  return rows.map(r => r.map(csvCell).join(',')).join('\n');
}
function exportCSV(mode = 'save') {
  NativeBridge.exportFile('spendtrack-pro-ledger.csv', 'text/csv;charset=utf-8', buildCSVString(), mode);
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function exportPrintableStatement() {
  const mIdx = selectedMonth;
  const spent = sum(mIdx);
  const inc = sumIncome(mIdx);
  const hs = computeHealthScore(mIdx, spent);
  const list = monthAllRecords(mIdx).sort((a, b) => (a.date < b.date ? -1 : 1));
  const curCats = categoryTotals(mIdx);
  const catRows = CATEGORIES
    .map((c, i) => ({ name: c.name, val: curCats[i] }))
    .filter(r => r.val > 0)
    .sort((a, b) => b.val - a.val);

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>SpendTrack Statement - ${escapeHtml(monthWords(mIdx))}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 32px; line-height: 1.45; }
    .head { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 14px; margin-bottom: 20px; }
    h1 { margin: 0; font-size: 22px; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 22px; }
    .kpi { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; }
    .kpi small { color: #64748b; text-transform: uppercase; font-size: 10px; font-weight: 700; display: block; }
    .kpi strong { font-size: 18px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 22px; font-size: 12.5px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 7px 8px; text-align: left; }
    th { background: #f8fafc; font-size: 11px; text-transform: uppercase; color: #475569; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
  </style></head><body>
  <div class="head">
    <div><h1>SpendTrack · Monthly Statement</h1><div>Account Holder: <strong>${escapeHtml(getOwnerName())}</strong></div></div>
    <div style="text-align:right"><strong>${escapeHtml(monthWords(mIdx))}</strong><div>Generated ${escapeHtml(todayISO())}</div></div>
  </div>
  <div class="kpis">
    <div class="kpi"><small>Total Spent</small><strong>${escapeHtml(moneyFmt.fmt(spent))}</strong></div>
    <div class="kpi"><small>Total Income</small><strong>${escapeHtml(moneyFmt.fmt(inc))}</strong></div>
    <div class="kpi"><small>Monthly Budget</small><strong>${escapeHtml(getBudget() > 0 ? moneyFmt.fmt(getBudget()) : 'Unset')}</strong></div>
    <div class="kpi"><small>Health Score</small><strong>${escapeHtml(hs ? hs.score + '/100 (' + hs.label + ')' : 'N/A')}</strong></div>
  </div>
  <h3>Category Summary</h3>
  <table><thead><tr><th>Category</th><th class="num">Amount</th><th class="num">Share</th></tr></thead><tbody>
    ${catRows.map(r => `<tr><td>${escapeHtml(r.name)}</td><td class="num">${escapeHtml(moneyFmt.fmt(r.val))}</td><td class="num">${spent > 0 ? ((r.val / spent) * 100).toFixed(1) : '0.0'}%</td></tr>`).join('') || '<tr><td colspan="3">No expenses recorded.</td></tr>'}
  </tbody></table>
  <h3>Ledger (${list.length} entries)</h3>
  <table><thead><tr><th>Date</th><th>Type</th><th>Category</th><th>Note</th><th class="num">Amount</th></tr></thead><tbody>
    ${list.map(e => `<tr><td>${escapeHtml(e.date)}</td><td>${isIncomeRecord(e) ? 'Income' : 'Expense'}</td><td>${escapeHtml(e.category)}</td><td>${escapeHtml(e.note || '—')}</td><td class="num">${isIncomeRecord(e) ? '+' : ''}${escapeHtml(moneyFmt.fmt(e.amount))}</td></tr>`).join('') || '<tr><td colspan="5">No transactions.</td></tr>'}
  </tbody></table>
  </body></html>`;

  NativeBridge.printHtml(`SpendTrack_${monthWords(mIdx).replace(/\s+/g, '_')}`, html);
}

function importDataFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const text = String(reader.result || '').trim();
      if (file.name && file.name.toLowerCase().endsWith('.csv')) {
        const lines = text.split(/\r?\n/).filter(Boolean);
        const imported = [];
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(',').map(s => s.replace(/^"|"$/g, '').replace(/""/g, '"'));
          if (cols.length >= 4) {
            const isOld5Col = cols.length === 5;
            const date = cols[0];
            const type = isOld5Col ? 'expense' : (cols[1].toLowerCase() === 'income' ? 'income' : 'expense');
            const category = isOld5Col ? cols[1] : cols[2];
            const amount = parseFloat(isOld5Col ? cols[2] : cols[3]);
            const note = isOld5Col ? cols[4] : (cols[7] || '');
            const candidate = { id: Date.now() + i, date, type, category, amount, note };
            if (isExpense(candidate)) imported.push(candidate);
          }
        }
        if (!imported.length) throw new Error('No valid CSV rows');
        if (typeof confirm === 'function' && !confirm(`Import ${imported.length} CSV records? This replaces current transactions.`)) return;
        expenses = imported;
        saveExpenses();
        renderAll();
        toast(`Imported ${imported.length} CSV records.`);
        return;
      }

      const parsed = JSON.parse(text);
      /* Support both v1 flat array and v2 full vault backup object */
      const rawList = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.expenses) ? parsed.expenses : null);
      if (!rawList) throw new Error('Invalid backup JSON');
      const clean = rawList.filter(isExpense);
      if (typeof confirm === 'function' && !confirm(`Import ${clean.length} records? This replaces your current data.`)) return;
      expenses = clean.map((e, idx) => ({
        id: (e.id && Number.isFinite(e.id)) ? e.id : Date.now() + idx,
        amount: e.amount,
        category: e.category,
        date: e.date,
        note: String(e.note || ''),
        type: e.type === 'income' ? 'income' : 'expense',
        payMethod: e.payMethod || 'UPI',
        intent: e.intent || 'auto',
      }));
      if (parsed && !Array.isArray(parsed)) {
        if (Array.isArray(parsed.goals)) { goals = parsed.goals; saveGoals(); }
        if (Array.isArray(parsed.recurringBills)) { recurringBills = parsed.recurringBills; saveRecurring(); }
        if (parsed.prefs && typeof parsed.prefs === 'object') {
          prefs = Object.assign(prefs, parsed.prefs);
          savePrefs();
          initTheme();
        }
      }
      saveExpenses();
      renderAll();
      toast(`Restored ${expenses.length} records.`);
    } catch (_err) {
      if (typeof alert === 'function') alert('That file could not be read as SpendTrack JSON or CSV data.');
    }
  };
  reader.readAsText(file);
  els.importFile.value = '';
}

/* ----------------------------------------------------------- App Lock (PIN) */
function renderLockSettings() {
  const hasPin = !!(prefs.pinCode && prefs.pinCode.length === 4);
  if (els.setupPinBtn) els.setupPinBtn.textContent = hasPin ? 'Change PIN' : 'Set PIN';
  if (els.lockNowBtn) els.lockNowBtn.hidden = !hasPin;
  if (els.removePinBtn) els.removePinBtn.hidden = !hasPin;
  if (els.pinStatusText) {
    els.pinStatusText.textContent = hasPin
      ? 'Passcode lock is active. SpendTrack requests your PIN or screen lock when opened.'
      : 'Protect this app with a 4-digit PIN and your device screen lock.';
  }
}

function lockApp() {
  if (!prefs.pinCode || prefs.pinCode.length !== 4 || !els.lockOverlay) return;
  appLocked = true;
  pinBuffer = '';
  updatePinDots();
  if (els.lockError) els.lockError.hidden = true;
  els.lockOverlay.hidden = false;
}

function unlockApp() {
  appLocked = false;
  pinBuffer = '';
  if (els.lockOverlay) els.lockOverlay.hidden = true;
  NativeBridge.haptic('success');
}

function updatePinDots() {
  if (!els.pinDots || !els.pinDots.children) return;
  const dots = els.pinDots.children;
  for (let i = 0; i < dots.length; i++) {
    if (dots[i].classList) dots[i].classList.toggle('is-filled', i < pinBuffer.length);
  }
}

function handlePinDigit(d) {
  if (!appLocked || pinBuffer.length >= 4) return;
  pinBuffer += d;
  NativeBridge.haptic('light');
  updatePinDots();
  if (pinBuffer.length === 4) {
    if (pinBuffer === prefs.pinCode) {
      unlockApp();
    } else {
      NativeBridge.haptic('warning');
      if (els.lockError) els.lockError.hidden = false;
      setTimeout(() => { pinBuffer = ''; updatePinDots(); }, 260);
    }
  }
}

/* ------------------------------------------------------------------ theme */
function syncThemeSystemBars() {
  const flavor = normalizeFlavor(prefs.flavor);
  const isDark = document.documentElement.getAttribute('data-mode') === 'dark';
  const meta = THEME_BY_ID[flavor] || THEME_CATALOG[0];
  const hex = (meta.locked || isDark) ? meta.bgD : meta.bgL;
  NativeBridge.syncSystemBars(hex, !!(meta.locked || isDark));
}

function initTheme() {
  const sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyFlavor(normalizeFlavor(prefs.flavor));
  applyMode(prefs.mode || (sysDark ? 'dark' : 'light'));
}
function applyThemeArtwork(flavor) {
  const srcOf = (id, fallback) => {
    const el = $(id);
    return (el && el.getAttribute && el.getAttribute('src')) || fallback;
  };
  const setImg = (targetId, src) => {
    const el = $(targetId);
    if (el && src && el.setAttribute) el.setAttribute('src', src);
  };
  if (flavor === 'pixel') {
    const isDark = document.documentElement.getAttribute('data-mode') === 'dark';
    const dayHero = srcOf('pixelHeroAsset', 'assets/theme-pixel-hero.jpg');
    const nightTerrace = srcOf('pixelBannerAsset', 'assets/theme-pixel-banner.jpg');
    setImg('heroMediaImg', isDark ? nightTerrace : dayHero);
    setImg('scannerBannerImg', nightTerrace);
    setImg('analyticsBannerImg', nightTerrace);
    setImg('goalsBannerImg', nightTerrace);
    setImg('advisorBannerImg', nightTerrace);
  } else if (flavor === 'cyberpunk') {
    const h = srcOf('cyberHeroAsset', 'assets/theme-cyberpunk-hero.jpg');
    const b = srcOf('cyberBannerAsset', 'assets/theme-cyberpunk-banner.jpg');
    setImg('heroMediaImg', h);
    setImg('scannerBannerImg', b);
    setImg('analyticsBannerImg', b);
    setImg('goalsBannerImg', b);
    setImg('advisorBannerImg', b);
  } else {
    setImg('heroMediaImg', srcOf('defaultHeroAsset', 'assets/hero-editorial.jpg'));
    setImg('scannerBannerImg', srcOf('defaultScannerBannerAsset', 'assets/feature-scanner.jpg'));
    setImg('analyticsBannerImg', srcOf('defaultAnalyticsBannerAsset', 'assets/feature-analytics.jpg'));
    setImg('goalsBannerImg', srcOf('defaultGoalsBannerAsset', 'assets/feature-goals.jpg'));
    setImg('advisorBannerImg', srcOf('defaultAdvisorBannerAsset', 'assets/feature-advisor.jpg'));
  }
}

function applyFlavor(flavor) {
  flavor = normalizeFlavor(flavor);
  document.documentElement.setAttribute('data-theme', flavor);
  prefs.flavor = flavor;
  savePrefs();
  if (els.themeSelect) els.themeSelect.value = flavor;
  applyThemeArtwork(flavor);
  applyMode(prefs.mode || (document.documentElement.getAttribute('data-mode') === 'dark' ? 'dark' : 'light'));
}
function applyMode(mode) {
  const lockedLabel = LOCKED_DARK_THEMES[prefs.flavor] || null;
  const shown = lockedLabel ? 'dark' : mode;
  document.documentElement.setAttribute('data-mode', shown);
  if (els.themeToggle) {
    els.themeToggle.disabled = !!lockedLabel;
    els.themeToggle.setAttribute('aria-pressed', String(shown === 'dark'));
    els.themeToggle.setAttribute('aria-label', lockedLabel ? 'Dark theme' : (shown === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'));
    els.themeToggle.innerHTML = '';
    const iconSvg = makeSvgIcon(lockedLabel ? ICONS.lock : (shown === 'dark' ? ICONS.sun : ICONS.moon), 16);
    if (iconSvg) els.themeToggle.appendChild(iconSvg);
    else els.themeToggle.textContent = lockedLabel || (shown === 'dark' ? 'Light' : 'Dark');
  }
  if (els.studioLightBtn && els.studioLightBtn.classList) {
    els.studioLightBtn.classList.toggle('is-active', shown === 'light');
    els.studioLightBtn.disabled = !!lockedLabel;
  }
  if (els.studioDarkBtn && els.studioDarkBtn.classList) {
    els.studioDarkBtn.classList.toggle('is-active', shown === 'dark');
  }
  prefs.mode = mode;
  savePrefs();
  applyThemeArtwork(prefs.flavor);
  syncThemeSystemBars();
  renderThemeGallery();
}

function initTableToggles() {
  const toggle = (cardId) => {
    const card = $(cardId);
    const btn = card && card.querySelector ? card.querySelector('.table-btn') : null;
    if (!btn) return;
    const chart = card.querySelector('.chart');
    const table = card.querySelector('.table-view');
    if (!chart || !table) return;
    btn.addEventListener('click', () => {
      const showTable = table.hidden;
      table.hidden = !showTable;
      chart.hidden = showTable;
      if (cardId === 'breakdownCard' && els.donutBox) els.donutBox.hidden = showTable || sum(selectedMonth) === 0;
      btn.setAttribute('aria-expanded', String(showTable));
      btn.textContent = showTable ? 'View chart' : 'View table';
    });
  };
  toggle('trendCard');
  toggle('breakdownCard');
  toggle('dayCard');
}

/* ------------------------------------------------------------------ render */
function renderAll() {
  const mIdx = selectedMonth;
  const monthTotal = sum(mIdx);
  const owner = getOwnerName();

  els.heroGreeting.textContent = `${greetingForNow()}, ${owner}`;
  els.ownerFooterName.textContent = owner;
  if (els.prefOwnerInput && document.activeElement !== els.prefOwnerInput) els.prefOwnerInput.value = owner;
  els.monthLabel.textContent = monthWords(mIdx);
  els.nextMonth.disabled = mIdx >= nowMonthIndex();
  els.currency.value = prefs.currency;
  els.themeSelect.value = prefs.flavor;
  els.amountPrefix.textContent = moneyFmt.symbol();
  els.budgetPrefix.textContent = moneyFmt.symbol();

  renderQuickAddChips();
  renderHero(monthTotal, mIdx);
  renderBudget(monthTotal, mIdx);
  renderToday();
  renderStats(mIdx);
  renderInsights(monthTotal, mIdx);
  renderTrend(mIdx);
  renderBreakdown(mIdx);
  renderOverviewMix(mIdx);
  renderDailyStrip(mIdx);
  renderDeepAnalytics(mIdx);
  renderGoalsAndBudgets(mIdx);
  renderSimulator(mIdx);
  renderThemeGallery();
  renderLockSettings();
  renderList(mIdx);

  if (!advisorInitialized && els.advisorFeed) {
    advisorInitialized = true;
    const initAns = answerFinancialQuery('summary');
    appendAdvisorMessage('assistant', initAns.title, initAns.body);
  }
}

/* ------------------------------------------------------------------ events */
function bindEvents() {
  els.prevMonth.addEventListener('click', () => { selectedMonth -= 1; NativeBridge.haptic('light'); renderAll(); });
  els.nextMonth.addEventListener('click', () => { if (selectedMonth < nowMonthIndex()) { selectedMonth += 1; NativeBridge.haptic('light'); renderAll(); } });
  els.todayBtn.addEventListener('click', () => { selectedMonth = nowMonthIndex(); renderAll(); });
  els.monthLabel.addEventListener('click', () => { selectedMonth = nowMonthIndex(); renderAll(); });

  els.addBtn.addEventListener('click', () => openAddDialog());
  els.emptyAdd.addEventListener('click', () => openAddDialog());
  if (els.fabAddBtn) els.fabAddBtn.addEventListener('click', () => { NativeBridge.haptic('medium'); openAddDialog(); });
  if (els.addIncomeTopBtn) els.addIncomeTopBtn.addEventListener('click', () => openAddDialog({ type: 'income' }));
  if (els.heroAddIncomeBtn) els.heroAddIncomeBtn.addEventListener('click', () => openAddDialog({ type: 'income' }));
  if (els.heroReportBtn) els.heroReportBtn.addEventListener('click', exportPrintableStatement);
  if (els.printStatementBtn) els.printStatementBtn.addEventListener('click', exportPrintableStatement);
  if (els.openThemeStudioBtn) els.openThemeStudioBtn.addEventListener('click', () => switchTab('studio'));
  if (els.askAdvisorJumpBtn) els.askAdvisorJumpBtn.addEventListener('click', () => switchTab('studio'));
  if (els.viewFullAnalyticsBtn) els.viewFullAnalyticsBtn.addEventListener('click', () => switchTab('analytics'));
  els.sampleBtn.addEventListener('click', loadSampleData);

  /* Navigation tab bindings */
  const bindTabBar = (root, cls) => {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('.' + cls).forEach(btn => {
      btn.addEventListener('click', () => {
        const t = (btn.dataset && btn.dataset.tab) || btn.getAttribute('data-tab');
        if (t) switchTab(t);
      });
    });
  };
  bindTabBar(els.workspaceNav, 'ws-tab');
  bindTabBar(els.bottomNav, 'bnav-item');

  /* Expense vs Income toggle inside Add Dialog */
  if (els.typeExpenseBtn) els.typeExpenseBtn.addEventListener('click', () => setDialogTxType('expense'));
  if (els.typeIncomeBtn) els.typeIncomeBtn.addEventListener('click', () => setDialogTxType('income'));

  /* Built-in Math Calculator */
  if (els.toggleCalcBtn && els.calcBar) {
    els.toggleCalcBtn.addEventListener('click', () => {
      els.calcBar.hidden = !els.calcBar.hidden;
      if (!els.calcBar.hidden && els.calcExprInput) els.calcExprInput.focus();
    });
  }
  if (els.applyCalcBtn && els.calcExprInput) {
    const applyExpr = () => {
      const val = evalMathExpr(els.calcExprInput.value);
      if (val) {
        els.fAmount.value = String(val);
        els.calcBar.hidden = true;
        els.formError.hidden = true;
        NativeBridge.haptic('light');
      } else {
        els.formError.textContent = 'Invalid math expression (example: 240 + 80 * 2).';
        els.formError.hidden = false;
      }
    };
    els.applyCalcBtn.addEventListener('click', applyExpr);
    els.calcExprInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); applyExpr(); }
    });
  }

  /* Budget dialog */
  els.budgetBtn.addEventListener('click', openBudgetDialog);
  els.budgetSuggestHint.addEventListener('click', () => {
    const sug = els.budgetSuggestHint.dataset && els.budgetSuggestHint.dataset.suggest;
    if (sug) { els.bAmount.value = sug; els.bAmount.focus(); }
  });
  els.budgetForm.addEventListener('submit', submitBudget);
  els.budgetCancelBtn.addEventListener('click', () => els.budgetDlg.close());
  els.budgetClearBtn.addEventListener('click', clearBudget);

  /* Category Sub-Budgets dialog */
  if (els.editCatBudgetsBtn && els.catBudgetDlg && els.catBudgetInputs) {
    els.editCatBudgetsBtn.addEventListener('click', () => {
      els.catBudgetInputs.innerHTML = '';
      for (const c of CATEGORIES) {
        const lbl = document.createElement('label');
        lbl.className = 'field';
        const sp = document.createElement('span');
        sp.className = 'field-label';
        sp.textContent = `${c.name} (${moneyFmt.symbol()})`;
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.min = '0';
        inp.step = '1';
        inp.className = 'text-input';
        inp.dataset.cat = c.name;
        inp.placeholder = 'No cap';
        const cur = Number(prefs.catBudgets && prefs.catBudgets[c.name]) || 0;
        inp.value = cur > 0 ? String(cur) : '';
        lbl.appendChild(sp); lbl.appendChild(inp);
        els.catBudgetInputs.appendChild(lbl);
      }
      els.catBudgetDlg.showModal();
    });
    if (els.catBudgetCancelBtn) els.catBudgetCancelBtn.addEventListener('click', () => els.catBudgetDlg.close());
    els.catBudgetForm.addEventListener('submit', e => {
      e.preventDefault();
      const next = {};
      els.catBudgetInputs.querySelectorAll('input').forEach(inp => {
        const cat = (inp.dataset && inp.dataset.cat) || inp.getAttribute('data-cat');
        const v = parseFloat(inp.value);
        if (cat && Number.isFinite(v) && v > 0) next[cat] = Math.round(v * 100) / 100;
      });
      prefs.catBudgets = next;
      savePrefs();
      els.catBudgetDlg.close();
      NativeBridge.haptic('success');
      renderAll();
    });
  }

  /* Savings Goals dialog */
  if (els.addGoalBtn && els.goalDlg) {
    els.addGoalBtn.addEventListener('click', () => {
      els.gName.value = '';
      els.gTarget.value = '';
      els.gSaved.value = '0';
      els.gDeadline.value = '';
      els.goalDlg.showModal();
      els.gName.focus();
    });
    if (els.goalCancelBtn) els.goalCancelBtn.addEventListener('click', () => els.goalDlg.close());
    els.goalForm.addEventListener('submit', e => {
      e.preventDefault();
      const name = els.gName.value.trim();
      const target = parseFloat(els.gTarget.value);
      const saved = Math.max(0, parseFloat(els.gSaved.value) || 0);
      if (!name || !Number.isFinite(target) || target <= 0) return;
      goals.push({ id: Date.now(), name, target, saved, deadline: els.gDeadline.value || '' });
      saveGoals();
      els.goalDlg.close();
      NativeBridge.haptic('success');
      renderAll();
    });
  }

  /* Recurring Subscriptions dialog */
  if (els.addRecurringBtn && els.recDlg) {
    els.addRecurringBtn.addEventListener('click', () => {
      els.rName.value = '';
      els.rAmount.value = '';
      els.rDueDay.value = String(new Date().getDate());
      els.recDlg.showModal();
      els.rName.focus();
    });
    if (els.recurringCancelBtn) els.recurringCancelBtn.addEventListener('click', () => els.recDlg.close());
    els.recForm.addEventListener('submit', e => {
      e.preventDefault();
      const name = els.rName.value.trim();
      const amount = parseFloat(els.rAmount.value);
      const dueDay = Math.min(31, Math.max(1, parseInt(els.rDueDay.value, 10) || 1));
      if (!name || !Number.isFinite(amount) || amount <= 0) return;
      recurringBills.push({
        id: Date.now(),
        name,
        amount,
        dueDay,
        category: els.rCategory ? els.rCategory.value : 'Bills & Utilities',
        cycle: els.rCycle ? els.rCycle.value : 'monthly',
        paidMonths: [],
      });
      saveRecurring();
      els.recDlg.close();
      NativeBridge.haptic('success');
      renderAll();
    });
  }

  /* Advisor & What-If Simulator */
  if (els.advisorPrompts && els.advisorPrompts.querySelectorAll) {
    els.advisorPrompts.querySelectorAll('.quick-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        const q = (btn.dataset && btn.dataset.ask) || btn.getAttribute('data-ask');
        if (q) askAdvisor(q);
      });
    });
  }
  if (els.advisorForm) {
    els.advisorForm.addEventListener('submit', e => {
      e.preventDefault();
      const q = els.advisorInput.value;
      if (q && q.trim()) {
        els.advisorInput.value = '';
        askAdvisor(q);
      }
    });
  }
  if (els.simRange) els.simRange.addEventListener('input', () => renderSimulator(selectedMonth));
  if (els.simTargetSelect) els.simTargetSelect.addEventListener('change', () => renderSimulator(selectedMonth));
  if (els.studioLightBtn) els.studioLightBtn.addEventListener('click', () => applyMode('light'));
  if (els.studioDarkBtn) els.studioDarkBtn.addEventListener('click', () => applyMode('dark'));

  /* Profile, Custom Chips & App Lock Settings */
  if (els.saveOwnerBtn && els.prefOwnerInput) {
    els.saveOwnerBtn.addEventListener('click', () => {
      const nm = els.prefOwnerInput.value.trim();
      if (nm) {
        prefs.ownerName = nm;
        savePrefs();
        renderAll();
        toast('Profile name updated.');
      }
    });
  }
  if (els.addCustomChipBtn && els.newChipNote) {
    els.addCustomChipBtn.addEventListener('click', () => {
      const note = els.newChipNote.value.trim();
      if (!note) return;
      const amount = Math.max(0, parseFloat(els.newChipAmt ? els.newChipAmt.value : '') || 0);
      const category = (els.newChipCat && els.newChipCat.value) || suggestCategory(note) || 'Food';
      prefs.customChips.push({ iconKey: 'custom', note, category, amount });
      savePrefs();
      els.newChipNote.value = '';
      if (els.newChipAmt) els.newChipAmt.value = '';
      renderQuickAddChips();
      toast(`Added "${note}" quick preset.`);
    });
  }

  /* PIN Setup & Lock Screen */
  if (els.setupPinBtn && els.pinSetupDlg) {
    els.setupPinBtn.addEventListener('click', () => {
      els.newPinInput.value = '';
      els.pinSetupError.hidden = true;
      els.pinSetupDlg.showModal();
      els.newPinInput.focus();
    });
    if (els.pinSetupCancelBtn) els.pinSetupCancelBtn.addEventListener('click', () => els.pinSetupDlg.close());
    els.pinSetupForm.addEventListener('submit', e => {
      e.preventDefault();
      const pin = els.newPinInput.value.trim();
      if (!/^\d{4}$/.test(pin)) {
        els.pinSetupError.textContent = 'Please enter exactly 4 digits (0–9).';
        els.pinSetupError.hidden = false;
        return;
      }
      prefs.pinCode = pin;
      savePrefs();
      els.pinSetupDlg.close();
      renderLockSettings();
      toast('App Lock PIN enabled.');
    });
  }
  if (els.lockNowBtn) els.lockNowBtn.addEventListener('click', lockApp);
  if (els.removePinBtn) {
    els.removePinBtn.addEventListener('click', () => {
      prefs.pinCode = '';
      savePrefs();
      renderLockSettings();
      toast('App Lock disabled.');
    });
  }
  if (els.pinPad && els.pinPad.querySelectorAll) {
    els.pinPad.querySelectorAll('[data-pin]').forEach(btn => {
      btn.addEventListener('click', () => handlePinDigit(btn.dataset.pin || btn.getAttribute('data-pin')));
    });
  }
  if (els.pinBackspaceBtn) {
    els.pinBackspaceBtn.addEventListener('click', () => {
      pinBuffer = pinBuffer.slice(0, -1);
      updatePinDots();
    });
  }
  if (els.biometricUnlockBtn) {
    els.biometricUnlockBtn.addEventListener('click', () => {
      if (!NativeBridge.requestDeviceAuth()) {
        toast('Enter your 4-digit PIN to unlock.');
      }
    });
  }

  /* Note auto-categorization & Filters */
  els.fNote.addEventListener('input', updateCategorySuggestion);
  els.fCategory.addEventListener('change', () => { userPickedCategory = true; updateCategorySuggestion(); });

  els.txSearch.addEventListener('input', () => { txSearchQuery = els.txSearch.value; renderList(selectedMonth); });
  els.txCatFilter.addEventListener('change', () => { txCatFilterValue = els.txCatFilter.value; renderBreakdown(selectedMonth); renderList(selectedMonth); });
  if (els.txTypeFilter) els.txTypeFilter.addEventListener('change', () => { txTypeFilterValue = els.txTypeFilter.value; renderList(selectedMonth); });
  if (els.txSortOrder) els.txSortOrder.addEventListener('change', () => { txSortValue = els.txSortOrder.value; renderList(selectedMonth); });

  if (els.clearFilterBtn) {
    els.clearFilterBtn.addEventListener('click', () => {
      txSearchQuery = '';
      txCatFilterValue = '';
      txTypeFilterValue = '';
      els.txSearch.value = '';
      els.txCatFilter.value = '';
      if (els.txTypeFilter) els.txTypeFilter.value = '';
      renderBreakdown(selectedMonth);
      renderList(selectedMonth);
    });
  }

  els.currency.addEventListener('change', () => {
    prefs.currency = els.currency.value;
    savePrefs();
    moneyFmt.recompile();
    renderAll();
  });
  els.themeSelect.addEventListener('change', () => {
    applyFlavor(normalizeFlavor(els.themeSelect.value));
  });
  els.themeToggle.addEventListener('click', () => {
    applyMode(document.documentElement.getAttribute('data-mode') === 'dark' ? 'light' : 'dark');
  });

  els.cancelBtn.addEventListener('click', () => els.dlg.close());
  document.getElementById('expenseForm').addEventListener('submit', submitForm);

  els.exportBtn.addEventListener('click', () => exportJSON('save'));
  if (els.exportCsvBtn) els.exportCsvBtn.addEventListener('click', () => exportCSV('save'));
  if (els.shareCsvBtn) els.shareCsvBtn.addEventListener('click', () => exportCSV('share'));
  if (els.shareBackupBtn) els.shareBackupBtn.addEventListener('click', () => exportJSON('share'));
  els.importBtn.addEventListener('click', () => els.importFile.click());
  els.importFile.addEventListener('change', () => { if (els.importFile.files[0]) importDataFile(els.importFile.files[0]); });
  els.clearBtn.addEventListener('click', () => {
    if (!expenses.length) return;
    if (typeof confirm !== 'function' || confirm('Delete ALL expenses and income records? This cannot be undone.')) {
      expenses = [];
      saveExpenses();
      renderAll();
    }
  });

  /* Keyboard shortcuts for power users / tablets / Chromebooks / Desktops */
  window.addEventListener('keydown', e => {
    if (appLocked) {
      if (/^[0-9]$/.test(e.key)) handlePinDigit(e.key);
      if (e.key === 'Backspace') { pinBuffer = pinBuffer.slice(0, -1); updatePinDots(); }
      return;
    }
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    const anyDialogOpen = [els.dlg, els.budgetDlg, els.catBudgetDlg, els.goalDlg, els.recDlg, els.pinSetupDlg].some(d => d && d.open);
    if (typing || anyDialogOpen) return;
    if (e.key === 'ArrowLeft') { selectedMonth -= 1; renderAll(); }
    if (e.key === 'ArrowRight' && selectedMonth < nowMonthIndex()) { selectedMonth += 1; renderAll(); }
    if (e.key === 'n' || e.key === 'N') { e.preventDefault(); openAddDialog(); }
    if (e.key === '/') { e.preventDefault(); switchTab('ledger'); if (els.txSearch) els.txSearch.focus(); }
  });

  /* Close dialogs on backdrop click */
  [els.dlg, els.budgetDlg, els.catBudgetDlg, els.goalDlg, els.recDlg, els.pinSetupDlg].forEach(d => {
    if (!d) return;
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
  });
}

/* ------------------------------------------- Native Android Global Callbacks */
if (typeof window !== 'undefined') {
  window.__onNativeAuthResult = (ok) => {
    if (ok) unlockApp();
  };
  window.__onNativeExportSaved = (ok) => {
    if (ok) toast('Saved to device storage.');
  };
  window.__handleNativeShortcut = (action) => {
    if (action === 'add') openAddDialog();
    else if (action === 'analytics') switchTab('analytics');
    else if (action === 'goals') switchTab('goals');
    else if (action === 'advisor') switchTab('studio');
  };
  window.__handleAndroidBack = () => {
    if (appLocked) return true;
    const openDlg = [els.dlg, els.budgetDlg, els.catBudgetDlg, els.goalDlg, els.recDlg, els.pinSetupDlg].find(d => d && d.open);
    if (openDlg) { openDlg.close(); return true; }
    if (txSearchQuery || txCatFilterValue || txTypeFilterValue) {
      if (els.clearFilterBtn) els.clearFilterBtn.click();
      return true;
    }
    if (activeTab !== 'overview') {
      switchTab('overview');
      return true;
    }
    return false;
  };
}

/* -------------------------------------------------------------------- init */
/* Populate static category dropdowns */
for (const c of CATEGORIES) {
  const opt1 = document.createElement('option');
  opt1.value = c.name; opt1.textContent = c.name;
  els.fCategory.appendChild(opt1);

  const opt2 = document.createElement('option');
  opt2.value = c.name; opt2.textContent = c.name;
  els.txCatFilter.appendChild(opt2);

  if (els.rCategory) {
    const opt3 = document.createElement('option');
    opt3.value = c.name; opt3.textContent = c.name;
    els.rCategory.appendChild(opt3);
  }
  if (els.newChipCat) {
    const opt4 = document.createElement('option');
    opt4.value = c.name; opt4.textContent = c.name;
    els.newChipCat.appendChild(opt4);
  }
}

/* ==========================================================================
   PhonePe & Google Pay Statement Scanner & Report Controller
   ========================================================================== */
const STMT_SAMPLE_TEXT = [
  'Transaction Statement for 01 Dec 2026 - 25 Dec 2026',
  'Dec 24, 2026  |  Received from TechCorp Internship Stipend  |  CREDIT  |  ₹25,000.00  |  UTR No. 635812345601',
  'Dec 23, 2026  |  Paid to Swiggy Instamart  |  DEBIT  |  ₹642.50  |  UTR No. 635712345602',
  'Dec 22, 2026  |  Paid to BESCOM Electricity Bill  |  DEBIT  |  ₹1,480.00  |  UTR No. 635612345603',
  'Dec 21, 2026  |  Paid to Zomato  |  DEBIT  |  ₹385.00  |  UTR No. 635512345604',
  'Dec 20, 2026  |  Paid to Namma Metro BMRCL  |  DEBIT  |  ₹120.00  |  UTR No. 635412345605',
  'Dec 19, 2026  |  Paid to Amazon India  |  DEBIT  |  ₹2,199.00  |  UTR No. 635312345606',
  'Dec 18, 2026  |  Paid to Apollo Pharmacy  |  DEBIT  |  ₹415.00  |  UTR No. 635212345607',
  'Dec 17, 2026  |  Paid to Zerodha Broking SIP  |  DEBIT  |  ₹5,000.00  |  UTR No. 635112345608',
  'Dec 16, 2026  |  Paid to ACT Fibernet Broadband  |  DEBIT  |  ₹1,178.00  |  UTR No. 635012345609',
  'Dec 15, 2026  |  Paid to Cafe Coffee Day  |  DEBIT  |  ₹260.00  |  UTR No. 634912345610',
  'Dec 14, 2026  |  Paid to Uber India  |  DEBIT  |  ₹340.00  |  UTR No. 634812345611',
  'Dec 13, 2026  |  Paid to BookMyShow  |  DEBIT  |  ₹580.00  |  UTR No. 634712345612',
  'Dec 12, 2026  |  Self transfer to HDFC Savings  |  DEBIT  |  ₹3,000.00  |  UTR No. 634612345613',
  'Dec 11, 2026  |  Paid to Zomato  |  FAILED  |  DEBIT  |  ₹490.00  |  UTR No. 634512345614',
  'Dec 10, 2026  |  Received from Refund Amazon  |  CREDIT  |  ₹450.00  |  UTR No. 634412345615',
  'Total Debits: ₹12,599.50',
  'Total Credits: ₹25,450.00',
].join('\n');

let stmtState = null;

const STMT_EXPENSE_CATEGORIES = [
  'Commute & Transport', 'Food & Snacks', 'Retail & Groceries',
  'P2P Transfers', 'Education', 'Health', 'Bills & Utilities',
  'Shopping', 'Entertainment', 'Other',
];

function mapStatementCategoryToLedger(cat) {
  if (cat === 'Commute & Transport') return 'Transport';
  if (cat === 'Food & Snacks') return 'Food';
  if (cat === 'Retail & Groceries') return 'Shopping';
  if (cat === 'P2P Transfers') return 'Other';
  return CATEGORIES.some(c => c.name === cat) ? cat : 'Other';
}

function stmtFmt(n) {
  const num = Number.isFinite(n) ? n : 0;
  if (stmtState && stmtState.currency === 'INR') {
    return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (stmtState && stmtState.currency) {
    try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: stmtState.currency }).format(num); }
    catch (_e) {}
  }
  return moneyFmt.fmt(num);
}

function getStmtEls() {
  return {
    heroScanBtn: $('heroScanBtn'),
    pickBtn: $('stmtPickBtn'),
    fileInput: $('stmtFileInput'),
    pasteToggle: $('stmtPasteToggleBtn'),
    pasteBox: $('stmtPasteBox'),
    pasteArea: $('stmtPasteArea'),
    analyzePasteBtn: $('stmtAnalyzePasteBtn'),
    sampleBtn: $('stmtSampleBtn'),
    statusBar: $('stmtStatusBar'),
    fileList: $('stmtFileList'),
    warnings: $('stmtWarnings'),
    reportWrap: $('stmtReportWrap'),
    sourceBadge: $('stmtSourceBadge'),
    verifyBadge: $('stmtVerifyBadge'),
    reportTitle: $('stmtReportTitle'),
    dateRange: $('stmtDateRange'),
    heroPhoto: $('stmtHeroPhoto'),
    importBtn: $('stmtImportBtn'),
    exportPdfBtn: $('stmtExportPdfBtn'),
    exportCsvBtn: $('stmtExportCsvBtn'),
    clearBtn: $('stmtClearBtn'),
    kpiSpent: $('stmtKpiSpent'),
    kpiSpentMeta: $('stmtKpiSpentMeta'),
    kpiIncome: $('stmtKpiIncome'),
    kpiIncomeMeta: $('stmtKpiIncomeMeta'),
    kpiSavings: $('stmtKpiSavings'),
    kpiSavingsMeta: $('stmtKpiSavingsMeta'),
    kpiDaily: $('stmtKpiDaily'),
    kpiPeakMeta: $('stmtKpiPeakMeta'),
    auditGrid: $('stmtAuditGrid'),
    donutBox: $('stmtDonutBox'),
    catBars: $('stmtCatBars'),
    flowBars: $('stmtFlowBars'),
    merchantsBody: $('stmtMerchantsBody'),
    insightsBody: $('stmtInsightsBody'),
    tableSub: $('stmtTableSub'),
    tableBody: $('stmtTableBody'),
    selectAllBtn: $('stmtSelectAllBtn'),
    unselectFlaggedBtn: $('stmtUnselectFlaggedBtn'),
  };
}

function setStmtStatus(msg) {
  const s = getStmtEls();
  if (!s.statusBar) return;
  if (!msg) { s.statusBar.hidden = true; s.statusBar.textContent = ''; return; }
  s.statusBar.hidden = false;
  s.statusBar.textContent = msg;
}

function processExtractedFilesPayload(rawPayload) {
  const parser = (typeof window !== 'undefined' && window.StatementParser) || null;
  if (!parser) { setStmtStatus('Statement parser module not loaded.'); return; }
  if (!rawPayload) { setStmtStatus(''); return; }

  let parsedPayload = rawPayload;
  if (typeof rawPayload === 'string') {
    try { parsedPayload = JSON.parse(rawPayload); }
    catch (_e) { setStmtStatus('Could not read extracted statement data.'); return; }
  }
  if (parsedPayload.error) {
    setStmtStatus('');
    toast(parsedPayload.error);
    return;
  }

  const files = Array.isArray(parsedPayload.files) ? parsedPayload.files : [];
  const analyzed = parser.analyzeBatch(files, expenses);
  // Detect INR if ₹ / Rs. / PhonePe / GPay detected
  const joinedAll = files.map(f => f.rawText || '').join('\n');
  const isINR = /₹|Rs\.?|INR|PhonePe|Google Pay|GPay|UPI|UTR/i.test(joinedAll);

  stmtState = Object.assign(analyzed, { currency: isINR ? 'INR' : prefs.currency });
  setStmtStatus('');
  renderStatementReport();
  if (analyzed.transactions.length > 0) {
    NativeBridge.haptic('success');
    toast(`Analyzed ${analyzed.transactions.length} entries (${analyzed.sourceApp}).`);
  } else {
    toast('No transactions found in the selected file(s).');
  }
}

function buildInlineDonutSvgString(categories, totalExpense) {
  if (!categories || !categories.length || totalExpense <= 0) return '';
  const r = 44, circ = 2 * Math.PI * r;
  let offset = 0;
  const palette = ['#2563eb', '#d97706', '#0d9488', '#7c3aed', '#db2777', '#16a34a', '#4f46e5', '#dc2626'];
  const arcs = categories.map((c, idx) => {
    const seg = (c.total / totalExpense) * circ;
    const hex = palette[idx % palette.length];
    const el = `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${hex}" stroke-width="15" stroke-dasharray="${Math.max(1, seg - 1.5).toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 60 60)"/>`;
    offset += seg;
    return el;
  }).join('');
  const topPct = Math.round(categories[0].share);
  return `<svg viewBox="0 0 120 120" width="136" height="136" xmlns="http://www.w3.org/2000/svg">${arcs}<text x="60" y="57" text-anchor="middle" fill="currentColor" font-size="16" font-weight="700">${topPct}%</text><text x="60" y="72" text-anchor="middle" fill="currentColor" opacity="0.68" font-size="9.5">${escapeHtml(categories[0].name.slice(0, 11))}</text></svg>`;
}

function renderStatementReport() {
  const s = getStmtEls();
  if (!s.reportWrap) return;

  if (!stmtState) {
    s.reportWrap.hidden = true;
    if (s.fileList) s.fileList.hidden = true;
    if (s.warnings) s.warnings.hidden = true;
    return;
  }

  // Recalculate dynamically from current checked/edited rows
  const parser = window.StatementParser;
  if (parser && stmtState.transactions) {
    stmtState.summary = parser.summarizeRows(stmtState.transactions, {
      statedDebits: stmtState.statedDebits,
      statedCredits: stmtState.statedCredits,
      duplicatesSkipped: stmtState.duplicatesSkipped,
      fileReconciliations: stmtState.fileReconciliations,
    });
  }
  const sumData = stmtState.summary;

  // File summary pills
  if (s.fileList) {
    s.fileList.innerHTML = '';
    const fsList = stmtState.fileSummaries || [];
    if (fsList.length) {
      s.fileList.hidden = false;
      for (const f of fsList) {
        const chip = document.createElement('span');
        chip.className = 'stmt-file-chip';
        const mLabel = f.method === 'pdf-text' ? 'Exact PDF text' : (f.method === 'pdf-ocr' ? 'PDF page OCR' : (f.method === 'image-ocr' ? 'Screenshot OCR' : f.method));
        chip.textContent = `${f.name} · ${mLabel} · ${f.found} row${f.found === 1 ? '' : 's'}`;
        s.fileList.appendChild(chip);
      }
    } else s.fileList.hidden = true;
  }

  // Honest warnings box
  if (s.warnings) {
    if (stmtState.warnings && stmtState.warnings.length) {
      s.warnings.hidden = false;
      s.warnings.textContent = stmtState.warnings.join(' · ');
    } else s.warnings.hidden = true;
  }

  s.reportWrap.hidden = false;
  if (s.sourceBadge) s.sourceBadge.textContent = stmtState.sourceApp || 'Statement';

  const hasIssues = sumData.needsReviewCount > 0 || !sumData.reconciled;
  const hasStatedAny = sumData.hasStatedTotals || sumData.statedDebits != null || sumData.statedCredits != null || ((stmtState.fileReconciliations || []).length > 0);
  if (s.verifyBadge) {
    s.verifyBadge.className = 'status-pill ' + (hasIssues ? 'is-warn' : 'is-good');
    s.verifyBadge.textContent = !sumData.reconciled
      ? 'Reconciliation mismatch'
      : (sumData.needsReviewCount > 0
        ? `Review ${sumData.needsReviewCount} flagged`
        : (hasStatedAny ? 'Reconciled ✓' : 'Source verified'));
  }
  if (s.heroPhoto) {
    const assetEl = hasIssues ? $('reportSavingsAsset') : $('reportVerifiedAsset');
    if (assetEl && assetEl.getAttribute('src')) s.heroPhoto.setAttribute('src', assetEl.getAttribute('src'));
  }
  if (s.reportTitle) {
    s.reportTitle.textContent = `${stmtState.sourceApp} Expense & Savings Report`;
  }
  if (s.dateRange) {
    s.dateRange.textContent = sumData.dateFrom && sumData.dateTo
      ? `${fmtDate(sumData.dateFrom)} – ${fmtDate(sumData.dateTo)} · ${sumData.daySpan} day${sumData.daySpan === 1 ? '' : 's'} · ${sumData.includedCount} included entries`
      : `${sumData.includedCount} included entries`;
  }

  // KPIs
  if (s.kpiSpent) s.kpiSpent.textContent = stmtFmt(sumData.totalExpense);
  if (s.kpiSpentMeta) s.kpiSpentMeta.textContent = `${sumData.debitCount} debit${sumData.debitCount === 1 ? '' : 's'}`;
  if (s.kpiIncome) s.kpiIncome.textContent = stmtFmt(sumData.totalIncome);
  if (s.kpiIncomeMeta) s.kpiIncomeMeta.textContent = `${sumData.creditCount} credit${sumData.creditCount === 1 ? '' : 's'}`;
  if (s.kpiSavings) {
    s.kpiSavings.textContent = (sumData.netSavings >= 0 ? '+' : '−') + stmtFmt(Math.abs(sumData.netSavings));
    s.kpiSavings.style.color = sumData.netSavings >= 0 ? 'var(--positive)' : 'var(--danger)';
  }
  if (s.kpiSavingsMeta) {
    s.kpiSavingsMeta.textContent = sumData.savingsRate != null
      ? `${sumData.savingsRate}% of inflow retained`
      : 'No credits in statement';
  }
  if (s.kpiDaily) s.kpiDaily.textContent = stmtFmt(sumData.avgDailySpend);
  if (s.kpiPeakMeta) {
    s.kpiPeakMeta.textContent = sumData.peakDay
      ? `Peak: ${fmtDate(sumData.peakDay.date)} (${stmtFmt(sumData.peakDay.total)})`
      : 'No debit days';
  }

  // Reconciliation & audit strip
  if (s.auditGrid) {
    s.auditGrid.innerHTML = '';
    const auditItems = [
      { lbl: 'Included rows', val: `${sumData.includedCount} / ${stmtState.transactions.length}`, cls: '' },
      { lbl: 'Failed excluded', val: String(sumData.failedCount), cls: sumData.failedCount ? 'is-warn' : 'is-ok' },
      { lbl: 'Self-transfers', val: String(sumData.selfTransferCount), cls: '' },
      { lbl: 'Duplicates removed', val: String(sumData.duplicatesSkipped), cls: '' },
      { lbl: 'Needs review', val: String(sumData.needsReviewCount), cls: sumData.needsReviewCount ? 'is-warn' : 'is-ok' },
      {
        lbl: 'PDF reconciliation',
        val: hasStatedAny
          ? (sumData.reconciled
            ? 'Reconciled ✓ (Exact match)'
            : `Mismatch: Dr ${stmtFmt(sumData.debitDiff || 0)}${sumData.creditDiff ? ' · Cr ' + stmtFmt(sumData.creditDiff) : ''}`)
          : 'No stated total',
        cls: hasStatedAny ? (sumData.reconciled ? 'is-ok' : 'is-warn') : '',
      },
    ];
    for (const it of auditItems) {
      const box = document.createElement('div');
      box.className = 'audit-item';
      const l = document.createElement('span'); l.className = 'audit-lbl'; l.textContent = it.lbl;
      const v = document.createElement('span'); v.className = 'audit-val ' + it.cls; v.textContent = it.val;
      box.appendChild(l); box.appendChild(v);
      s.auditGrid.appendChild(box);
    }
  }

  // Category Donut & Share Bars
  if (s.donutBox) {
    s.donutBox.innerHTML = '';
    if (sumData.categories.length && typeof document.createElementNS === 'function') {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 120 120');
      svg.setAttribute('class', 'donut-svg');
      const r = 44, circ = 2 * Math.PI * r;
      let offset = 0;
      sumData.categories.forEach((c, idx) => {
        const seg = (c.total / sumData.totalExpense) * circ;
        const circle = document.createElementNS(ns, 'circle');
        circle.setAttribute('cx', '60'); circle.setAttribute('cy', '60'); circle.setAttribute('r', String(r));
        circle.setAttribute('fill', 'none');
        circle.setAttribute('stroke', `var(--series-${(idx % 8) + 1})`);
        circle.setAttribute('stroke-width', '15');
        circle.setAttribute('stroke-dasharray', `${Math.max(1, seg - 1.5)} ${circ}`);
        circle.setAttribute('stroke-dashoffset', String(-offset));
        circle.setAttribute('transform', 'rotate(-90 60 60)');
        svg.appendChild(circle);
        offset += seg;
      });
      const t1 = document.createElementNS(ns, 'text');
      t1.setAttribute('x', '60'); t1.setAttribute('y', '57'); t1.setAttribute('text-anchor', 'middle');
      t1.setAttribute('fill', 'currentColor'); t1.setAttribute('font-size', '16'); t1.setAttribute('font-weight', '700');
      t1.textContent = `${Math.round(sumData.categories[0].share)}%`;
      const t2 = document.createElementNS(ns, 'text');
      t2.setAttribute('x', '60'); t2.setAttribute('y', '72'); t2.setAttribute('text-anchor', 'middle');
      t2.setAttribute('fill', 'currentColor'); t2.setAttribute('opacity', '0.68'); t2.setAttribute('font-size', '9.5');
      t2.textContent = sumData.categories[0].name.slice(0, 11);
      svg.appendChild(t1); svg.appendChild(t2);
      s.donutBox.appendChild(svg);
      s.donutBox.hidden = false;
    } else s.donutBox.hidden = true;
  }

  if (s.catBars) {
    s.catBars.innerHTML = '';
    const maxC = Math.max(1, ...sumData.categories.map(c => c.total));
    sumData.categories.forEach((c, idx) => {
      const row = document.createElement('div'); row.className = 'mix-row';
      const nm = document.createElement('div'); nm.className = 'mix-name';
      const dot = document.createElement('span'); dot.className = 'swatch'; dot.style.background = `var(--series-${(idx % 8) + 1})`;
      const txt = document.createElement('span'); txt.textContent = c.name;
      nm.appendChild(dot); nm.appendChild(txt);
      const track = document.createElement('div'); track.className = 'mix-track';
      const fill = document.createElement('div'); fill.className = 'mix-fill';
      fill.style.width = `${Math.max(3, (c.total / maxC) * 100)}%`;
      fill.style.background = `var(--series-${(idx % 8) + 1})`;
      track.appendChild(fill);
      const val = document.createElement('div'); val.className = 'mix-val';
      val.textContent = `${stmtFmt(c.total)} · ${Math.round(c.share)}%`;
      row.appendChild(nm); row.appendChild(track); row.appendChild(val);
      s.catBars.appendChild(row);
    });
    if (!sumData.categories.length) {
      const p = document.createElement('p'); p.className = 'split-sub'; p.textContent = 'No included debits to chart.';
      s.catBars.appendChild(p);
    }
  }

  // Cashflow & Needs/Wants bars
  if (s.flowBars) {
    s.flowBars.innerHTML = '';
    const baseFlow = Math.max(1, sumData.totalIncome, sumData.totalExpense);
    const items = [
      { label: 'Total Credits (Inflow)', val: sumData.totalIncome, pct: (sumData.totalIncome / baseFlow) * 100, color: 'var(--positive)' },
      { label: 'Essential Needs', val: sumData.needsTotal, pct: (sumData.needsTotal / baseFlow) * 100, color: 'var(--series-1)' },
      { label: 'Discretionary Wants', val: sumData.wantsTotal, pct: (sumData.wantsTotal / baseFlow) * 100, color: 'var(--series-2)' },
      { label: 'Investments & SIPs', val: sumData.savingsTxTotal, pct: (sumData.savingsTxTotal / baseFlow) * 100, color: 'var(--series-4)' },
    ];
    for (const it of items) {
      const row = document.createElement('div'); row.className = 'split-row';
      const head = document.createElement('div'); head.className = 'split-head';
      const l = document.createElement('span'); l.textContent = it.label;
      const r = document.createElement('span'); r.textContent = stmtFmt(it.val);
      head.appendChild(l); head.appendChild(r);
      const tr = document.createElement('div'); tr.className = 'split-track';
      const fl = document.createElement('div'); fl.className = 'split-fill';
      fl.style.width = `${it.val > 0 ? Math.max(3, Math.min(100, it.pct)) : 0}%`;
      fl.style.background = it.color;
      tr.appendChild(fl);
      row.appendChild(head); row.appendChild(tr);
      s.flowBars.appendChild(row);
    }
  }

  // Top Merchants (Debits) + Top Senders (Credits)
  if (s.merchantsBody) {
    s.merchantsBody.innerHTML = '';
    for (const m of sumData.topMerchants) {
      const row = document.createElement('div'); row.className = 'cb-item';
      const top = document.createElement('div'); top.className = 'cb-top';
      const nm = document.createElement('span'); nm.className = 'cb-name'; nm.textContent = m.name;
      const amt = document.createElement('span'); amt.className = 'cb-meta'; amt.textContent = `${stmtFmt(m.total)} · ${m.count}×`;
      top.appendChild(nm); top.appendChild(amt);
      const sub = document.createElement('div'); sub.className = 'split-sub'; sub.textContent = `Expense · ${m.category}`;
      row.appendChild(top); row.appendChild(sub);
      s.merchantsBody.appendChild(row);
    }
    if (sumData.topSenders && sumData.topSenders.length) {
      const hdr = document.createElement('div'); hdr.className = 'split-sub';
      hdr.style.marginTop = '10px'; hdr.style.fontWeight = '700';
      hdr.textContent = 'Top credit sources (Received)';
      s.merchantsBody.appendChild(hdr);
      for (const sr of sumData.topSenders.slice(0, 4)) {
        const row = document.createElement('div'); row.className = 'cb-item';
        const top = document.createElement('div'); top.className = 'cb-top';
        const nm = document.createElement('span'); nm.className = 'cb-name'; nm.textContent = sr.name;
        const amt = document.createElement('span'); amt.className = 'cb-meta';
        amt.style.color = 'var(--positive)';
        amt.textContent = `+${stmtFmt(sr.total)} · ${sr.count}×`;
        top.appendChild(nm); top.appendChild(amt);
        const sub = document.createElement('div'); sub.className = 'split-sub'; sub.textContent = `Credit · ${sr.category}`;
        row.appendChild(top); row.appendChild(sub);
        s.merchantsBody.appendChild(row);
      }
    }
    if (!sumData.topMerchants.length && !(sumData.topSenders && sumData.topSenders.length)) {
      const p = document.createElement('p'); p.className = 'split-sub'; p.textContent = 'No transactions detected.';
      s.merchantsBody.appendChild(p);
    }
  }

  // Fact-Grounded Savings & Spending Summary
  if (s.insightsBody) {
    s.insightsBody.innerHTML = '';
    const notes = [];
    if (sumData.totalIncome > 0) {
      notes.push({
        tone: sumData.netSavings >= 0 ? 'good' : 'warn',
        title: sumData.netSavings >= 0 ? 'Positive net savings' : 'Spending exceeded inflow',
        detail: sumData.netSavings >= 0
          ? `You retained ${stmtFmt(sumData.netSavings)} (${sumData.savingsRate}% of ${stmtFmt(sumData.totalIncome)} received).`
          : `Outflows exceeded credits by ${stmtFmt(Math.abs(sumData.netSavings))}.`,
      });
    }
    if (sumData.savingsTxTotal > 0) {
      notes.push({
        tone: 'good',
        title: 'Investments detected',
        detail: `${stmtFmt(sumData.savingsTxTotal)} went toward SIPs / investments / savings instruments.`,
      });
    }
    if (sumData.categories.length) {
      const top = sumData.categories[0];
      notes.push({
        tone: 'info',
        title: `Largest category: ${top.name}`,
        detail: `${stmtFmt(top.total)} (${Math.round(top.share)}% of all included debits).`,
      });
    }
    if (sumData.failedCount > 0 || sumData.selfTransferCount > 0) {
      notes.push({
        tone: 'info',
        title: 'Clean ledger filtering',
        detail: `Excluded ${sumData.failedCount} failed, ${sumData.selfTransferCount} self-transfer, and ${sumData.duplicatesSkipped} duplicate entries from totals.`,
      });
    }
    if (sumData.outlierP2p) {
      notes.unshift({
        tone: 'info',
        title: `Everyday spend: ${stmtFmt(sumData.everydaySpend)}`,
        detail: `Excludes single large P2P transfer of ${stmtFmt(sumData.outlierP2p.amount)} (${sumData.outlierP2p.share}% of debits) to ${sumData.outlierP2p.party}.`,
      });
    }
    if (sumData.weeklyTrend && sumData.weeklyTrend.length) {
      const wkSummary = sumData.weeklyTrend.map(w => `${w.label.split('·')[1]?.trim() || w.label}: +${stmtFmt(w.credits)} / −${stmtFmt(w.debits)}`).join(' · ');
      notes.push({
        tone: 'info',
        title: `Weekly cash flow (${sumData.weeklyTrend.length} periods)`,
        detail: wkSummary,
      });
    }
    for (const n of notes) {
      const box = document.createElement('div'); box.className = 'insight-item';
      const dot = document.createElement('span'); dot.className = 'insight-dot is-' + n.tone;
      const body = document.createElement('div');
      const t = document.createElement('p'); t.className = 'insight-title'; t.textContent = n.title;
      const d = document.createElement('p'); d.className = 'insight-detail'; d.textContent = n.detail;
      body.appendChild(t); body.appendChild(d);
      box.appendChild(dot); box.appendChild(body);
      s.insightsBody.appendChild(box);
    }
  }

  // Row-by-row Editable Verification Table with Verbatim Source Evidence
  if (s.tableBody) {
    s.tableBody.innerHTML = '';
    for (const row of stmtState.transactions) {
      const tr = document.createElement('tr');
      if (!row.include) tr.classList.add('stmt-row-excluded');
      if (row.confidence === 'needs-review' && row.include) tr.classList.add('stmt-row-review');

      const tdChk = document.createElement('td'); tdChk.className = 'stmt-chk-col';
      const chk = document.createElement('input'); chk.type = 'checkbox'; chk.checked = !!row.include;
      chk.addEventListener('change', () => { row.include = chk.checked; renderStatementReport(); });
      tdChk.appendChild(chk);

      const tdDate = document.createElement('td');
      const inpDate = document.createElement('input'); inpDate.type = 'date'; inpDate.className = 'stmt-inline-input';
      inpDate.value = row.date || '';
      inpDate.addEventListener('change', () => {
        row.date = inpDate.value;
        if (row.date) { row.reviewReasons = (row.reviewReasons || []).filter(r => !r.toLowerCase().includes('date')); row.confidence = row.reviewReasons.length ? 'medium' : 'high'; }
        renderStatementReport();
      });
      tdDate.appendChild(inpDate);

      const tdType = document.createElement('td');
      const selType = document.createElement('select'); selType.className = 'stmt-inline-select';
      [['expense', 'Expense'], ['income', 'Income']].forEach(([v, l]) => {
        const o = document.createElement('option'); o.value = v; o.textContent = l; selType.appendChild(o);
      });
      selType.value = row.type;
      selType.addEventListener('change', () => {
        row.type = selType.value;
        row.category = row.type === 'income' ? (INCOME_CATEGORIES[0]) : (window.StatementParser.classifyCategory(row.party, row.evidence, false));
        renderStatementReport();
      });
      tdType.appendChild(selType);

      const tdParty = document.createElement('td');
      const inpParty = document.createElement('input'); inpParty.type = 'text'; inpParty.className = 'stmt-inline-input';
      inpParty.style.width = '100%';
      inpParty.value = row.party || '';
      inpParty.addEventListener('change', () => { row.party = inpParty.value.trim() || row.party; renderStatementReport(); });
      tdParty.appendChild(inpParty);
      const ev = document.createElement('div'); ev.className = 'stmt-evidence';
      ev.textContent = `${row.directionReason ? '[' + row.directionReason + '] ' : ''}${row.sourceFile}: ${row.evidence}${row.utr ? ' [UTR: ' + row.utr + ']' : ''}`;
      tdParty.appendChild(ev);
      if (row.reviewReasons && row.reviewReasons.length) {
        const rr = document.createElement('div'); rr.className = 'stmt-reason';
        rr.textContent = row.reviewReasons.join(' · ');
        tdParty.appendChild(rr);
      }

      const tdCat = document.createElement('td');
      const selCat = document.createElement('select'); selCat.className = 'stmt-inline-select';
      const catChoices = row.type === 'income' ? INCOME_CATEGORIES : STMT_EXPENSE_CATEGORIES;
      for (const cn of catChoices) { const o = document.createElement('option'); o.value = cn; o.textContent = cn; selCat.appendChild(o); }
      selCat.value = catChoices.includes(row.category) ? row.category : catChoices[catChoices.length - 1];
      selCat.addEventListener('change', () => { row.category = selCat.value; renderStatementReport(); });
      tdCat.appendChild(selCat);

      const tdAmt = document.createElement('td'); tdAmt.className = 'num';
      const inpAmt = document.createElement('input'); inpAmt.type = 'number'; inpAmt.step = '0.01'; inpAmt.min = '0.01';
      inpAmt.className = 'stmt-inline-input stmt-inline-amt';
      inpAmt.value = String(row.amount);
      inpAmt.addEventListener('change', () => {
        const v = parseFloat(inpAmt.value);
        if (Number.isFinite(v) && v > 0) { row.amount = Math.round(v * 100) / 100; renderStatementReport(); }
      });
      tdAmt.appendChild(inpAmt);

      const tdSt = document.createElement('td');
      const pill = document.createElement('span');
      let pLabel = 'Verified', pCls = 'is-good';
      if (row.status === 'FAILED') { pLabel = 'Failed'; pCls = 'is-danger'; }
      else if (row.status === 'PENDING') { pLabel = 'Pending'; pCls = 'is-warn'; }
      else if (row.status === 'SELF_TRANSFER') { pLabel = 'Self'; pCls = 'is-info'; }
      else if (row.confidence === 'needs-review') { pLabel = 'Review'; pCls = 'is-warn'; }
      else if (row.confidence === 'medium') { pLabel = 'Check'; pCls = 'is-info'; }
      pill.className = 'status-pill ' + pCls;
      pill.textContent = pLabel;
      tdSt.appendChild(pill);

      tr.appendChild(tdChk); tr.appendChild(tdDate); tr.appendChild(tdType);
      tr.appendChild(tdParty); tr.appendChild(tdCat); tr.appendChild(tdAmt); tr.appendChild(tdSt);
      s.tableBody.appendChild(tr);
    }
  }
  if (s.tableSub) {
    s.tableSub.textContent = `${stmtState.transactions.length} rows extracted · ${sumData.includedCount} included in report & import`;
  }
}

function exportStatementReportCsv() {
  if (!stmtState || !stmtState.transactions.length) return;
  const rows = [['Date', 'Time', 'Type', 'Merchant/Party', 'Category', 'Classification', 'Amount', 'Currency', 'Status', 'Confidence', 'UTR', 'Included', 'SourceFile', 'SourceEvidence']];
  for (const r of stmtState.transactions) {
    rows.push([
      r.date || '', r.time || '', r.type === 'income' ? 'Income' : 'Expense', r.party || '', r.category || '',
      r.intent || '', r.amount.toFixed(2), stmtState.currency || prefs.currency,
      r.status || 'SUCCESS', r.confidence || 'high', r.utr || '',
      r.include ? 'YES' : 'NO', r.sourceFile || '', r.evidence || '',
    ]);
  }
  const csv = rows.map(r => r.map(csvCell).join(',')).join('\n');
  NativeBridge.exportFile(`spendtrack-statement-report.csv`, 'text/csv;charset=utf-8', csv, 'save');
}

function getEmbeddedImageSrc(imgId) {
  const el = $(imgId);
  if (!el || !el.getAttribute) return '';
  const src = el.getAttribute('src') || '';
  if (src.startsWith('data:')) return src;
  return src;
}

function buildStatementReportPdfHtml(stateObj, fontUrlOverride) {
  if (!stateObj) return '';
  const sd = stateObj.summary;
  const hasIssues = sd.needsReviewCount > 0 || !sd.reconciled;
  const imgSrc = getEmbeddedImageSrc(hasIssues ? 'reportSavingsAsset' : 'reportVerifiedAsset');
  const donutSvg = buildInlineDonutSvgString(sd.categories, sd.totalExpense);
  const includedRows = stateObj.transactions.filter(r => r.include);
  const fontUrl = fontUrlOverride || 'assets/NotoSans-Regular.ttf';

  const pdfHasStated = sd.hasStatedTotals || sd.statedDebits != null || sd.statedCredits != null || ((stateObj.fileReconciliations || []).length > 0);
  const recLabel = pdfHasStated
    ? (sd.reconciled
      ? 'Reconciled ✓ (Exact match with statement totals)'
      : `MISMATCH — Stated vs Parsed: Dr ${sd.statedDebits != null ? stmtFmt(sd.statedDebits) : '—'} vs ${stmtFmt(sd.totalExpense)} (Δ ${stmtFmt(sd.debitDiff || 0)})${sd.statedCredits != null ? ` · Cr ${stmtFmt(sd.statedCredits)} vs ${stmtFmt(sd.totalIncome)} (Δ ${stmtFmt(sd.creditDiff || 0)})` : ''}`)
    : 'No stated total in PDF';

  const eyebrowLabel = !sd.reconciled
    ? `${stateObj.sourceApp} · Reconciliation Review Required`
    : (pdfHasStated ? `${stateObj.sourceApp} · Reconciled Statement Audit` : `${stateObj.sourceApp} · Statement Audit`);

  const kpiCols = sd.outlierP2p ? 5 : 4;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(stateObj.sourceApp)} Statement Analysis</title>
  <style>
    @font-face {
      font-family: 'SpendTrackNoto';
      src: url('${fontUrl}') format('truetype');
      font-weight: 100 900;
      font-style: normal;
      font-display: swap;
    }
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      font-family: 'SpendTrackNoto', 'Noto Sans', 'Segoe UI', Arial, sans-serif;
      color: #111827; margin: 18px; line-height: 1.42; font-size: 11px;
    }
    .cover { display: grid; grid-template-columns: 1.6fr 1fr; border: 1px solid #d1d5db; border-radius: 10px; overflow: hidden; margin-bottom: 14px; }
    .cover-copy { padding: 16px 18px; }
    .cover-eyebrow { font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: ${sd.reconciled ? '#047857' : '#b45309'}; margin-bottom: 4px; }
    h1 { margin: 0 0 4px; font-size: 18px; }
    .cover img { width: 100%; height: 100%; object-fit: cover; max-height: 145px; display: block; }
    .rec-alert { padding: 10px 14px; border-radius: 8px; margin-bottom: 12px; font-size: 11px; border: 1px solid #f59e0b; background: #fffbeb; color: #92400e; }
    .kpis { display: grid; grid-template-columns: repeat(${kpiCols}, 1fr); gap: 8px; margin-bottom: 12px; }
    .kpi { border: 1px solid #d1d5db; border-radius: 8px; padding: 9px 10px; background: #f9fafb; }
    .kpi small { font-size: 9px; color: #6b7280; text-transform: uppercase; font-weight: 700; display: block; margin-bottom: 2px; }
    .kpi strong { font-size: 14px; font-variant-numeric: tabular-nums; display: block; white-space: nowrap; }
    .kpi div { font-size: 9.5px; color: #4b5563; margin-top: 2px; }
    .audit { display: flex; gap: 12px; flex-wrap: wrap; padding: 8px 12px; background: #f3f4f6; border-radius: 8px; margin-bottom: 14px; font-size: 10.5px; }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 14px; align-items: start; }
    .panel { border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; break-inside: avoid; }
    h3 { margin: 0 0 7px; font-size: 12.5px; color: #111827; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 10.5px; }
    th, td { border-bottom: 1px solid #e5e7eb; padding: 5px 6px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
    th { background: #f9fafb; font-size: 9.5px; text-transform: uppercase; color: #4b5563; font-weight: 700; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; overflow-wrap: normal; }
    .nowrap { white-space: nowrap; overflow-wrap: normal; }
    .pos { color: #047857; font-weight: 600; }
    .neg { color: #b91c1c; font-weight: 600; }
    .donut-wrap { display: flex; gap: 10px; align-items: center; }
    .donut-wrap svg { flex: 0 0 112px; width: 112px; height: 112px; }
    .mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; font-size: 9.5px; }
  </style></head><body>
  <div class="cover">
    <div class="cover-copy">
      <div class="cover-eyebrow">${escapeHtml(eyebrowLabel)}</div>
      <h1>Expense &amp; Savings Statement Report</h1>
      <div>Account holder: <strong>${escapeHtml(getOwnerName())}</strong></div>
      <div>Period: ${escapeHtml(sd.dateFrom || '—')} to ${escapeHtml(sd.dateTo || '—')} · Generated ${escapeHtml(todayISO())}</div>
    </div>
    ${imgSrc ? `<img src="${imgSrc}" alt="">` : ''}
  </div>
  ${!sd.reconciled ? `<div class="rec-alert"><strong>Reconciliation Warning:</strong> ${escapeHtml(recLabel)}. Review flagged rows before importing.</div>` : ''}
  <div class="kpis">
    <div class="kpi"><small>Total Credits (Received)</small><strong class="pos">${escapeHtml(stmtFmt(sd.totalIncome))}</strong><div>${sd.creditCount} credits</div></div>
    <div class="kpi"><small>Total Debits (Sent)</small><strong>${escapeHtml(stmtFmt(sd.totalExpense))}</strong><div>${sd.debitCount} debits</div></div>
    <div class="kpi"><small>Net Cash Flow</small><strong class="${sd.netSavings >= 0 ? 'pos' : 'neg'}">${escapeHtml((sd.netSavings >= 0 ? '+' : '−') + stmtFmt(Math.abs(sd.netSavings)))}</strong><div>${sd.savingsRate != null ? sd.savingsRate + '% retained' : 'No credits'}</div></div>
    <div class="kpi"><small>Transactions</small><strong>${sd.includedCount}</strong><div>${sd.daySpan}-day span · ${escapeHtml(stmtFmt(sd.avgDailySpend))}/day</div></div>
    ${sd.outlierP2p ? `<div class="kpi"><small>Everyday Spend</small><strong>${escapeHtml(stmtFmt(sd.everydaySpend))}</strong><div>Excl. ${escapeHtml(stmtFmt(sd.outlierP2p.amount))} to ${escapeHtml(sd.outlierP2p.party)}</div></div>` : ''}
  </div>
  <div class="audit">
    <span><strong>Included:</strong> ${sd.includedCount}</span>
    <span><strong>Failed skipped:</strong> ${sd.failedCount}</span>
    <span><strong>Self-transfers skipped:</strong> ${sd.selfTransferCount}</span>
    <span><strong>Duplicates removed:</strong> ${sd.duplicatesSkipped}</span>
    <span><strong>Needs review:</strong> ${sd.needsReviewCount}</span>
    <span><strong>Reconciliation:</strong> ${escapeHtml(recLabel)}</span>
  </div>
  <div class="grid2">
    <div class="panel">
      <h3>Spending by Category</h3>
      <div class="donut-wrap">
        ${donutSvg}
        <table>
          <colgroup><col style="width:52%"><col style="width:32%"><col style="width:16%"></colgroup>
          <tbody>
            ${sd.categories.map(c => `<tr><td>${escapeHtml(c.name)}</td><td class="num">${escapeHtml(stmtFmt(c.total))}</td><td class="num">${Math.round(c.share)}%</td></tr>`).join('') || '<tr><td colspan="3">No debits</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
    <div class="panel">
      <h3>Top Merchants &amp; Payees</h3>
      <table>
        <colgroup><col style="width:56%"><col style="width:14%"><col style="width:30%"></colgroup>
        <thead><tr><th>Merchant / Payee</th><th class="num">Tx</th><th class="num">Total</th></tr></thead>
        <tbody>
          ${sd.topMerchants.map(m => `<tr><td>${escapeHtml(m.name)}</td><td class="num">${m.count}</td><td class="num">${escapeHtml(stmtFmt(m.total))}</td></tr>`).join('') || '<tr><td colspan="3">No debits</td></tr>'}
        </tbody>
      </table>
    </div>
  </div>
  <div class="grid2">
    <div class="panel">
      <h3>Money Received (Credits by Sender)</h3>
      <table>
        <colgroup><col style="width:56%"><col style="width:14%"><col style="width:30%"></colgroup>
        <thead><tr><th>Sender</th><th class="num">Tx</th><th class="num">Received</th></tr></thead>
        <tbody>
          ${(sd.topSenders || []).map(sr => `<tr><td>${escapeHtml(sr.name)}</td><td class="num">${sr.count}</td><td class="num pos">+${escapeHtml(stmtFmt(sr.total))}</td></tr>`).join('') || '<tr><td colspan="3">No credits in statement</td></tr>'}
        </tbody>
      </table>
    </div>
    <div class="panel">
      <h3>Weekly Cash Flow Trend</h3>
      <table>
        <colgroup><col style="width:36%"><col style="width:22%"><col style="width:21%"><col style="width:21%"></colgroup>
        <thead><tr><th>Week</th><th class="num">Credits</th><th class="num">Debits</th><th class="num">Net</th></tr></thead>
        <tbody>
          ${(sd.weeklyTrend || []).map(w => `<tr><td class="nowrap">${escapeHtml(w.label.split('·')[1]?.trim() || w.label)}</td><td class="num pos">${escapeHtml(stmtFmt(w.credits))}</td><td class="num">${escapeHtml(stmtFmt(w.debits))}</td><td class="num ${w.net >= 0 ? 'pos' : 'neg'}">${w.net >= 0 ? '+' : '−'}${escapeHtml(stmtFmt(Math.abs(w.net)))}</td></tr>`).join('') || '<tr><td colspan="4">No dated rows</td></tr>'}
        </tbody>
      </table>
    </div>
  </div>
  <h3>Complete Itemized Transaction Ledger (${includedRows.length})</h3>
  <table>
    <colgroup>
      <col style="width:15%">
      <col style="width:8%">
      <col style="width:29%">
      <col style="width:17%">
      <col style="width:17%">
      <col style="width:14%">
    </colgroup>
    <thead><tr><th>Date &amp; Time</th><th>Type</th><th>Counterparty / Merchant</th><th>Category</th><th>UTR / Ref</th><th class="num">Amount</th></tr></thead>
    <tbody>
      ${includedRows.map(r => `<tr><td class="nowrap">${escapeHtml(r.date || '—')}${r.time ? ' ' + escapeHtml(r.time) : ''}</td><td class="nowrap">${r.type === 'income' ? 'Credit' : 'Debit'}</td><td>${escapeHtml(r.party)}</td><td>${escapeHtml(r.category)}</td><td class="mono nowrap">${escapeHtml(r.utr || '—')}</td><td class="num ${r.type === 'income' ? 'pos' : ''}">${r.type === 'income' ? '+' : ''}${escapeHtml(stmtFmt(r.amount))}</td></tr>`).join('') || '<tr><td colspan="6">No included transactions</td></tr>'}
    </tbody>
  </table>
  <p style="margin-top:14px;font-size:9.5px;color:#6b7280">Generated 100% locally by SpendTrack. Reconciliation status: ${escapeHtml(recLabel)}.</p>
  </body></html>`;
}

function exportStatementReportPdf() {
  if (!stmtState) return;
  const html = buildStatementReportPdfHtml(stmtState);
  NativeBridge.printHtml(`SpendTrack_${stmtState.sourceApp.replace(/\s+/g, '_')}_Report`, html);
}

function importVerifiedStatementRows() {
  if (!stmtState) return;
  const toImport = stmtState.transactions.filter(r => r.include && r.amount > 0 && r.date);
  const missingDate = stmtState.transactions.filter(r => r.include && !r.date).length;
  if (missingDate > 0) {
    toast(`${missingDate} included row(s) are missing a date — fill or uncheck them first.`);
    return;
  }
  if (!toImport.length) {
    toast('No checked rows ready to import.');
    return;
  }
  let added = 0;
  for (let i = 0; i < toImport.length; i++) {
    const r = toImport[i];
    expenses.push({
      id: Date.now() + i,
      amount: r.amount,
      category: r.type === 'income' ? r.category : mapStatementCategoryToLedger(r.category),
      date: r.date,
      note: `${r.party}${r.utr ? ' #' + r.utr.slice(-6) : ''}`.slice(0, 90),
      type: r.type === 'income' ? 'income' : 'expense',
      payMethod: r.sourceApp === 'Google Pay' ? 'UPI' : (r.sourceApp === 'PhonePe' ? 'UPI' : 'Bank'),
      intent: r.type === 'income' ? 'Income' : (r.intent || 'Want'),
      utr: r.utr || '',
    });
    added++;
  }
  if (stmtState.currency && prefs.currency !== stmtState.currency) {
    prefs.currency = stmtState.currency;
    savePrefs();
    moneyFmt.recompile();
  }
  saveExpenses();
  selectedMonth = monthOf(toImport[0].date);
  NativeBridge.haptic('success');
  renderAll();
  switchTab('overview');
  toast(`Imported ${added} verified statement entries.`);
}

async function handleBrowserStatementFiles(fileList) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  setStmtStatus(`Reading ${files.length} file(s) locally…`);
  const extracted = [];
  for (const f of files) {
    const name = f.name || 'statement';
    const lower = name.toLowerCase();
    try {
      if (lower.endsWith('.pdf') || f.type === 'application/pdf') {
        const buf = await f.arrayBuffer();
        const lines = await window.StatementParser.extractPdfTextInBrowser(buf);
        if (lines.length < 3) {
          extracted.push({ name, kind: 'pdf', method: 'pdf-text', error: 'No selectable text found (likely a scanned PDF). Use the Android app for offline OCR, or paste text below.' });
        } else {
          extracted.push({ name, kind: 'pdf', method: 'pdf-text', pages: 1, charCount: lines.join('\n').length, lines, rawText: lines.join('\n') });
        }
      } else if (lower.endsWith('.csv') || lower.endsWith('.txt') || f.type.startsWith('text/')) {
        const text = await f.text();
        const lines = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
        extracted.push({ name, kind: lower.endsWith('.csv') ? 'csv' : 'text', method: lower.endsWith('.csv') ? 'csv' : 'plain-text', pages: 1, charCount: text.length, lines, rawText: text });
      } else if (f.type.startsWith('image/')) {
        extracted.push({ name, kind: 'image', method: 'image-ocr', error: 'Screenshot OCR runs offline inside the SpendTrack Android APK. On desktop browser, upload the PDF/CSV statement or paste copied text.' });
      }
    } catch (err) {
      extracted.push({ name, kind: 'pdf', error: err.message || 'Could not read file.' });
    }
  }
  processExtractedFilesPayload({ files: extracted });
}

function bindStatementScanner() {
  const s = getStmtEls();
  if (s.heroScanBtn) s.heroScanBtn.addEventListener('click', () => switchTab('scanner'));
  if (s.pickBtn) {
    s.pickBtn.addEventListener('click', () => {
      NativeBridge.haptic('light');
      if (NativeBridge.isNative() && window.SpendTrackNative.pickStatementFiles) {
        setStmtStatus('Opening file picker…');
        window.SpendTrackNative.pickStatementFiles();
      } else if (s.fileInput) {
        s.fileInput.click();
      }
    });
  }
  if (s.fileInput) {
    s.fileInput.addEventListener('change', () => {
      if (s.fileInput.files && s.fileInput.files.length) handleBrowserStatementFiles(s.fileInput.files);
      s.fileInput.value = '';
    });
  }
  if (s.pasteToggle && s.pasteBox) {
    s.pasteToggle.addEventListener('click', () => {
      s.pasteBox.hidden = !s.pasteBox.hidden;
      if (!s.pasteBox.hidden && s.pasteArea) s.pasteArea.focus();
    });
  }
  if (s.analyzePasteBtn && s.pasteArea) {
    s.analyzePasteBtn.addEventListener('click', () => {
      const text = (s.pasteArea.value || '').trim();
      if (!text) { toast('Paste statement text first.'); return; }
      const lines = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      processExtractedFilesPayload({ files: [{ name: 'Pasted statement', kind: 'text', method: 'pasted-text', pages: 1, charCount: text.length, lines, rawText: text }] });
    });
  }
  if (s.sampleBtn) {
    s.sampleBtn.addEventListener('click', () => {
      const lines = STMT_SAMPLE_TEXT.split('\n');
      processExtractedFilesPayload({ files: [{ name: 'PhonePe_Dec2026_Sample.pdf', kind: 'pdf', method: 'pdf-text', pages: 1, charCount: STMT_SAMPLE_TEXT.length, lines, rawText: STMT_SAMPLE_TEXT }] });
    });
  }
  if (s.importBtn) s.importBtn.addEventListener('click', importVerifiedStatementRows);
  if (s.exportPdfBtn) s.exportPdfBtn.addEventListener('click', exportStatementReportPdf);
  if (s.exportCsvBtn) s.exportCsvBtn.addEventListener('click', exportStatementReportCsv);
  if (s.clearBtn) s.clearBtn.addEventListener('click', () => { stmtState = null; renderStatementReport(); setStmtStatus(''); });
  if (s.selectAllBtn) {
    s.selectAllBtn.addEventListener('click', () => {
      if (!stmtState) return;
      stmtState.transactions.forEach(r => { if (r.status === 'SUCCESS') r.include = true; });
      renderStatementReport();
    });
  }
  if (s.unselectFlaggedBtn) {
    s.unselectFlaggedBtn.addEventListener('click', () => {
      if (!stmtState) return;
      stmtState.transactions.forEach(r => { if (r.confidence === 'needs-review' || r.status !== 'SUCCESS') r.include = false; });
      renderStatementReport();
    });
  }

  if (typeof window !== 'undefined') {
    window.__onStatementProgress = (msg) => setStmtStatus(msg);
    window.__onStatementExtracted = (jsonStr) => processExtractedFilesPayload(jsonStr);
  }
}

initTheme();
bindEvents();
bindStatementScanner();
initTableToggles();
switchTab(activeTab);
renderAll();

if (prefs.pinCode && prefs.pinCode.length === 4) {
  lockApp();
  NativeBridge.requestDeviceAuth();
}

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof location !== 'undefined' && /^https?:/.test(location.protocol) && location.hostname !== 'appassets.androidplatform.net') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
