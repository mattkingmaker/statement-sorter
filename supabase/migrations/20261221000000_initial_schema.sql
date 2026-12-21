-- Statement Sorter schema. Supabase's GitHub integration applies this automatically on push to main
-- ("Deploy to production"). Or paste it into Supabase > SQL Editor and Run; it is safe to run more than once.
-- Every row belongs to the signed-in user, and row level security keeps each user to their own rows.

create table if not exists public.cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  last4 text,
  created_at timestamptz not null default now()
);

create table if not exists public.statements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  card_id uuid not null references public.cards(id) on delete cascade,
  file_name text,
  period_start date,
  period_end date,
  imported_at timestamptz not null default now()
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  card_id uuid not null references public.cards(id) on delete cascade,
  statement_id uuid references public.statements(id) on delete cascade,
  fingerprint text not null,
  txn_date date not null,
  description text not null,
  amount numeric(12,2) not null,           -- positive = charge, negative = payment/credit
  kind text not null default 'purchase'
    check (kind in ('purchase','credit','payment','fee','interest')),
  company text
    check (company is null or company in ('Kingmaker','MJW','Just Win','Rainmaker','Personal')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, fingerprint)
);

create index if not exists transactions_user_date on public.transactions (user_id, txn_date);
create index if not exists transactions_card on public.transactions (card_id);

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists transactions_touch on public.transactions;
create trigger transactions_touch before update on public.transactions
  for each row execute function public.touch_updated_at();

alter table public.cards enable row level security;
alter table public.statements enable row level security;
alter table public.transactions enable row level security;

do $$
declare t text;
begin
  foreach t in array array['cards','statements','transactions'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for all to authenticated
                    using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
  end loop;
end $$;
