-- Sol Rally account table (wallet = identity, nickname = display name).
-- Apply in the Supabase SQL editor, then put the project URL + anon key
-- in solrally_js/.env.

create table if not exists accounts (
  wallet     text primary key,          -- Solana public key (base58)
  nickname   text not null unique,      -- display name, 2-24 chars
  created_at timestamptz not null default now()
);

alter table accounts enable row level security;

-- Public reads: nickname availability and login lookups are reads.
create policy "accounts are readable"
  on accounts for select
  using (true);

-- Inserts come from the browser with the anon key. Without a signature
-- challenge (SIWS) this is demo-grade auth: anyone can insert a row for
-- any wallet. The unique constraints still stop duplicates. Hardening
-- path: verify a wallet signature server-side before allowing the insert.
create policy "accounts are insertable"
  on accounts for insert
  with check (true);
