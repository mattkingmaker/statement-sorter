import { COMPANIES } from './companies.js';

const monthKey = d => d.slice(0, 7);
const monthLabel = k => new Date(k + '-15T12:00:00').toLocaleString('en-US', { month: 'short', year: 'numeric' });
const round = n => Math.round(n * 100) / 100;

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

const stamp = () => new Date().toISOString().slice(0, 10);

export function exportCsv(rows, cardName) {
  const esc = v => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [['Date', 'Card', 'Description', 'Amount', 'Type', 'Company'].join(',')];
  for (const t of rows) {
    lines.push([t.txn_date, cardName(t.card_id), t.description, t.amount.toFixed(2), t.kind, t.company || ''].map(esc).join(','));
  }
  download(new Blob([lines.join('\r\n')], { type: 'text/csv' }), `transactions-${stamp()}.csv`);
}

// One workbook: a Summary sheet (months x companies) plus one sheet per company.
export async function exportExcel(rows, cardName) {
  const { default: writeExcelFile } = await import('write-excel-file/browser');
  const groups = [...COMPANIES.map(c => c.name), 'Unassigned'];
  const months = [...new Set(rows.map(t => monthKey(t.txn_date)))].sort();
  const totals = {};
  for (const t of rows) {
    const g = t.company || 'Unassigned';
    const m = monthKey(t.txn_date);
    totals[m] ??= {};
    totals[m][g] = (totals[m][g] || 0) + t.amount;
  }
  const bold = v => ({ value: v, fontWeight: 'bold' });
  const money = v => ({ value: round(v), type: Number, format: '#,##0.00' });
  const moneyBold = v => ({ ...money(v), fontWeight: 'bold' });

  // Always list every company; add an Unassigned column only when something is still unassigned.
  const usedGroups = groups.filter(g => g !== 'Unassigned' || rows.some(t => !t.company));
  const summary = [[bold('Month'), ...usedGroups.map(bold), bold('Total')]];
  for (const m of months) {
    const row = usedGroups.map(g => money(totals[m][g] || 0));
    summary.push([monthLabel(m), ...row, moneyBold(usedGroups.reduce((a, g) => a + (totals[m][g] || 0), 0))]);
  }
  const colTotal = g => months.reduce((a, m) => a + (totals[m][g] || 0), 0);
  summary.push([bold('Total'), ...usedGroups.map(g => moneyBold(colTotal(g))), moneyBold(usedGroups.reduce((a, g) => a + colTotal(g), 0))]);

  const sheets = [{ sheet: 'Summary', data: summary, columns: [{ width: 12 }, ...usedGroups.map(() => ({ width: 14 })), { width: 14 }], stickyRowsCount: 1 }];
  for (const g of usedGroups) {
    const list = rows.filter(t => (t.company || 'Unassigned') === g).sort((a, b) => a.txn_date.localeCompare(b.txn_date));
    const data = [[bold('Date'), bold('Month'), bold('Card'), bold('Description'), bold('Amount')]];
    for (const t of list) {
      data.push([
        { value: new Date(t.txn_date + 'T00:00:00Z'), type: Date, format: 'mm/dd/yyyy' },
        monthLabel(monthKey(t.txn_date)), cardName(t.card_id), t.description, money(t.amount),
      ]);
    }
    data.push([bold('Total'), null, null, null, moneyBold(list.reduce((a, t) => a + t.amount, 0))]);
    sheets.push({ sheet: g.slice(0, 31), data, columns: [{ width: 12 }, { width: 10 }, { width: 18 }, { width: 48 }, { width: 14 }], stickyRowsCount: 1 });
  }
  const blob = await writeExcelFile(sheets).toBlob();
  download(blob, `company-totals-${stamp()}.xlsx`);
}
