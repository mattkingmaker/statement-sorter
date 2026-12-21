// Statement parsers. Turn an uploaded PDF or CSV into a list of transactions.
//
// Amount convention everywhere in the app: positive = charge, negative = payment/credit.
// kind: 'purchase' | 'credit' | 'payment' | 'fee' | 'interest'


export function parseAmount(raw) {
  if (raw == null) return NaN;
  let s = String(raw).trim();
  if (!s) return NaN;
  let neg = false;
  if (s.startsWith('(') && s.endsWith(')')) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  if (s.endsWith('-')) { neg = !neg; s = s.slice(0, -1); }
  s = s.replace(/[$,\s]/g, '');
  if (s.endsWith('CR')) { neg = !neg; s = s.slice(0, -2); }
  const n = Number(s);
  if (!Number.isFinite(n)) return NaN;
  return Math.round((neg ? -n : n) * 100) / 100;
}

export function looksLikePayment(desc) {
  return /payment\s*(-\s*)?thank|thank\s*you.*payment|autopay|auto[- ]?pay|online payment|payment received|mobile payment|ach payment|epayment|pymt/i.test(desc)
    || /^payment\b/i.test(desc);
}

function pad(n) { return String(n).padStart(2, '0'); }

// Resolve "MM/DD" (or MM/DD/YY, MM/DD/YYYY) against the statement closing date.
function resolveDate(raw, closing) {
  const m = raw.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (!m) return null;
  const mm = Number(m[1]), dd = Number(m[2]);
  let yyyy;
  if (m[3]) {
    yyyy = Number(m[3]);
    if (yyyy < 100) yyyy += 2000;
  } else if (closing) {
    yyyy = closing.year;
    // A month later than the closing month belongs to the previous year (Dec charges on a Jan statement).
    if (mm > closing.month) yyyy -= 1;
  } else {
    yyyy = new Date().getFullYear();
  }
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  return `${yyyy}-${pad(mm)}-${pad(dd)}`;
}

function toIsoDate(mdY) {
  const m = mdY.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!m) return null;
  let y = Number(m[3]); if (y < 100) y += 2000;
  return `${y}-${pad(m[1])}-${pad(m[2])}`;
}

// ---------- PDF ----------

// Rebuild visual lines from pdf.js text items (grouped by baseline, sorted left-to-right).
async function pdfLines(pdfjs, data) {
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const rows = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5];
      let row = rows.find(r => Math.abs(r.y - y) < 2.5);
      if (!row) { row = { y, items: [] }; rows.push(row); }
      row.items.push({ x, w: it.width, s: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      let text = '';
      let lastEnd = null;
      for (const it of r.items) {
        if (lastEnd !== null && it.x - lastEnd > 1) text += ' ';
        else if (lastEnd !== null && text && !text.endsWith(' ') && !it.s.startsWith(' ')) text += '';
        text += it.s;
        lastEnd = it.x + (it.w || 0);
      }
      lines.push(text.replace(/\s+/g, ' ').trim());
    }
  }
  return lines;
}

export async function parsePdf(pdfjs, data, fileName = '') {
  const lines = await pdfLines(pdfjs, data);
  const all = lines.join('\n');

  const result = {
    fileName,
    issuer: /apple card is issued by|card\.apple\.com/i.test(all) ? 'Apple Card'
      : /chase\.com|chase card services/i.test(all) ? 'Chase'
      : /american express|americanexpress/i.test(all) ? 'American Express'
      : /capital one/i.test(all) ? 'Capital One'
      : /citi(bank|cards)?\b/i.test(all) ? 'Citi'
      : /bank of america/i.test(all) ? 'Bank of America'
      : 'Unknown',
    productName: null,
    last4: null,
    periodStart: null,
    periodEnd: null,
    transactions: [],
    warnings: [],
  };

  const acct = all.match(/(?:Account|Card) Ending\s*(?:\d-)?(\d{4,5})\b/i)
    || all.match(/Account (?:Number|ending(?: in)?)[:\s]*(?:[X*•\d]{4}[\s-]*){0,3}(\d{4})/i)
    || all.match(/(?:XXXX|\*{4}|x{4})[\s-]*(\d{4})\b/i);
  // Apple Card statements print no card number ("account ending in" there is the paying bank account).
  if (acct && result.issuer !== 'Apple Card') result.last4 = acct[1];

  const per = all.match(/Opening\/Closing Date\s*(\d{1,2}\/\d{1,2}\/\d{2,4})\s*-\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i)
    || all.match(/(?:Billing Period|Statement Period|Closing Date)[:\s]*(\d{1,2}\/\d{1,2}\/\d{2,4})\s*(?:-|to|through)\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i);
  // Apple Card: "Nov 1 — Nov 30, 2026"
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const named = !per && all.match(/\b([A-Z][a-z]{2})[a-z]* (\d{1,2})\s*[—–-]\s*([A-Z][a-z]{2})[a-z]* (\d{1,2}),? (\d{4})/);
  if (per) { result.periodStart = toIsoDate(per[1]); result.periodEnd = toIsoDate(per[2]); }
  else if (named && MONTHS[named[1].toLowerCase()] && MONTHS[named[3].toLowerCase()]) {
    const m1 = MONTHS[named[1].toLowerCase()], m2 = MONTHS[named[3].toLowerCase()], y2 = Number(named[5]);
    const y1 = m1 > m2 ? y2 - 1 : y2;
    result.periodStart = `${y1}-${pad(m1)}-${pad(named[2])}`;
    result.periodEnd = `${y2}-${pad(m2)}-${pad(named[4])}`;
  } else {
    const sd = all.match(/(?:Statement|Closing) Date:?\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i);
    if (sd) result.periodEnd = toIsoDate(sd[1]);
  }
  if (result.issuer === 'American Express') {
    const prod = all.match(/\b(Platinum|Gold|Green|Blue Business Plus|Blue Cash Preferred|Blue Cash Everyday|Delta SkyMiles [A-Za-z]+|Hilton Honors [A-Za-z]+|Marriott Bonvoy [A-Za-z]+|Business Platinum|Business Gold)\b(?: Card)?/);
    if (prod) result.productName = prod[1];
  } else if (/united club/i.test(all)) result.productName = 'United Club';
  else if (/mileageplus|united/i.test(all) && result.issuer === 'Chase') result.productName = 'United';
  else if (/sapphire reserve/i.test(all)) result.productName = 'Sapphire Reserve';
  else if (/sapphire preferred/i.test(all)) result.productName = 'Sapphire Preferred';
  else if (/ink business/i.test(all)) result.productName = 'Ink Business';
  else if (/freedom/i.test(all)) result.productName = 'Freedom';

  let closing = null;
  if (result.periodEnd) {
    const [y, m] = result.periodEnd.split('-').map(Number);
    closing = { year: y, month: m };
  } else {
    result.warnings.push('Could not find the statement closing date; years were guessed.');
  }

  // Walk lines, tracking which section we are in.
  let section = null; // 'payment' | 'credit' | 'purchase' | 'fee' | 'interest' | 'installment'
  let inActivity = false;
  let holder = null, primaryHolder = null; // Apple Card lists each cardholder's transactions separately
  let installment = null;
  // Date (Amex marks posting dates with *), optional second date, description, amount (Amex appends a ⧫ marker).
  const TXN_RE = /^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\*?\s+(?:(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\*?\s+)?(.+?)\s+(\(?-?\$?[\d,]*\.\d{2}\)?(?:\s?CR)?)(?:\s*[⧫♦◆*†‡])*$/;
  for (const line of lines) {
    const u = line.toUpperCase();
    if (/^ACCOUNT ACTIVITY|^TRANSACTIONS\b|^TRANSACTION DETAIL/.test(u)) inActivity = true;
    if (/^PAYMENTS AND OTHER CREDITS|^PAYMENTS,? CREDITS|^PAYMENTS AND CREDITS|^CREDITS\b/.test(u)) { section = 'credit'; continue; }
    if (/^PAYMENTS\b/.test(u)) { section = 'payment'; continue; }
    const by = line.match(/^Transactions by (.+)$/i);
    if (by) { holder = by[1].trim(); primaryHolder ??= holder; section = 'purchase'; inActivity = true; continue; }
    if (/^TRANSACTIONS$/.test(u)) { section = 'purchase'; continue; }
    if (/^APPLE CARD (MONTHLY )?INSTALLMENTS\b/.test(u)) { section = 'installment'; continue; }
    if (/^DAILY CASH\b/.test(u)) { section = null; continue; }
    if (section === 'installment') {
      // Bill only this month's installment, not the original financed purchase amount.
      const start = line.match(/^(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(.+?)\s+\$[\d,]+\.\d{2}$/);
      if (start) { installment = start[2]; continue; }
      const inst = line.match(/This month.s installment:\s*\$([\d,]+\.\d{2})/i);
      if (inst && installment && result.periodEnd) {
        result.transactions.push({ date: result.periodEnd, description: `${installment} (monthly installment)`, amount: parseAmount(inst[1]), kind: 'purchase' });
        installment = null;
      }
      continue;
    }
    if (/^PURCHASES?\b|^PURCHASES AND ADJUSTMENTS|^NEW CHARGES|^CHARGES\b/.test(u)) { section = 'purchase'; continue; }
    if (/^FEES CHARGED\b|^FEES\b/.test(u)) { section = 'fee'; continue; }
    if (/^INTEREST CHARGED\b/.test(u)) { section = 'interest'; continue; }
    if (/^INTEREST CHARGES\b|^\d{4} TOTALS YEAR-TO-DATE|TOTALS YEAR-TO-DATE/.test(u)) { section = null; inActivity = false; continue; }
    if (/^TOTAL (FEES|INTEREST) FOR THIS PERIOD/.test(u)) continue;

    const m = line.match(TXN_RE);
    if (!m) continue;
    if (!section && !inActivity) continue;
    const date = resolveDate(m[1], closing);
    if (!date) continue;
    // Apple Card prints a Daily Cash column ("2%  $0.14") before the amount.
    let description = m[3].trim().replace(/\s+\d+%\s+-?\$[\d,]*\.\d{2}$/, '');
    if (holder && primaryHolder && holder !== primaryHolder) description += ` (${holder})`;
    const amount = parseAmount(m[4]);
    if (!Number.isFinite(amount)) continue;
    let kind;
    if (amount < 0 && (section === 'payment' || looksLikePayment(description))) kind = 'payment';
    else if (section === 'fee') kind = 'fee';
    else if (section === 'interest') kind = 'interest';
    else if (amount < 0 || section === 'credit') kind = 'credit';
    else kind = 'purchase';
    // Some issuers print credits as positive numbers in a credits section.
    const signed = (section === 'credit' || section === 'payment') && amount > 0 ? -amount : amount;
    if (section === 'payment' && amount > 0) kind = 'payment';
    result.transactions.push({ date, description, amount: signed, kind });
  }

  if (!result.periodStart && result.transactions.length) {
    result.periodStart = result.transactions.map(t => t.date).sort()[0];
  }
  if (!result.transactions.length) {
    result.warnings.push('No transactions were found in this PDF. If it is from a new bank, send a sample so the reader can be taught its layout, or upload the CSV export instead.');
  }
  return result;
}

// ---------- CSV ----------

export function splitCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(f => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(f => f.trim() !== '')) rows.push(row);
  return rows;
}

function normDate(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (m) { let y = Number(m[3]); if (y < 100) y += 2000; return `${y}-${pad(m[1])}-${pad(m[2])}`; }
  return null;
}

export function parseCsv(text, fileName = '') {
  const rows = splitCsv(text.replace(/^\uFEFF/, ''));
  const result = { fileName, issuer: 'CSV', productName: null, last4: null, periodStart: null, periodEnd: null, transactions: [], warnings: [] };
  if (rows.length < 2) { result.warnings.push('The CSV file is empty.'); return result; }
  const header = rows[0].map(h => h.trim().toLowerCase());
  // Find a column by name, trying the names in order: exact match first, then "contains".
  const find = (...names) => {
    for (const n of names) { const i = header.indexOf(n); if (i >= 0) return i; }
    for (const n of names) { const i = header.findIndex(h => h.includes(n)); if (i >= 0) return i; }
    return -1;
  };
  const has = n => header.includes(n);

  // Chase activity CSV: Transaction Date, Post Date, Description, Category, Type, Amount, Memo (charges negative).
  // Amex activity CSV: Date, Description, [Card Member, Account #,] Amount, [Extended Details, ...] (charges positive).
  const isChase = has('post date') && has('type') && has('amount');
  // Apple Card CSV: Transaction Date, Clearing Date, Description, Merchant, Category, Type, Amount (USD), Purchased By.
  const isApple = has('clearing date') && has('purchased by');
  const isAmex = !isChase && !isApple && (has('extended details') || has('appears on your statement as') || has('card member') || has('account #'));
  if (isChase) result.issuer = 'Chase';
  if (isAmex) result.issuer = 'American Express';
  if (isApple) result.issuer = 'Apple Card';
  const iBy = find('purchased by');

  const iDate = find('transaction date', 'trans. date', 'trans date', 'date');
  const iDesc = find('description', 'appears on your statement as', 'merchant', 'payee', 'name');
  const iAmt = find('amount');
  const iDebit = find('debit');
  const iCredit = find('credit');
  const iType = find('type', 'transaction type');
  const iCard = find('account #', 'card no', 'card number', 'account number');
  if (iDate < 0 || iDesc < 0 || (iAmt < 0 && iDebit < 0)) {
    result.warnings.push('Could not find Date, Description and Amount columns in this CSV.');
    return result;
  }
  // Card digits: from an account column, or from a Chase-style file name like "Chase7107_Activity_2026.CSV".
  const fn = fileName.match(/(?:chase|card|acct|account)[ _-]*(\d{4,5})\D/i);
  if (fn) result.last4 = fn[1];

  const parsed = [];
  for (const r of rows.slice(1)) {
    const date = normDate(r[iDate]);
    const description = (r[iDesc] || '').trim().replace(/\s+/g, ' ');
    if (!date || !description) continue;
    let amount;
    if (iAmt >= 0) amount = parseAmount(r[iAmt]);
    else {
      const d = parseAmount(r[iDebit]); const c = parseAmount(r[iCredit]);
      amount = (Number.isFinite(d) ? Math.abs(d) : 0) - (Number.isFinite(c) ? Math.abs(c) : 0);
    }
    if (!Number.isFinite(amount)) continue;
    const type = iType >= 0 ? (r[iType] || '').trim().toLowerCase() : '';
    parsed.push({ date, description, amount, type, by: iBy >= 0 ? (r[iBy] || '').trim() : '' });
    if (!result.last4 && iCard >= 0) { const m = String(r[iCard] || '').match(/(\d{4,5})\s*$/); if (m) result.last4 = m[1]; }
  }
  // Chase/Discover-style CSVs show charges as negative numbers; flip them to the app's convention.
  const negatives = parsed.filter(t => t.amount < 0).length;
  const flip = isChase || (!isAmex && !isApple && iAmt >= 0 && negatives > parsed.length / 2);
  // With several cardholders (Apple Card family sharing), tag rows that aren't the main cardholder's.
  const byCount = {};
  for (const t of parsed) if (t.by) byCount[t.by] = (byCount[t.by] || 0) + 1;
  const primary = Object.keys(byCount).sort((a, b) => byCount[b] - byCount[a])[0];
  for (const t of parsed) {
    const amount = flip ? -t.amount : t.amount;
    if (t.by && t.by !== primary) t.description += ` (${t.by})`;
    let kind;
    if (t.type === 'payment' || (amount < 0 && looksLikePayment(t.description))) kind = 'payment';
    else if (t.type === 'fee') kind = 'fee';
    else if (t.type === 'interest') kind = 'interest';
    else if (amount < 0) kind = 'credit';
    else kind = 'purchase';
    result.transactions.push({ date: t.date, description: t.description, amount: Math.round(amount * 100) / 100, kind });
  }
  const dates = result.transactions.map(t => t.date).sort();
  result.periodStart = dates[0] || null;
  result.periodEnd = dates[dates.length - 1] || null;
  if (flip && !isChase) result.warnings.push('Amounts in this CSV were negative for charges, so signs were flipped.');
  return result;
}

// Finds rows that are already in the app from a different file, e.g. an activity CSV imported in
// December and the PDF statement uploaded in January. Descriptions differ between the two, so match on
// card + exact amount + date within a few days, one-to-one (two identical $2,580 charges need two matches).
const words = d => new Set(d.toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(w => w.length >= 3));
function similar(a, b) {
  const wa = words(a);
  for (const w of words(b)) if (wa.has(w)) return true;
  return false;
}

export function splitDuplicates(cardId, txns, existing, days = 4) {
  const pool = new Map();
  for (const e of existing) {
    if (e.card_id !== cardId) continue;
    const k = e.amount.toFixed(2);
    if (!pool.has(k)) pool.set(k, []);
    pool.get(k).push({ t: e, used: false, ms: Date.parse(e.txn_date) });
  }
  const fresh = [], dupes = [];
  const limit = days * 86400000;
  for (const t of txns) {
    const cands = pool.get(t.amount.toFixed(2)) || [];
    const ms = Date.parse(t.date);
    let best = null;
    for (const c of cands) {
      if (c.used) continue;
      const d = Math.abs(c.ms - ms);
      // Same day and amount counts as a match; otherwise the descriptions must share a word.
      if (d <= limit && (d === 0 || similar(t.description, c.t.description)) && (!best || d < best.d)) best = { c, d };
    }
    if (best) { best.c.used = true; dupes.push({ incoming: t, existing: best.c.t }); }
    else fresh.push(t);
  }
  return { fresh, dupes };
}

// Stable fingerprint so re-uploading the same statement does not create duplicates.
// Identical charges on the same day (e.g. two $2,580.00 ad buys) get an occurrence counter.
export function fingerprintAll(cardId, txns) {
  const seen = new Map();
  return txns.map(t => {
    const base = `${cardId}|${t.date}|${t.description.toUpperCase().replace(/\s+/g, ' ')}|${t.amount.toFixed(2)}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return { ...t, fingerprint: `${base}|${n}` };
  });
}
