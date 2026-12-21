import './style.css';
import { store, CONFIGURED, DEMO } from './store.js';
import { COMPANIES } from './companies.js';
import { parsePdf, parseCsv, fingerprintAll, splitDuplicates } from './parsers.js';
import { exportCsv, exportExcel } from './export.js';

const $ = (sel, root = document) => root.querySelector(sel);
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = n => fmt.format(n);
const fmtDate = d => { const [y, m, dd] = d.split('-'); return `${m}/${dd}/${y.slice(2)}`; };
const monthLabel = k => new Date(k + '-15T12:00:00').toLocaleString('en-US', { month: 'long', year: 'numeric' });
const COMPANY_BY_KEY = Object.fromEntries(COMPANIES.map(c => [c.key, c.name]));
const COLOR = Object.fromEntries(COMPANIES.map(c => [c.name, c.color]));

let data = { cards: [], statements: [], transactions: [] };
const filters = { cards: new Set(), companies: new Set(), month: '', from: '', to: '', min: '', max: '', q: '', showPayments: false };
let sort = { key: 'txn_date', dir: 'desc' };
let visible = [];
let focusId = null;
const selected = new Set();
let undo = null;

// ---------- toast ----------
let toastTimer;
function toast(msg, { action, error } = {}) {
  const el = $('#toast');
  el.className = 'show' + (error ? ' error' : '');
  el.innerHTML = `<span>${esc(msg)}</span>` + (action ? `<button type="button">${esc(action.label)}</button>` : '');
  if (action) $('button', el).onclick = () => { el.className = ''; action.run(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, error ? 8000 : 5000);
}

// ---------- auth ----------
async function boot() {
  if (!CONFIGURED) {
    app.innerHTML = `<div class="center-card"><h1>Statement Sorter</h1><p>This site isn't connected to its database yet. Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> in Netlify's environment variables, then redeploy.</p></div>`;
    return;
  }
  const user = await store.session();
  store.onAuthChange(u => { if (!u) renderLogin(); });
  if (user) startApp(user); else renderLogin();
}

function renderLogin(message = '') {
  app.innerHTML = `
    <form class="center-card" id="login">
      <h1>Statement Sorter</h1>
      ${DEMO ? '<p class="muted">Demo mode: any email and password work, and data stays in this browser.</p>' : ''}
      <label>Email<input name="email" type="email" autocomplete="username" required /></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required /></label>
      <button class="primary" type="submit">Sign in</button>
      <p class="error-text">${esc(message)}</p>
    </form>`;
  $('#login').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    const btn = $('button', e.target);
    btn.disabled = true; btn.textContent = 'Signing in…';
    try { startApp(await store.signIn(f.get('email'), f.get('password'))); }
    catch (err) { renderLogin(err.message); }
  };
}

async function startApp(user) {
  app.innerHTML = `<div class="center-card"><p>Loading transactions…</p></div>`;
  try { data = await store.loadAll(); }
  catch (err) { app.innerHTML = `<div class="center-card"><h1>Couldn't load data</h1><p class="error-text">${esc(err.message)}</p><button class="primary" onclick="location.reload()">Try again</button></div>`; return; }
  renderShell(user);
  refresh();
}

// ---------- layout ----------
function renderShell(user) {
  app.innerHTML = `
  <header class="topbar">
    <div class="brand">Statement Sorter</div>
    <div class="actions">
      <button class="primary" id="btn-upload">Upload statements</button>
      <button id="btn-cards">Cards &amp; statements</button>
      <div class="dropdown">
        <button id="btn-export">Export ▾</button>
        <div class="menu" id="export-menu" hidden>
          <button data-export="xlsx">Excel: totals by month + a sheet per company</button>
          <button data-export="csv">CSV: transactions in current view</button>
        </div>
      </div>
      <span class="user">${esc(user.email || '')}</span>
      <button id="btn-signout" class="ghost">Sign out</button>
    </div>
  </header>
  <div class="layout">
    <aside class="filters" id="filters"></aside>
    <main>
      <div class="summary" id="summary"></div>
      <div class="bulkbar" id="bulkbar" hidden></div>
      <div class="table-wrap">
        <table class="txns">
          <thead><tr>
            <th class="sel"><input type="checkbox" id="sel-all" title="Select all in view" /></th>
            <th data-sort="txn_date">Date</th>
            <th data-sort="card">Card</th>
            <th data-sort="description">Description</th>
            <th data-sort="amount" class="num">Amount</th>
            <th data-sort="company">Company</th>
          </tr></thead>
          <tbody id="rows"></tbody>
        </table>
        <div id="empty" class="empty" hidden></div>
      </div>
      <p class="hint">Keyboard: <kbd>↑</kbd><kbd>↓</kbd> move · ${COMPANIES.map(c => `<kbd>${c.key}</kbd> ${esc(c.name)}`).join(' · ')} · <kbd>0</kbd> clear · <kbd>x</kbd> select row</p>
    </main>
  </div>
  <dialog id="modal"></dialog>`;

  $('#btn-upload').onclick = openUpload;
  $('#btn-cards').onclick = openCards;
  $('#btn-signout').onclick = async () => { await store.signOut(); renderLogin(); };
  $('#btn-export').onclick = e => { e.stopPropagation(); $('#export-menu').hidden = !$('#export-menu').hidden; };
  document.addEventListener('click', () => { const m = $('#export-menu'); if (m) m.hidden = true; });
  $('#export-menu').onclick = async e => {
    const kind = e.target.dataset.export;
    if (!kind) return;
    if (!visible.length) return toast('Nothing to export in the current view.');
    try {
      if (kind === 'csv') exportCsv(visible, cardName);
      else await exportExcel(visible, cardName);
    } catch (err) { toast('Export failed: ' + err.message, { error: true }); }
  };

  document.querySelectorAll('th[data-sort]').forEach(th => th.onclick = () => {
    const k = th.dataset.sort;
    sort = sort.key === k ? { key: k, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: k === 'amount' || k === 'txn_date' ? 'desc' : 'asc' };
    refresh();
  });

  $('#sel-all').onchange = e => {
    if (e.target.checked) visible.forEach(t => selected.add(t.id)); else selected.clear();
    renderRows(); renderBulk();
  };

  const tbody = $('#rows');
  tbody.addEventListener('click', e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const id = tr.dataset.id;
    const btn = e.target.closest('button[data-co]');
    if (btn) {
      const t = byId(id);
      assign([id], t.company === btn.dataset.co ? null : btn.dataset.co);
      return;
    }
    if (e.target.matches('input.row-sel')) {
      if (e.target.checked) selected.add(id); else selected.delete(id);
      renderBulk();
      return;
    }
    setFocus(id);
  });

  document.addEventListener('keydown', onKey);
}

const cardName = id => data.cards.find(c => c.id === id)?.name ?? 'Unknown card';
const byId = id => data.transactions.find(t => t.id === id);

// ---------- filters ----------
function renderFilters() {
  const months = [...new Set(data.transactions.map(t => t.txn_date.slice(0, 7)))].sort().reverse();
  const counts = {};
  for (const t of data.transactions) counts[t.card_id] = (counts[t.card_id] || 0) + 1;
  const el = $('#filters');
  el.innerHTML = `
    <div class="fgroup">
      <input type="search" id="f-q" placeholder="Search description" value="${esc(filters.q)}" />
    </div>
    <div class="fgroup">
      <h3>Card</h3>
      ${data.cards.length ? data.cards.map(c => `
        <label class="check"><input type="checkbox" data-card="${c.id}" ${filters.cards.has(c.id) ? 'checked' : ''}/> ${esc(c.name)} <span class="muted">${counts[c.id] || 0}</span></label>`).join('')
        : '<p class="muted">No cards yet.</p>'}
    </div>
    <div class="fgroup">
      <h3>Company</h3>
      ${[...COMPANIES.map(c => c.name), 'Unassigned'].map(n => `
        <label class="check"><input type="checkbox" data-company="${esc(n)}" ${filters.companies.has(n) ? 'checked' : ''}/>
        <span class="dot" style="--c:${COLOR[n] || '#cbd5e1'}"></span>${esc(n)}</label>`).join('')}
    </div>
    <div class="fgroup">
      <h3>Month</h3>
      <select id="f-month"><option value="">All months</option>
        ${months.map(m => `<option value="${m}" ${filters.month === m ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}
      </select>
    </div>
    <div class="fgroup">
      <h3>Date range</h3>
      <div class="pair"><input type="date" id="f-from" value="${filters.from}" aria-label="From date" /><input type="date" id="f-to" value="${filters.to}" aria-label="To date" /></div>
    </div>
    <div class="fgroup">
      <h3>Amount</h3>
      <div class="pair"><input type="number" step="0.01" id="f-min" placeholder="Min $" value="${filters.min}" /><input type="number" step="0.01" id="f-max" placeholder="Max $" value="${filters.max}" /></div>
    </div>
    <div class="fgroup">
      <label class="check"><input type="checkbox" id="f-payments" ${filters.showPayments ? 'checked' : ''}/> Show card payments</label>
    </div>
    <button class="ghost" id="f-clear">Clear filters</button>`;

  const on = (id, ev, fn) => $(id, el).addEventListener(ev, fn);
  on('#f-q', 'input', e => { filters.q = e.target.value; refresh(false); });
  on('#f-month', 'change', e => { filters.month = e.target.value; refresh(false); });
  on('#f-from', 'change', e => { filters.from = e.target.value; refresh(false); });
  on('#f-to', 'change', e => { filters.to = e.target.value; refresh(false); });
  on('#f-min', 'input', e => { filters.min = e.target.value; refresh(false); });
  on('#f-max', 'input', e => { filters.max = e.target.value; refresh(false); });
  on('#f-payments', 'change', e => { filters.showPayments = e.target.checked; refresh(false); });
  on('#f-clear', 'click', () => {
    Object.assign(filters, { month: '', from: '', to: '', min: '', max: '', q: '', showPayments: false });
    filters.cards.clear(); filters.companies.clear();
    refresh();
  });
  el.querySelectorAll('[data-card]').forEach(cb => cb.onchange = () => { cb.checked ? filters.cards.add(cb.dataset.card) : filters.cards.delete(cb.dataset.card); refresh(false); });
  el.querySelectorAll('[data-company]').forEach(cb => cb.onchange = () => { cb.checked ? filters.companies.add(cb.dataset.company) : filters.companies.delete(cb.dataset.company); refresh(false); });
}

function applyFilters() {
  const q = filters.q.trim().toLowerCase();
  const min = filters.min === '' ? null : Number(filters.min);
  const max = filters.max === '' ? null : Number(filters.max);
  let rows = data.transactions.filter(t => {
    if (!filters.showPayments && t.kind === 'payment') return false;
    if (filters.cards.size && !filters.cards.has(t.card_id)) return false;
    if (filters.companies.size && !filters.companies.has(t.company || 'Unassigned')) return false;
    if (filters.month && !t.txn_date.startsWith(filters.month)) return false;
    if (filters.from && t.txn_date < filters.from) return false;
    if (filters.to && t.txn_date > filters.to) return false;
    if (min !== null && t.amount < min) return false;
    if (max !== null && t.amount > max) return false;
    if (q && !t.description.toLowerCase().includes(q)) return false;
    return true;
  });
  const dir = sort.dir === 'asc' ? 1 : -1;
  const val = t => sort.key === 'card' ? cardName(t.card_id) : sort.key === 'company' ? (t.company || '~') : t[sort.key];
  rows.sort((a, b) => {
    const va = val(a), vb = val(b);
    const c = typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb));
    return c * dir || (b.txn_date.localeCompare(a.txn_date)) || a.description.localeCompare(b.description);
  });
  return rows;
}

// full = also rebuild the filter sidebar (after data changes)
function refresh(full = true) {
  if (full) renderFilters();
  visible = applyFilters();
  for (const id of [...selected]) if (!visible.some(t => t.id === id)) selected.delete(id);
  document.querySelectorAll('th[data-sort]').forEach(th => {
    th.classList.toggle('sorted', th.dataset.sort === sort.key);
    th.dataset.dir = th.dataset.sort === sort.key ? sort.dir : '';
  });
  renderRows();
  renderSummary();
  renderBulk();
}

// ---------- table ----------
function rowHtml(t) {
  const kindBadge = t.kind !== 'purchase' ? `<span class="badge ${t.kind}">${t.kind}</span>` : '';
  return `<tr data-id="${t.id}" class="${t.id === focusId ? 'focused' : ''} ${t.company ? 'assigned' : ''}">
    <td class="sel"><input type="checkbox" class="row-sel" ${selected.has(t.id) ? 'checked' : ''} aria-label="Select" /></td>
    <td class="date">${fmtDate(t.txn_date)}</td>
    <td class="card">${esc(cardName(t.card_id))}</td>
    <td class="desc">${esc(t.description)} ${kindBadge}</td>
    <td class="num ${t.amount < 0 ? 'neg' : ''}">${money(t.amount)}</td>
    <td class="co">${COMPANIES.map(c => `<button type="button" data-co="${esc(c.name)}" class="${t.company === c.name ? 'active' : ''}" style="--c:${c.color}" title="${esc(c.name)} (${c.key})">${esc(c.name)}</button>`).join('')}</td>
  </tr>`;
}

function renderRows() {
  const tbody = $('#rows');
  // Render in chunks of 600 so very large histories stay responsive.
  const LIMIT = 600;
  let html = visible.slice(0, LIMIT).map(rowHtml).join('');
  if (visible.length > LIMIT) html += `<tr><td colspan="6" class="more"><button type="button" id="show-more">Show all ${visible.length} rows</button></td></tr>`;
  tbody.innerHTML = html;
  const more = $('#show-more');
  if (more) more.onclick = () => { tbody.innerHTML = visible.map(rowHtml).join(''); };
  const empty = $('#empty');
  empty.hidden = visible.length > 0;
  empty.innerHTML = data.transactions.length
    ? 'No transactions match these filters.'
    : 'No transactions yet. Click <b>Upload statements</b> to add your first statement PDF or CSV.';
  $('#sel-all').checked = visible.length > 0 && visible.every(t => selected.has(t.id));
}

function updateRow(id) {
  const tr = document.querySelector(`tr[data-id="${id}"]`);
  const t = byId(id);
  if (tr && t) tr.outerHTML = rowHtml(t);
}

function renderSummary() {
  const total = visible.reduce((a, t) => a + t.amount, 0);
  const by = {};
  for (const t of visible) { const g = t.company || 'Unassigned'; by[g] ??= { n: 0, sum: 0 }; by[g].n++; by[g].sum += t.amount; }
  const chip = n => {
    const v = by[n] || { n: 0, sum: 0 };
    return `<button type="button" class="chip ${filters.companies.has(n) ? 'on' : ''}" data-chip="${esc(n)}" style="--c:${COLOR[n] || '#94a3b8'}">
      <span class="dot"></span><span class="chip-name">${esc(n)}</span><b>${money(v.sum)}</b><span class="muted">${v.n}</span></button>`;
  };
  $('#summary').innerHTML = `
    <div class="totals"><span><b>${visible.length}</b> transactions</span><span>Total <b>${money(total)}</b></span></div>
    <div class="chips">${[...COMPANIES.map(c => c.name), 'Unassigned'].map(chip).join('')}</div>`;
  document.querySelectorAll('[data-chip]').forEach(b => b.onclick = () => {
    const n = b.dataset.chip;
    filters.companies.has(n) ? filters.companies.delete(n) : filters.companies.add(n);
    refresh();
  });
}

function renderBulk() {
  const bar = $('#bulkbar');
  if (!selected.size) { bar.hidden = true; return; }
  const sum = [...selected].reduce((a, id) => a + (byId(id)?.amount || 0), 0);
  bar.hidden = false;
  bar.innerHTML = `<span><b>${selected.size}</b> selected (${money(sum)}). Assign to:</span>
    ${COMPANIES.map(c => `<button type="button" data-bulk="${esc(c.name)}" style="--c:${c.color}">${esc(c.name)}</button>`).join('')}
    <button type="button" data-bulk="" class="ghost">Clear company</button>
    <button type="button" id="bulk-none" class="ghost">Deselect</button>`;
  bar.querySelectorAll('[data-bulk]').forEach(b => b.onclick = () => assign([...selected], b.dataset.bulk || null, true));
  $('#bulk-none').onclick = () => { selected.clear(); renderRows(); renderBulk(); };
}

// ---------- assigning ----------
async function assign(ids, company, clearSelection = false) {
  const before = ids.map(id => [id, byId(id)?.company ?? null]);
  for (const id of ids) { const t = byId(id); if (t) t.company = company; }
  if (clearSelection) selected.clear();
  const prevVisibleIdx = visible.findIndex(t => t.id === focusId);
  visible = applyFilters();
  // If the focused row dropped out of view (e.g. filtering on Unassigned), move focus to the next row.
  if (focusId && !visible.some(t => t.id === focusId)) focusId = visible[Math.min(prevVisibleIdx, visible.length - 1)]?.id ?? null;
  if (ids.length === 1 && visible.some(t => t.id === ids[0])) { updateRow(ids[0]); renderSummary(); renderBulk(); }
  else refresh(false);
  undo = before;
  try {
    await store.setCompany(ids, company);
    const label = company ? `${ids.length === 1 ? 'Assigned' : `Assigned ${ids.length}`} to ${company}` : `Cleared ${ids.length === 1 ? '' : ids.length + ' '}`.trim();
    toast(label, { action: { label: 'Undo', run: revert } });
  } catch (err) {
    for (const [id, c] of before) { const t = byId(id); if (t) t.company = c; }
    refresh(false);
    toast("Couldn't save: " + err.message, { error: true });
  }
}

async function revert() {
  if (!undo) return;
  const groups = {};
  for (const [id, c] of undo) (groups[c ?? ''] ??= []).push(id);
  undo = null;
  for (const [c, ids] of Object.entries(groups)) {
    for (const id of ids) byId(id).company = c || null;
    try { await store.setCompany(ids, c || null); } catch (err) { toast("Couldn't undo: " + err.message, { error: true }); }
  }
  refresh(false);
}

// ---------- keyboard ----------
function setFocus(id, scroll = false) {
  const old = document.querySelector('tr.focused');
  if (old) old.classList.remove('focused');
  focusId = id;
  const tr = id && document.querySelector(`tr[data-id="${id}"]`);
  if (tr) { tr.classList.add('focused'); if (scroll) tr.scrollIntoView({ block: 'nearest' }); }
}

function onKey(e) {
  if ($('#modal')?.open) return;
  if (e.target.matches('input, select, textarea') && !e.target.matches('input[type=checkbox]')) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const idx = visible.findIndex(t => t.id === focusId);
  if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); const t = visible[Math.min(idx + 1, visible.length - 1)]; if (t) setFocus(t.id, true); return; }
  if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); const t = visible[Math.max(idx - 1, 0)]; if (t) setFocus(t.id, true); return; }
  if (e.key === 'x' && focusId) { selected.has(focusId) ? selected.delete(focusId) : selected.add(focusId); updateRow(focusId); renderBulk(); return; }
  if (e.key === 'Escape') { selected.clear(); renderRows(); renderBulk(); return; }
  const company = e.key === '0' ? null : COMPANY_BY_KEY[e.key];
  if (company === undefined) return;
  e.preventDefault();
  if (selected.size) { assign([...selected], company, true); return; }
  if (!focusId) { if (visible[0]) setFocus(visible[0].id, true); else return; }
  const id = focusId;
  const next = visible[idx + 1]?.id;
  assign([id], company);
  // Advance to the next row after assigning (unless the row already left the view).
  if (visible.some(t => t.id === id) && next) setFocus(next, true);
  else setFocus(focusId, true);
}

// ---------- upload ----------
let pdfjsPromise;
function loadPdfjs() {
  pdfjsPromise ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
    .then(([lib, worker]) => { lib.GlobalWorkerOptions.workerSrc = worker.default; return lib; });
  return pdfjsPromise;
}

function suggestCardName(p) {
  const parts = [p.issuer !== 'Unknown' && p.issuer !== 'CSV' ? p.issuer : '', p.productName || ''].filter(Boolean);
  return `${parts.join(' ') || 'Card'}${p.last4 ? ' ' + p.last4 : ''}`;
}

function openUpload() {
  const modal = $('#modal');
  let parsed = [];
  modal.innerHTML = `
    <form method="dialog" class="modal-body" id="upload-form">
      <h2>Upload statements</h2>
      <label class="drop" id="drop">
        <input type="file" id="files" accept=".pdf,.csv,application/pdf,text/csv" multiple hidden />
        <b>Drop statement PDFs or activity CSVs here</b><span class="muted">or click to choose files. For charges since your last statement, download your card's recent activity as CSV.</span>
      </label>
      <div id="parsed"></div>
      <div class="modal-actions">
        <button type="button" class="ghost" id="up-cancel">Cancel</button>
        <button type="button" class="primary" id="up-import" disabled>Import</button>
      </div>
    </form>`;
  modal.showModal();
  $('#up-cancel').onclick = () => modal.close();
  const drop = $('#drop');
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); handle(e.dataTransfer.files); };
  $('#files').onchange = e => handle(e.target.files);

  async function handle(files) {
    const list = $('#parsed');
    for (const f of files) {
      const box = document.createElement('div');
      box.className = 'parsed-file';
      box.innerHTML = `<p><b>${esc(f.name)}</b> <span class="muted">reading…</span></p>`;
      list.appendChild(box);
      try {
        let p;
        if (/\.csv$/i.test(f.name) || f.type === 'text/csv') p = parseCsv(await f.text(), f.name);
        else p = await parsePdf(await loadPdfjs(), new Uint8Array(await f.arrayBuffer()), f.name);
        const entry = { file: f, p, box };
        parsed.push(entry);
        renderParsed(entry);
      } catch (err) {
        box.innerHTML = `<p><b>${esc(f.name)}</b></p><p class="error-text">Couldn't read this file: ${esc(err.message)}</p>`;
      }
    }
    $('#up-import').disabled = !parsed.some(x => x.p.transactions.length);
  }

  function renderParsed({ p, box }) {
    const n = k => p.transactions.filter(t => t.kind === k).length;
    const sum = k => p.transactions.filter(t => t.kind === k).reduce((a, t) => a + t.amount, 0);
    // Match a card by its digits, or by name for issuers that print none (Apple Card).
    const match = data.cards.find(c => p.last4 && c.last4 === p.last4)
      || (!p.last4 ? data.cards.find(c => !c.last4 && c.name === suggestCardName(p)) : null);
    box.innerHTML = `
      <p><b>${esc(p.fileName)}</b> <span class="muted">${esc(p.issuer)}${p.productName ? ' ' + esc(p.productName) : ''}${p.last4 ? ' · ending ' + esc(p.last4) : ''}${p.periodStart ? ` · ${fmtDate(p.periodStart)} to ${fmtDate(p.periodEnd)}` : ''}</span></p>
      <p>${n('purchase')} purchases (${money(sum('purchase'))})${n('credit') ? `, ${n('credit')} credits (${money(sum('credit'))})` : ''}${n('fee') + n('interest') ? `, ${n('fee') + n('interest')} fees/interest` : ''}${n('payment') ? `, ${n('payment')} payments (hidden by default)` : ''}</p>
      ${p.warnings.map(w => `<p class="warn">${esc(w)}</p>`).join('')}
      ${p.transactions.length ? `<div class="card-pick">
        <label>Card
          <select class="pick">
            ${data.cards.map(c => `<option value="${c.id}" ${match?.id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
            <option value="__new" ${match ? '' : 'selected'}>+ New card…</option>
          </select>
        </label>
        <label class="newname" ${match ? 'hidden' : ''}>New card name<input class="name" value="${esc(suggestCardName(p))}" /></label>
      </div>
      <p class="dupes muted"></p>` : ''}`;
    const pick = $('.pick', box);
    const showDupes = () => {
      const el = $('.dupes', box);
      const n = pick.value === '__new' ? 0 : splitDuplicates(pick.value, p.transactions, data.transactions).dupes.length;
      el.textContent = n ? `${n} of these are already in the app (from another statement or download) and will be skipped.` : '';
    };
    if (pick) { pick.onchange = () => { $('.newname', box).hidden = pick.value !== '__new'; showDupes(); }; showDupes(); }
  }

  $('#up-import').onclick = async () => {
    const btn = $('#up-import');
    btn.disabled = true; btn.textContent = 'Importing…';
    let added = 0, skipped = 0;
    const createdByName = {};
    try {
      for (const entry of parsed) {
        const { p, box } = entry;
        if (!p.transactions.length || entry.done) continue;
        let cardId = $('.pick', box).value;
        if (cardId === '__new') {
          const name = $('.name', box).value.trim() || suggestCardName(p);
          let card = createdByName[name] || data.cards.find(c => c.name === name);
          if (!card) { card = await store.createCard(name, p.last4); data.cards.push(card); createdByName[name] = card; }
          cardId = card.id;
        }
        // Fingerprint the whole file first so occurrence counters stay stable, then drop rows that are
        // already in the app from a different file (activity CSV vs. the later PDF statement).
        const all = fingerprintAll(cardId, p.transactions);
        const { fresh } = splitDuplicates(cardId, all, data.transactions);
        let statement = null, inserted = [];
        if (fresh.length) ({ statement, inserted } = await store.importStatement(cardId, p, fresh));
        if (statement) data.statements.unshift(statement);
        data.transactions.push(...inserted);
        added += inserted.length; skipped += all.length - inserted.length;
        entry.done = true;
      }
      modal.close();
      refresh();
      toast(`Imported ${added} new transactions${skipped ? `, skipped ${skipped} already uploaded` : ''}.`);
    } catch (err) {
      btn.disabled = false; btn.textContent = 'Import';
      refresh();
      toast('Import failed: ' + err.message, { error: true });
    }
  };
}

// ---------- cards & statements ----------
function openCards() {
  const modal = $('#modal');
  const render = () => {
    modal.innerHTML = `
      <div class="modal-body">
        <h2>Cards &amp; statements</h2>
        ${data.cards.length ? data.cards.map(c => {
          const sts = data.statements.filter(s => s.card_id === c.id);
          const n = data.transactions.filter(t => t.card_id === c.id).length;
          return `<section class="card-row">
            <div class="card-head">
              <input value="${esc(c.name)}" data-rename="${c.id}" aria-label="Card name" />
              <span class="muted">${n} transactions</span>
              <button type="button" class="danger ghost" data-delcard="${c.id}">Delete card</button>
            </div>
            <ul>${sts.map(s => `<li>${esc(s.file_name || 'Statement')} <span class="muted">${s.period_start ? fmtDate(s.period_start) + ' to ' + fmtDate(s.period_end) : ''} · ${data.transactions.filter(t => t.statement_id === s.id).length} transactions</span>
              <button type="button" class="link danger" data-delst="${s.id}">Remove</button></li>`).join('') || '<li class="muted">No statements</li>'}</ul>
          </section>`;
        }).join('') : '<p class="muted">No cards yet. Cards are created when you upload a statement.</p>'}
        <div class="modal-actions"><button type="button" class="primary" id="cards-close">Done</button></div>
      </div>`;
    $('#cards-close').onclick = () => modal.close();
    modal.querySelectorAll('[data-rename]').forEach(inp => inp.onchange = async () => {
      const c = data.cards.find(x => x.id === inp.dataset.rename);
      const name = inp.value.trim(); if (!name) return;
      try { await store.renameCard(c.id, name); c.name = name; refresh(); toast('Card renamed.'); }
      catch (err) { toast("Couldn't rename: " + err.message, { error: true }); }
    });
    modal.querySelectorAll('[data-delcard]').forEach(b => b.onclick = async () => {
      const c = data.cards.find(x => x.id === b.dataset.delcard);
      if (!confirm(`Delete "${c.name}" and all of its transactions and company assignments? This can't be undone.`)) return;
      try {
        await store.deleteCard(c.id);
        data.cards = data.cards.filter(x => x.id !== c.id);
        data.statements = data.statements.filter(s => s.card_id !== c.id);
        data.transactions = data.transactions.filter(t => t.card_id !== c.id);
        filters.cards.delete(c.id);
        refresh(); render();
      } catch (err) { toast("Couldn't delete: " + err.message, { error: true }); }
    });
    modal.querySelectorAll('[data-delst]').forEach(b => b.onclick = async () => {
      const s = data.statements.find(x => x.id === b.dataset.delst);
      if (!confirm(`Remove "${s.file_name}" and its transactions? Company assignments on them will be lost.`)) return;
      try {
        await store.deleteStatement(s.id);
        data.statements = data.statements.filter(x => x.id !== s.id);
        data.transactions = data.transactions.filter(t => t.statement_id !== s.id);
        refresh(); render();
      } catch (err) { toast("Couldn't remove: " + err.message, { error: true }); }
    });
  };
  render();
  modal.showModal();
}

boot();
