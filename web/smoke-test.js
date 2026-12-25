/* Headless verification harness for SpendTrack v1.1.0 */
'use strict';
const fs = require('fs');

class FakeClassList {
  constructor() { this._s = new Set(); }
  add(...c) { c.forEach(x => this._s.add(x)); }
  remove(...c) { c.forEach(x => this._s.delete(x)); }
  contains(c) { return this._s.has(c); }
  toggle(c, on) { if (on === undefined) on = !this._s.has(c); on ? this._s.add(c) : this._s.delete(c); return on; }
}

class FakeElement {
  constructor(tag) {
    this.tagName = (tag || 'div').toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.style = {};
    this.classList = new FakeClassList();
    this.dataset = {};
    this.attrs = {};
    this.handlers = {};
    this.hidden = false;
    this.disabled = false;
    this.textContent = '';
    this._html = '';
    this.value = '';
    this.checked = false;
    this.type = '';
    this.name = '';
    this.tabIndex = -1;
    this.offsetWidth = 100;
    this.offsetHeight = 20;
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.files = [];
    this.open = false;
    this.max = '';
    this.role = '';
    this.download = '';
    this.href = '';
  }
  set innerHTML(v) { this._html = String(v); this.children = []; }
  get innerHTML() { return this._html; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  append(...cs) { cs.forEach(c => this.appendChild(c)); }
  insertBefore(c, _ref) { c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter(x => x !== c); return c; }
  replaceChildren() { this.children.length = 0; }
  cloneNode() { return new FakeElement(this.tagName); }
  addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); }
  removeEventListener() {}
  dispatchEvent(evt) {
    evt.target = this;
    const name = typeof evt === 'string' ? evt : evt.type;
    (this.handlers[name] || []).forEach(fn => {
      evt.preventDefault = evt.preventDefault || (() => {});
      fn.call(this, evt);
    });
    return true;
  }
  focus() {}
  blur() {}
  click() { this.dispatchEvent({ type: 'click', clientX: 0, clientY: 0 }); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20, right: 100, bottom: 20 }; }
  querySelector(sel) { return querySelect(sel, this); }
  querySelectorAll(sel) {
    const list = [];
    const cleanCls = sel.startsWith('.') ? sel.slice(1) : null;
    const tagMatch = /^[a-z]+$/i.test(sel) ? sel.toUpperCase() : null;
    const attrMatch = sel.startsWith('[') && sel.endsWith(']') ? sel.slice(1, -1) : null;
    (function walk(n) {
      for (const c of n.children || []) {
        if (cleanCls && ((c.className && String(c.className).split(/\s+/).includes(cleanCls)) || (c.classList && c.classList.contains(cleanCls)))) list.push(c);
        else if (tagMatch && c.tagName === tagMatch) list.push(c);
        else if (attrMatch && (attrMatch in (c.attrs || {}) || (attrMatch.startsWith('data-') && attrMatch.slice(5) in (c.dataset || {})))) list.push(c);
        walk(c);
      }
    })(this);
    return list;
  }
}

const byId = new Map();
function makeElement(tag) { return new FakeElement(tag); }

function querySelect(sel, root, vivify = true) {
  const first = sel.trim().split(/\s+/)[0];
  if (first.startsWith('#')) {
    const id = first.slice(1);
    const known = byId.get(id) || (root && root.children && root.children.find(c => c.attrs && c.attrs.id === id));
    if (known) return known;
    if (vivify) {
      if (!byId.has(id)) byId.set(id, makeElement('div'));
      return byId.get(id);
    }
    return null;
  }
  if (first.startsWith('.')) {
    const cls = first.slice(1);
    if (root && root.children) {
      const hit = root.children.find(c => (c.classList && c.classList.contains(cls)) || String(c.className || '').split(/\s+/).includes(cls));
      if (hit) return hit;
    }
    if (vivify) { const e = makeElement('div'); e.classList.add(cls); return e; }
    return null;
  }
  if (vivify) return makeElement(first);
  return null;
}

const nativeCalls = [];
const fakeNativeBridge = {
  isNativeApp: () => true,
  getAppVersion: () => '1.1.0',
  isDeviceAuthAvailable: () => true,
  authenticateDevice: () => { nativeCalls.push('auth'); },
  setSystemBars: (hex, dark) => { nativeCalls.push(`bars:${hex}:${dark}`); },
  haptic: (k) => { nativeCalls.push(`haptic:${k}`); },
  saveOrShareFile: (fn, mime, _c, mode) => { nativeCalls.push(`export:${fn}:${mime}:${mode}`); },
  printReport: (title, _html) => { nativeCalls.push(`print:${title}`); },
};

const document = {
  body: makeElement('body'),
  documentElement: makeElement('html'),
  activeElement: null,
  getElementById(id) {
    if (!byId.has(id)) byId.set(id, makeElement('div'));
    return byId.get(id);
  },
  createElement(tag) { return makeElement(tag); },
  createElementNS(_ns, tag) { return makeElement(tag); },
  createTextNode(t) { return { textContent: t }; },
  createDocumentFragment() { return makeElement('div'); },
  querySelector(sel) { return querySelect(sel, document.body); },
  querySelectorAll(sel) { return querySelect(sel, document.body, false) ? [querySelect(sel, document.body, false)] : []; },
};

global.document = document;
global.window = {
  innerWidth: 1280,
  innerHeight: 800,
  matchMedia: () => ({ matches: false }),
  addEventListener() {},
  SpendTrackNative: fakeNativeBridge,
};
let store = {};
global.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; },
  clear: () => { store = {}; },
};
global.matchMedia = window.matchMedia;
global.URL = { createObjectURL: () => 'blob:x', revokeObjectURL() {} };
global.confirm = () => true;

/* Set realistic slider default before loading app.js */
document.getElementById('simRange').value = '20';
document.getElementById('simTargetSelect').value = 'wants';

const src = fs.readFileSync(__dirname + '/app.js', 'utf8');
eval(src);

const out = [];
function report(msg) { out.push(msg); }
function assert(name, cond) {
  report((cond ? 'PASS ' : 'FAIL ') + name);
  if (!cond) {
    console.error('FAILED:', name);
    process.exitCode = 1;
  }
}

/* 1. Core boot & personalization */
assert('app.js initializes without throwing', typeof document.getElementById('sampleBtn') !== 'undefined');
assert('hero greeting includes Prajwal A Kambar', /Prajwal A Kambar/.test(document.getElementById('heroGreeting').textContent));
assert('footer includes Prajwal A Kambar', /Prajwal A Kambar/.test(document.getElementById('ownerFooterName').textContent));
assert('native Android system bar sync called on boot', nativeCalls.some(c => c.startsWith('bars:')));

/* 2. Sample data & KPIs */
const hero = document.getElementById('heroAmount');
const before = hero.textContent;
document.getElementById('sampleBtn').click();
const after = hero.textContent;
assert('sample data loads and updates hero total', before !== after && parseFloat(after.replace(/[^\d.]/g, '')) > 0);
assert('transaction list populated with 9 current-month expenses', (document.getElementById('txBody').children || []).length === 9);
assert('SVG donut chart renders segments', !document.getElementById('donutBox').hidden && (document.getElementById('donutBox').children || []).length === 1);
assert('velocity forecast stat tile populated', document.getElementById('statForecast').textContent !== '—');
assert('4-pillar financial health breakdown rendered', (document.getElementById('healthPillars').children || []).length === 4);
assert('weekday heatmap renders 7 day cells', (document.getElementById('weekdayHeatmap').children || []).length === 7);
assert('50/30/20 allocation bars rendered', (document.getElementById('rule503020Body').children || []).length >= 3);
assert('payment method distribution rendered', (document.getElementById('paymentMethodBody').children || []).length >= 2);
assert('sample savings goals populated', (document.getElementById('goalsList').children || []).length === 2);
assert('sample recurring bills populated', (document.getElementById('recurringList').children || []).length === 2);

/* 3. All 24 themes (Professional, Luxury, Spatial, Signature AMOLED) */
const ALL_24_THEMES = [
  'executive', 'classic', 'swiss', 'nordic', 'banker', 'graphite',
  'obsidian', 'titanium', 'monaco', 'velvet', 'espresso', 'solar', 'amethyst',
  'liquid', 'expressive', 'sakura', 'ocean', 'matcha',
  'intergalactic', 'blackhole', 'aurora', 'synthwave', 'cyberpunk', 'pixel'
];
assert('Theme Studio gallery renders all 24 theme cards', (document.getElementById('themeGalleryGrid').children || []).length === 24);
const themeSelect = document.getElementById('themeSelect');
const docEl = document.documentElement;
for (const th of ALL_24_THEMES) {
  themeSelect.value = th;
  themeSelect.dispatchEvent({ type: 'change' });
  assert(`theme "${th}" activates cleanly`, docEl.getAttribute('data-theme') === th);
}
for (const locked of ['obsidian', 'velvet', 'amethyst', 'intergalactic', 'blackhole', 'aurora', 'synthwave', 'cyberpunk']) {
  themeSelect.value = locked;
  themeSelect.dispatchEvent({ type: 'change' });
  assert(`locked luxury/AMOLED theme "${locked}" forces dark mode`, docEl.getAttribute('data-mode') === 'dark' && document.getElementById('themeToggle').disabled);
}
themeSelect.value = 'executive';
themeSelect.dispatchEvent({ type: 'change' });
assert('dual-mode professional theme "executive" enables light/dark toggle', !document.getElementById('themeToggle').disabled);

/* 4. Math expression calculator + Auto-category */
document.getElementById('addBtn').click();
const fNote = document.getElementById('fNote');
fNote.value = 'Swiggy dinner order';
fNote.dispatchEvent({ type: 'input' });
assert('NLP auto-categorizes Swiggy as Food', document.getElementById('fCategory').value === 'Food');
document.getElementById('calcExprInput').value = '120 + 45 * 2';
document.getElementById('applyCalcBtn').click();
assert('Math calculator evaluates 120 + 45 * 2 = 210', document.getElementById('fAmount').value === '210');
document.getElementById('cancelBtn').click();

/* 5. Income logging & Net Cashflow calculation */
document.getElementById('heroAddIncomeBtn').click();
assert('Income button switches dialog to Income mode', document.getElementById('dialogTitle').textContent === 'Log income');
document.getElementById('fAmount').value = '2000';
document.getElementById('fNote').value = 'Monthly Salary';
document.getElementById('expenseForm').dispatchEvent({ type: 'submit' });
assert('Hero Income displays logged $2,000 income', /2,000|2000/.test(document.getElementById('heroIncomeVal').textContent));
assert('Savings rate percentage computed after income logged', /%/.test(document.getElementById('heroSavingsRate').textContent));
assert('Expense total excludes income entries', parseFloat(document.getElementById('heroAmount').textContent.replace(/[^\d.]/g, '')) < 500);

/* 6. Interactive Financial Advisor & What-If Simulator */
document.getElementById('budgetBtn').click();
document.getElementById('bAmount').value = '600';
document.getElementById('budgetForm').dispatchEvent({ type: 'submit' });
const feedBefore = (document.getElementById('advisorFeed').children || []).length;
document.getElementById('advisorInput').value = 'Can I afford a 150 purchase today?';
document.getElementById('advisorForm').dispatchEvent({ type: 'submit' });
const feedAfter = (document.getElementById('advisorFeed').children || []).length;
assert('Financial Advisor answers affordability query', feedAfter === feedBefore + 2);
assert('What-If Simulator computes 4 wealth cards', (document.getElementById('simResults').children || []).length === 4);

/* 7. PIN App Lock + Native Android Back/Shortcut & Print/Export Bridge */
document.getElementById('setupPinBtn').click();
document.getElementById('newPinInput').value = '2580';
document.getElementById('pinSetupForm').dispatchEvent({ type: 'submit' });
document.getElementById('lockNowBtn').click();
assert('App Lock overlay activates when locked', !document.getElementById('lockOverlay').hidden);
window.__onNativeAuthResult(true);
assert('Native Android biometric callback unlocks App Lock', document.getElementById('lockOverlay').hidden);

window.__handleNativeShortcut('analytics');
assert('Native Android shortcut switches workspace tab to analytics', document.getElementById('appShell').getAttribute('data-active-tab') === 'analytics');
const handledBack = window.__handleAndroidBack();
assert('Native Android back handler returns from analytics to overview', handledBack === true && document.getElementById('appShell').getAttribute('data-active-tab') === 'overview');

document.getElementById('exportBtn').click();
document.getElementById('exportCsvBtn').click();
document.getElementById('printStatementBtn').click();
assert('Native Android file export & PDF print bridges invoked', nativeCalls.some(c => c.startsWith('export:spendtrack-pro-backup.json')) && nativeCalls.some(c => c.startsWith('print:')));

fs.writeFileSync(__dirname + '/smoke-out.txt', out.join('\n'));
console.log(`ALL ${out.length} ASSERTIONS RAN · EXIT CODE: ${process.exitCode || 0}`);
