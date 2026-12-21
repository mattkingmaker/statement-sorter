-- Let the app's company list (src/companies.js) decide the companies, so adding one (e.g. HOH)
-- needs no database change. Safe to run more than once.
alter table public.transactions drop constraint if exists transactions_company_check;
