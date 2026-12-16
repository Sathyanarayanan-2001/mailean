/* Suite client v1.0.0. One copy lives in each app at sathyanarayanan-2001.github.io; the master copy is
   in the hub repo (src/suite-client.js). Edit it there and copy it out, so no app loads code from
   another repo while running.
   What it does: the Ctrl+K palette, routing a typed line to the right app, the ?add= / ?q= / ?share=
   launch contract with a one-time token, and the one-line status each app shows on the Hub.
   What it never does: make a network request, open another app's database, or read any storage key
   outside "suite:v1:". */
(function (root) {
  'use strict';
  const NS = 'suite:v1:';
  const VERSION = '1.0.0';
  const MAX_ADD = 300;
  const MAX_SHARE = 2000;
  const NONCE_MS = 30000;

  // Apps in Alt+1..9 order. "accepts" lists the launch kinds each app handles today; others just open.
  const APPS = [
    { id: 'day-ledger', name: 'Day ledger', words: ['log', 'time', 'did'], accepts: ['add'], hash: '#log', verb: 'Log' },
    { id: 'expense-ledger', name: 'Expense ledger', words: ['spend', 'spent', 'paid', 'exp'], accepts: ['add'], hash: '#entry', verb: 'Add expense' },
    { id: 'wrapnote', name: 'WrapNote', words: ['note', 'mom', 'minutes'], accepts: ['add'], hash: '', verb: 'New minutes' },
    { id: 'vidledger', name: 'VidLedger', words: ['video', 'yt'], accepts: ['add', 'share'], hash: '#/add', verb: 'Add video' },
    { id: 'mailean', name: 'Mailean', words: ['mail'], accepts: [], hash: '', verb: 'Open' },
    { id: 'omnishelf', name: 'OmniShelf', words: ['book', 'read'], accepts: [], hash: '', verb: 'Open' },
    { id: 'anagrid', name: 'AnaGrid', words: ['grid'], accepts: [], hash: '', verb: 'Open' },
    { id: 'vaulment', name: 'Vaulment', words: ['vault'], accepts: ['q'], hash: '#/vault', verb: 'Search vault' },
    { id: 'prompt-builder', name: 'Prompt Builder', words: ['prompt'], accepts: [], hash: '', verb: 'Open' },
  ];
  const HUB = { id: 'hub', name: 'Hub' };
  const byId = (id) => APPS.find((a) => a.id === id) || (id === 'hub' ? HUB : null);

  // ---------- storage (only suite:v1: keys) ----------
  function lsGet(key, fallback) {
    try {
      const raw = root.localStorage.getItem(NS + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }
  function lsSet(key, value) {
    try {
      root.localStorage.setItem(NS + key, JSON.stringify(value));
      return true;
    } catch (e) {
      // Storage full or blocked: the app still works, only the Hub misses this update.
      if (root.console) root.console.warn('Suite: could not save ' + key + ': ' + e.message);
      return false;
    }
  }
  function lsDel(key) {
    try { root.localStorage.removeItem(NS + key); } catch (e) { /* nothing stored, nothing to remove */ }
  }

  // Vaulment may move to its own origin (backlog SEC-1); the Hub's settings store its address.
  function vaulmentBase() {
    const v = lsGet('vaulment-url', '');
    return typeof v === 'string' && /^https:\/\/[a-z0-9-]+\.github\.io\/[\w-]+\/$/i.test(v) ? v : '/vaulment/';
  }
  function appUrl(id) {
    return id === 'vaulment' ? vaulmentBase() : '/' + id + '/';
  }

  // ---------- dates: ISO weeks (Monday start) and April-March financial years ----------
  const pad = (n) => String(n).padStart(2, '0');
  function ymd(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) throw new Error('Not a date: ' + s);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  function isoWeek(s) {
    const [y, mo, d] = ymd(s);
    const t = Date.UTC(y, mo - 1, d);
    const dow = (new Date(t).getUTCDay() + 6) % 7;
    const thu = t + (3 - dow) * 86400000; // the Thursday of the week decides the ISO year
    const isoYear = new Date(thu).getUTCFullYear();
    const week = 1 + Math.floor((thu - Date.UTC(isoYear, 0, 1)) / (7 * 86400000));
    return { year: isoYear, week, label: 'CW' + pad(week) };
  }
  function fyLabel(s) {
    const [y, mo] = ymd(s);
    const start = mo >= 4 ? y : y - 1;
    return 'FY ' + start + '-' + pad((start + 1) % 100);
  }

  // ---------- money: whole paise, never floating-point rupees ----------
  function toPaise(text) {
    const s = String(text == null ? '' : text).replace(/[₹\s]/g, '').replace(/^(rs\.?|inr)/i, '');
    if (!/^\d[\d,]*(\.\d{1,2})?(\+\d[\d,]*(\.\d{1,2})?)*$/.test(s)) return null;
    let total = 0;
    for (const part of s.split('+')) {
      const bits = part.replace(/,/g, '').split('.');
      total += Number(bits[0]) * 100 + Number((bits[1] || '').padEnd(2, '0'));
    }
    return Number.isSafeInteger(total) && total > 0 ? total : null;
  }
  function formatINR(paise) {
    const neg = paise < 0;
    const a = Math.abs(paise);
    const r = String(Math.floor(a / 100));
    const grouped = r.length <= 3 ? r : r.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + r.slice(-3);
    return (neg ? '−' : '') + '₹' + grouped + '.' + pad(a % 100);
  }

  // ---------- routing ----------
  const YT = /(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|live\/|playlist\?[^\s]*list=)|youtu\.be\/)[\w-]+[^\s]*/i;
  const TIME_RANGE = /(^|\s)\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?\s*(?:-|–|to)\s*\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)?(\s|$)/i;
  const DURATION = /(^|\s)\d+(?:\.\d+)?\s*(?:h|hr|hrs|hour|hours|m|min|mins|minutes)(\s|$)/i;
  const MONEY = /(^|\s)(?:₹|rs\.?\s?|inr\s?)?\d[\d,]*(?:\.\d{1,2})?(?:\+\d[\d,]*(?:\.\d{1,2})?)*(\s|$)/i;
  const MONEY_WORDS = ['cash', 'upi', 'card', 'neft', 'imps', 'hdfc', 'uco', 'indian', 'paytm', 'railone'];

  function looksLikeExpense(text) {
    if (!MONEY.test(text) || !/[a-z]/i.test(text.replace(/rs\.?|inr/gi, ''))) return false;
    const words = text.split(' ');
    const amount = words.some((w) => /^(₹|rs\.?|inr)?\d/i.test(w) && toPaise(w) !== null);
    if (!amount) return false;
    // A bare number is money only in a short line that is not a year ("Tea 20" yes, "Review CEA 2023 code" no).
    const marked = /₹|\brs\.?\s?\d|\binr\s?\d|\d\+\d/i.test(text) || words.some((w) => MONEY_WORDS.includes(w.toLowerCase()));
    const shortAndNotYear = words.length <= 3 && !/(^|\s)(19|20)\d\d(\s|$)/.test(text);
    return marked || shortAndNotYear;
  }

  function launchUrl(id, kind, text) {
    const app = byId(id);
    if (id === 'vaulment') return vaulmentBase() + '#/vault' + (text ? '?q=' + encodeURIComponent(text) : '');
    const q = kind && text ? '?' + kind + '=' + encodeURIComponent(text) : '';
    return appUrl(id) + q + (app && app.hash ? app.hash : '');
  }

  // Returns the best action first. Nothing is guessed: an unmatched line only offers to open apps.
  function route(input) {
    const text = String(input == null ? '' : input).trim().replace(/\s+/g, ' ');
    if (!text) return [];
    const out = [];
    const push = (id, kind, arg, label) => out.push({ app: id, kind: kind || null, text: arg || '', label, url: launchUrl(id, kind, arg) });

    const yt = text.match(YT);
    if (yt) push('vidledger', 'add', yt[0], 'Add video to VidLedger');

    const sp = text.indexOf(' ');
    const first = (sp < 0 ? text : text.slice(0, sp)).toLowerCase();
    const rest = sp < 0 ? '' : text.slice(sp + 1);
    const pref = APPS.find((a) => a.words.includes(first));
    if (pref && !out.length) {
      const kind = pref.accepts.includes('add') ? 'add' : pref.accepts.includes('q') ? 'q' : null;
      if (kind && rest) push(pref.id, kind, rest, pref.verb + ' in ' + pref.name);
      else push(pref.id, null, '', 'Open ' + pref.name);
    }
    if (!out.length && (TIME_RANGE.test(text) || DURATION.test(text))) push('day-ledger', 'add', text, 'Log in Day ledger');
    if (!out.length && looksLikeExpense(text)) push('expense-ledger', 'add', text, 'Add to Expense ledger');

    const lower = text.toLowerCase();
    for (const a of APPS) {
      if (out.some((o) => o.app === a.id)) continue;
      if (a.name.toLowerCase().includes(lower) || a.id.includes(lower)) push(a.id, null, '', 'Open ' + a.name);
    }
    if (!out.length) push('vaulment', 'q', text, 'Search Vaulment for "' + text.slice(0, 40) + '"');
    return out;
  }

  // ---------- one-time token: only the palette's own Enter saves without asking ----------
  function randomHex(bytes) {
    const a = new Uint8Array(bytes);
    root.crypto.getRandomValues(a);
    return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function issueNonce(now) {
    const n = randomHex(16);
    lsSet('nonce', { n, exp: (now == null ? Date.now() : now) + NONCE_MS });
    return n;
  }
  function consumeNonce(n, now) {
    const saved = lsGet('nonce', null);
    lsDel('nonce'); // one use, matched or not
    const t = now == null ? Date.now() : now;
    return !!(saved && typeof n === 'string' && n.length === 32 && saved.n === n && t <= saved.exp);
  }

  function parseLaunch(search) {
    const p = new URLSearchParams(search || '');
    let kind = null;
    let text = '';
    if (p.has('add')) { kind = 'add'; text = p.get('add').slice(0, MAX_ADD); }
    else if (p.has('q')) { kind = 'q'; text = p.get('q').slice(0, MAX_ADD); }
    // A share target (GET) adds title/text/url to the app's own address, so any of them means a share.
    else if (p.has('share') || p.has('text') || p.has('url') || p.has('title')) {
      kind = 'share';
      text = ['title', 'text', 'url'].map((k) => p.get(k)).filter(Boolean).join(' ').slice(0, MAX_SHARE);
    }
    return kind ? { kind, text, n: p.get('n') } : null;
  }

  let current = null; // { id, handler }
  // handler({ kind, text, trusted }) runs for the page's own URL and for later launches into an open window.
  function takeLaunch(appId, handler) {
    current = { id: appId, handler };
    const run = (search) => {
      const r = parseLaunch(search);
      if (!r) return;
      const trusted = r.n ? consumeNonce(r.n) : false;
      try { handler({ kind: r.kind, text: r.text, trusted }); } catch (e) { showError(e); }
    };
    const loc = root.location;
    const initial = loc.search;
    if (parseLaunch(initial)) {
      // Drop the query first, so a reload or Back never repeats the action.
      root.history.replaceState(root.history.state, '', loc.pathname + loc.hash);
      run(initial);
    }
    if ('launchQueue' in root) {
      let skip = initial || null; // the first launch params repeat the URL already handled above
      root.launchQueue.setConsumer((lp) => {
        if (!lp || !lp.targetURL) return;
        const u = new URL(lp.targetURL);
        if (u.origin !== loc.origin) return;
        if (skip !== null && u.search === skip) { skip = null; return; }
        skip = null;
        run(u.search);
      });
    }
  }

  // ---------- status line for the Hub (counts and short phrases only) ----------
  let channel = null;
  function ping(type, app) {
    try {
      if (!channel && 'BroadcastChannel' in root) {
        channel = new root.BroadcastChannel('suite:v1');
        if (channel.unref) channel.unref(); // Node test runs only: an open channel would keep the process alive
      }
      if (channel) channel.postMessage({ type, app });
    } catch (e) { /* no channel: the Hub still sees the storage event */ }
  }
  function cleanStatus(s) {
    if (!s || typeof s !== 'object') return null;
    const tone = ['ok', 'due', 'warn'].includes(s.tone) ? s.tone : 'ok';
    const badge = Number.isInteger(s.badge) && s.badge >= 0 && s.badge < 100000 ? s.badge : null;
    const href = typeof s.href === 'string' && /^#[\w/-]*$/.test(s.href) ? s.href : '';
    return { v: 1, at: typeof s.at === 'string' ? s.at.slice(0, 40) : '', line: String(s.line == null ? '' : s.line).slice(0, 80), badge, tone, href };
  }
  function status(appId, s) {
    if (!byId(appId) || appId === 'vaulment') return false; // Vaulment never writes shared keys
    const v = cleanStatus(Object.assign({}, s, { at: new Date().toISOString() }));
    const ok = lsSet('status:' + appId, v);
    if (ok) ping('status', appId);
    return ok;
  }
  function readStatus(appId) { return cleanStatus(lsGet('status:' + appId, null)); }

  // ---------- Hub settings: a fixed list of keys ----------
  const SETTINGS = { clipboard: false, 'vaulment-url': '' };
  function setting(key) {
    if (!(key in SETTINGS)) throw new Error('Unknown setting ' + key);
    const v = lsGet('set:' + key, SETTINGS[key]);
    return typeof v === typeof SETTINGS[key] ? v : SETTINGS[key];
  }
  function setSetting(key, value) {
    if (!(key in SETTINGS) || typeof value !== typeof SETTINGS[key]) throw new Error('Bad setting ' + key);
    if (key === 'vaulment-url') return lsSet('vaulment-url', value);
    return lsSet('set:' + key, value);
  }
  // Removes every suite:v1: key on this device. Other keys are left exactly as they are.
  function forget() {
    const ls = root.localStorage;
    const keys = [];
    for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k && k.startsWith(NS)) keys.push(k); }
    keys.forEach((k) => ls.removeItem(k));
    return keys.length;
  }

  // ---------- use ranking: app ids only, never typed text ----------
  function bump(appId, now) {
    const f = lsGet('frecency', {});
    const e = f[appId] && typeof f[appId] === 'object' ? f[appId] : { n: 0, t: 0 };
    f[appId] = { n: Math.min(e.n + 1, 1000), t: now == null ? Date.now() : now };
    lsSet('frecency', f);
  }
  function score(entry, now) {
    if (!entry) return 0;
    const days = Math.max(0, ((now == null ? Date.now() : now) - entry.t) / 86400000);
    return entry.n * Math.pow(0.5, days / 14);
  }
  function ranked(now) {
    const f = lsGet('frecency', {});
    return APPS.slice().sort((a, b) => score(f[b.id], now) - score(f[a.id], now) || APPS.indexOf(a) - APPS.indexOf(b));
  }

  // Runs an action: in this app it calls the handler directly; elsewhere it opens a link with a fresh token.
  function go(action) {
    if (!action) return;
    bump(action.app);
    if (current && action.app === current.id && action.kind && action.app !== 'vaulment') {
      try { current.handler({ kind: action.kind, text: action.text, trusted: true }); } catch (e) { showError(e); }
      return;
    }
    let url = action.url;
    if (action.kind && action.app !== 'vaulment') {
      const n = issueNonce();
      url = url.replace(/(\?[^#]*)/, '$1&n=' + n);
    }
    root.location.assign(url);
  }

  // ---------- the Ctrl+K palette (styles set through the CSSOM, so strict CSPs allow it) ----------
  let ui = null;
  function css(el, o) { Object.assign(el.style, o); return el; }
  function make(tag, text) { const el = root.document.createElement(tag); if (text != null) el.textContent = text; return el; }
  function isDark() {
    const doc = root.document;
    const bg = root.getComputedStyle(doc.body || doc.documentElement).backgroundColor;
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg || '');
    if (m && !/,\s*0\)$/.test(bg)) return (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) < 128;
    return !!(root.matchMedia && root.matchMedia('(prefers-color-scheme: dark)').matches);
  }
  function showError(e) {
    if (root.console) root.console.error(e);
    if (ui && ui.hint) ui.hint.textContent = 'Could not run that: ' + (e && e.message ? e.message : e);
  }
  function build() {
    const doc = root.document;
    const dark = isDark();
    const c = dark ? { bg: '#1b2230', fg: '#e8ecf2', mute: '#9aa4b2', line: '#334155', pick: '#24324a' } : { bg: '#ffffff', fg: '#111827', mute: '#5b6472', line: '#d6dbe3', pick: '#e8eef8' };
    const scrim = css(make('div'), { position: 'fixed', inset: '0', background: 'rgba(0,0,0,.35)', zIndex: '2147483646', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: '12vh' });
    const box = css(make('div'), { width: 'min(560px, 92vw)', background: c.bg, color: c.fg, border: '1px solid ' + c.line, borderRadius: '12px', boxShadow: '0 12px 40px rgba(0,0,0,.3)', font: '15px/1.4 system-ui, sans-serif', overflow: 'hidden' });
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Suite palette');
    const input = css(make('input'), { width: '100%', boxSizing: 'border-box', border: '0', borderBottom: '1px solid ' + c.line, padding: '14px 16px', font: 'inherit', fontSize: '16px', background: 'transparent', color: c.fg, outline: 'none' });
    input.setAttribute('aria-label', 'Type a command');
    input.setAttribute('placeholder', 'Type: 2-3:30 report · Tea 20 cash · a YouTube link · vault passport');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-controls', 'suite-palette-list');
    const list = css(make('ul'), { listStyle: 'none', margin: '0', padding: '6px', maxHeight: '50vh', overflowY: 'auto' });
    list.id = 'suite-palette-list';
    list.setAttribute('role', 'listbox');
    const hint = css(make('div'), { padding: '8px 16px', fontSize: '12.5px', color: c.mute, borderTop: '1px solid ' + c.line });
    box.append(input, list, hint);
    scrim.append(box);
    ui = { scrim, input, list, hint, colors: c, items: [], sel: 0 };
    scrim.addEventListener('mousedown', (e) => { if (e.target === scrim) close(); });
    input.addEventListener('input', render);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = ui.items.length;
        if (n) ui.sel = (ui.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
        paint();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const a = ui.items[ui.sel];
        close();
        go(a);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    });
  }
  function render() {
    const text = ui.input.value;
    ui.items = text.trim() ? route(text) : ranked().map((a) => ({ app: a.id, kind: null, text: '', label: 'Open ' + a.name, url: launchUrl(a.id) }));
    ui.sel = 0;
    paint();
  }
  function paint() {
    const { list, items, colors } = ui;
    list.textContent = '';
    items.forEach((a, i) => {
      const li = css(make('li'), { padding: '9px 12px', borderRadius: '8px', cursor: 'pointer', background: i === ui.sel ? colors.pick : 'transparent', display: 'flex', justifyContent: 'space-between', gap: '12px' });
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === ui.sel));
      const left = make('span', a.label);
      const right = css(make('span', a.text ? a.text.slice(0, 48) : ''), { color: colors.mute, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '50%' });
      li.append(left, right);
      li.addEventListener('mousedown', (e) => { e.preventDefault(); close(); go(a); });
      list.append(li);
    });
    ui.hint.textContent = items.length ? 'Enter: ' + items[ui.sel].label + '  ·  ↑↓ choose  ·  Esc close' : 'Type a time, an amount, a link, or an app name';
  }
  function open(prefill) {
    if (!ui) build();
    if (!ui.scrim.isConnected) root.document.body.append(ui.scrim);
    ui.input.value = prefill || '';
    render();
    ui.input.focus();
  }
  function close() { if (ui && ui.scrim.isConnected) ui.scrim.remove(); }
  function installPalette() {
    root.document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (ui && ui.scrim.isConnected) close(); else open('');
      }
    });
  }

  const Suite = {
    VERSION, APPS, byId, appUrl, launchUrl, route, looksLikeExpense, toPaise, formatINR, isoWeek, fyLabel,
    parseLaunch, takeLaunch, issueNonce, consumeNonce, status, readStatus, cleanStatus, ping,
    bump, ranked, score, go, open, close, installPalette, vaulmentBase, setting, setSetting, forget,
  };
  root.Suite = Suite;
  if (typeof module !== 'undefined' && module.exports) module.exports = Suite;
})(typeof window !== 'undefined' ? window : globalThis);
