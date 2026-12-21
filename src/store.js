// Data layer. Supabase in production; a browser-only demo store when VITE_DEMO=1 (for local testing).
import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const DEMO = import.meta.env.VITE_DEMO === '1';
export const CONFIGURED = DEMO || Boolean(url && key);

const PAGE = 1000;
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const num = r => ({ ...r, amount: Number(r.amount) });

function supabaseStore() {
  const sb = createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } });
  const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  let userId = null;

  return {
    async session() {
      const { data } = await sb.auth.getSession();
      userId = data.session?.user?.id ?? null;
      return data.session?.user ?? null;
    },
    onAuthChange(cb) {
      sb.auth.onAuthStateChange((_e, s) => { userId = s?.user?.id ?? null; cb(s?.user ?? null); });
    },
    async signIn(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message);
      userId = data.user.id;
      return data.user;
    },
    async signOut() { await sb.auth.signOut(); userId = null; },

    async loadAll() {
      const cards = ok(await sb.from('cards').select('*').order('created_at'));
      const statements = ok(await sb.from('statements').select('*').order('period_end', { ascending: false }));
      const transactions = [];
      for (let from = 0; ; from += PAGE) {
        const rows = ok(await sb.from('transactions')
          .select('id,card_id,statement_id,txn_date,description,amount,kind,company')
          .order('txn_date', { ascending: false }).order('id').range(from, from + PAGE - 1));
        transactions.push(...rows.map(num));
        if (rows.length < PAGE) break;
      }
      return { cards, statements, transactions };
    },

    async createCard(name, last4) {
      return ok(await sb.from('cards').insert({ name, last4: last4 || null, user_id: userId }).select().single());
    },
    async renameCard(id, name) { ok(await sb.from('cards').update({ name }).eq('id', id)); },
    async deleteCard(id) { ok(await sb.from('cards').delete().eq('id', id)); },

    async importStatement(cardId, parsed, rows) {
      const st = ok(await sb.from('statements').insert({
        card_id: cardId, user_id: userId, file_name: parsed.fileName,
        period_start: parsed.periodStart, period_end: parsed.periodEnd,
      }).select().single());
      const inserted = [];
      for (const part of chunk(rows, 500)) {
        const payload = part.map(t => ({
          user_id: userId, card_id: cardId, statement_id: st.id, fingerprint: t.fingerprint,
          txn_date: t.date, description: t.description, amount: t.amount, kind: t.kind,
        }));
        const got = ok(await sb.from('transactions')
          .upsert(payload, { onConflict: 'user_id,fingerprint', ignoreDuplicates: true })
          .select('id,card_id,statement_id,txn_date,description,amount,kind,company'));
        inserted.push(...got.map(num));
      }
      if (!inserted.length) { ok(await sb.from('statements').delete().eq('id', st.id)); return { statement: null, inserted }; }
      return { statement: st, inserted };
    },
    async deleteStatement(id) { ok(await sb.from('statements').delete().eq('id', id)); },

    async setCompany(ids, company) {
      for (const part of chunk(ids, 200)) {
        ok(await sb.from('transactions').update({ company }).in('id', part));
      }
    },
  };
}

// Browser-only store for local development and testing. Never used in production builds.
function demoStore() {
  const K = 'statement-sorter-demo';
  const load = () => JSON.parse(localStorage.getItem(K) || '{"cards":[],"statements":[],"transactions":[]}');
  const save = d => localStorage.setItem(K, JSON.stringify(d));
  const id = () => crypto.randomUUID();
  let user = sessionStorage.getItem(K + '-user') ? { email: 'demo@example.com' } : null;
  return {
    async session() { return user; },
    onAuthChange() {},
    async signIn(email, password) {
      if (!password) throw new Error('Invalid login credentials');
      user = { email }; sessionStorage.setItem(K + '-user', '1'); return user;
    },
    async signOut() { user = null; sessionStorage.removeItem(K + '-user'); },
    async loadAll() { const d = load(); return { cards: d.cards, statements: d.statements, transactions: d.transactions.map(({ fingerprint, ...t }) => t) }; },
    async createCard(name, last4) { const d = load(); const c = { id: id(), name, last4, created_at: new Date().toISOString() }; d.cards.push(c); save(d); return c; },
    async renameCard(cid, name) { const d = load(); d.cards.find(c => c.id === cid).name = name; save(d); },
    async deleteCard(cid) { const d = load(); d.cards = d.cards.filter(c => c.id !== cid); d.statements = d.statements.filter(s => s.card_id !== cid); d.transactions = d.transactions.filter(t => t.card_id !== cid); save(d); },
    async importStatement(cardId, parsed, rows) {
      const d = load();
      const have = new Set(d.transactions.map(t => t.fingerprint));
      const st = { id: id(), card_id: cardId, file_name: parsed.fileName, period_start: parsed.periodStart, period_end: parsed.periodEnd, imported_at: new Date().toISOString() };
      const inserted = rows.filter(t => !have.has(t.fingerprint)).map(t => ({
        id: id(), card_id: cardId, statement_id: st.id, fingerprint: t.fingerprint, txn_date: t.date,
        description: t.description, amount: t.amount, kind: t.kind, company: null,
      }));
      if (inserted.length) { d.statements.push(st); d.transactions.push(...inserted); save(d); }
      return { statement: inserted.length ? st : null, inserted: inserted.map(({ fingerprint, ...t }) => t) };
    },
    async deleteStatement(sid) { const d = load(); d.statements = d.statements.filter(s => s.id !== sid); d.transactions = d.transactions.filter(t => t.statement_id !== sid); save(d); },
    async setCompany(ids, company) { const d = load(); const s = new Set(ids); for (const t of d.transactions) if (s.has(t.id)) t.company = company; save(d); },
  };
}

export const store = DEMO ? demoStore() : (CONFIGURED ? supabaseStore() : null);
