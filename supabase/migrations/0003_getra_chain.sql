-- Getra Coin: armazenamento da blockchain no Postgres.
-- Leitura/escrita apenas pela Edge Function chain-node (service role);
-- RLS sem policies bloqueia acesso direto dos clientes.

create table if not exists chain_blocks (
  height         bigint primary key check (height >= 0),
  hash           text not null unique,
  previous_hash  text not null,
  block_timestamp bigint not null,
  difficulty     int  not null,
  nonce          bigint not null,
  transactions   jsonb not null default '[]'::jsonb,
  created_at     timestamptz not null default now()
);

create table if not exists chain_mempool (
  tx_hash    text primary key,
  tx         jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists chain_blocks_height_desc on chain_blocks (height desc);

alter table chain_blocks enable row level security;
alter table chain_mempool enable row level security;
