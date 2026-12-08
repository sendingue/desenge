-- Getra: schema inicial (Supabase / Postgres)

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text not null unique,
  created_at timestamptz not null default now()
);

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.profiles(id) on delete cascade,
  balance_cents bigint not null default 0 check (balance_cents >= 0),
  created_at timestamptz not null default now()
);

create table public.charges (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  method text not null check (method in ('pix','card','boleto')),
  amount_cents bigint not null check (amount_cents > 0),
  description text not null default '',
  payer_name text,
  payer_email text,
  reference text not null unique,
  status text not null default 'pending'
    check (status in ('pending','paid','failed','canceled','refunded')),
  pix_code text,
  boleto_line text,
  gateway_auth_code text,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  updated_at timestamptz not null default now()
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  direction text not null check (direction in ('credit','debit')),
  kind text not null check (kind in
    ('deposit','charge_payment','transfer_in','transfer_out','withdrawal','refund')),
  amount_cents bigint not null check (amount_cents > 0),
  balance_after_cents bigint not null,
  description text not null default '',
  charge_id uuid references public.charges(id),
  counterparty text,
  created_at timestamptz not null default now()
);

create index if not exists idx_charges_account on public.charges(account_id, status);
create index if not exists idx_tx_account on public.transactions(account_id, created_at desc);

alter table public.profiles     enable row level security;
alter table public.accounts     enable row level security;
alter table public.charges      enable row level security;
alter table public.transactions enable row level security;

create policy "perfil proprio" on public.profiles
  for select using (auth.uid() = id);

create policy "conta propria" on public.accounts
  for select using (auth.uid() = user_id);

create policy "cobrancas proprias leitura" on public.charges
  for select using (
    exists (select 1 from public.accounts a where a.id = account_id and a.user_id = auth.uid())
  );

create policy "cobrancas proprias insercao" on public.charges
  for insert with check (
    exists (select 1 from public.accounts a where a.id = account_id and a.user_id = auth.uid())
  );

create policy "extrato proprio" on public.transactions
  for select using (
    exists (select 1 from public.accounts a where a.id = account_id and a.user_id = auth.uid())
  );

-- Cria profile + conta automaticamente para cada novo usuário do Supabase Auth
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, name, email)
  values (new.id, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)), new.email)
  on conflict (id) do nothing;
  insert into public.accounts (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Liquida uma cobrança: marca como paga e credita a conta (somente service_role)
create or replace function public.settle_charge(p_charge_id uuid, p_auth_code text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_charge public.charges;
  v_balance bigint;
begin
  select * into v_charge from public.charges where id = p_charge_id for update;
  if not found then raise exception 'cobranca nao encontrada'; end if;
  if v_charge.status <> 'pending' then raise exception 'cobranca ja esta %', v_charge.status; end if;

  update public.charges
    set status = 'paid', paid_at = now(), updated_at = now(), gateway_auth_code = p_auth_code
    where id = p_charge_id;

  update public.accounts
    set balance_cents = balance_cents + v_charge.amount_cents
    where id = v_charge.account_id
    returning balance_cents into v_balance;

  insert into public.transactions
    (account_id, direction, kind, amount_cents, balance_after_cents, description, charge_id, counterparty)
  values
    (v_charge.account_id, 'credit', 'charge_payment', v_charge.amount_cents, v_balance,
     'Cobrança ' || v_charge.reference || ' (' || v_charge.method || ') paga por '
       || coalesce(v_charge.payer_name, v_charge.payer_email, 'pagador'),
     v_charge.id, v_charge.payer_email);
end;
$$;

revoke execute on function public.settle_charge(uuid, text) from anon, authenticated;

-- Transferência entre contas Getra pelo e-mail do destinatário
create or replace function public.transfer_funds(p_to_email text, p_amount_cents bigint, p_description text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_from uuid;
  v_from_balance bigint;
  v_to record;
  v_to_balance bigint;
begin
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'valor invalido';
  end if;

  select id, balance_cents into v_from, v_from_balance
    from public.accounts where user_id = auth.uid() for update;
  if not found then raise exception 'conta nao encontrada'; end if;

  select a.id, pr.email into v_to
    from public.accounts a join public.profiles pr on pr.id = a.user_id
    where lower(pr.email) = lower(p_to_email)
    for update of a;
  if not found then raise exception 'conta de destino nao encontrada'; end if;
  if v_to.id = v_from then raise exception 'nao e possivel transferir para a propria conta'; end if;

  if v_from_balance < p_amount_cents then raise exception 'saldo insuficiente'; end if;

  update public.accounts set balance_cents = balance_cents - p_amount_cents
    where id = v_from returning balance_cents into v_from_balance;
  update public.accounts set balance_cents = balance_cents + p_amount_cents
    where id = v_to.id returning balance_cents into v_to_balance;

  insert into public.transactions
    (account_id, direction, kind, amount_cents, balance_after_cents, description, counterparty)
  values
    (v_from, 'debit', 'transfer_out', p_amount_cents, v_from_balance,
     coalesce(p_description, 'Transferência para ' || v_to.email), v_to.email),
    (v_to.id, 'credit', 'transfer_in', p_amount_cents, v_to_balance,
     coalesce(p_description, 'Transferência de ' || (select email from public.profiles where id = auth.uid())),
     (select email from public.profiles where id = auth.uid()));

  return v_from_balance;
end;
$$;

-- Saque: debita o saldo registrando a chave PIX de destino
create or replace function public.request_withdrawal(p_pix_key text, p_amount_cents bigint)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_account record;
begin
  if p_amount_cents is null or p_amount_cents <= 0 then raise exception 'valor invalido'; end if;
  if p_pix_key is null or length(trim(p_pix_key)) = 0 then raise exception 'informe a chave pix de destino'; end if;

  select id, balance_cents into v_account from public.accounts
    where user_id = auth.uid() for update;
  if not found then raise exception 'conta nao encontrada'; end if;
  if v_account.balance_cents < p_amount_cents then raise exception 'saldo insuficiente'; end if;

  update public.accounts set balance_cents = balance_cents - p_amount_cents
    where id = v_account.id returning balance_cents into v_account.balance_cents;

  insert into public.transactions
    (account_id, direction, kind, amount_cents, balance_after_cents, description, counterparty)
  values
    (v_account.id, 'debit', 'withdrawal', p_amount_cents, v_account.balance_cents,
     'Saque via PIX para ' || trim(p_pix_key), trim(p_pix_key));

  return v_account.balance_cents;
end;
$$;

-- Depósito por PIX: cria cobrança pendente com BR Code real (chave PIX cadastrada)
create or replace function public.request_deposit(p_pix_key text, p_amount_cents bigint, p_merchant_name text default 'GETRA', p_merchant_city text default 'SAO PAULO')
returns text language plpgsql security definer set search_path = public as $$
declare
  v_account record;
  v_reference text;
begin
  if p_amount_cents is null or p_amount_cents <= 0 then raise exception 'valor invalido'; end if;
  if p_pix_key is null or length(trim(p_pix_key)) = 0 then raise exception 'configure a chave pix (PIX_KEY)'; end if;

  select id into v_account from public.accounts where user_id = auth.uid();
  if not found then raise exception 'conta nao encontrada'; end if;

  v_reference := 'GETRA' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
  insert into public.charges
    (account_id, method, amount_cents, description, payer_name, payer_email, reference, status)
  values
    (v_account.id, 'pix', p_amount_cents, 'Depósito de saldo',
     (select name from public.profiles where id = auth.uid()),
     (select email from public.profiles where id = auth.uid()),
     v_reference, 'pending');

  return v_reference;
end;
$$;

-- Resumo da carteira
create or replace function public.wallet_summary()
returns json language plpgsql security definer set search_path = public as $$
declare
  v_account public.accounts;
  v_result json;
begin
  select * into v_account from public.accounts where user_id = auth.uid();
  if not found then raise exception 'conta nao encontrada'; end if;

  select json_build_object(
    'account_id', v_account.id,
    'balance_cents', v_account.balance_cents,
    'total_credits_cents', (select coalesce(sum(amount_cents),0) from public.transactions where account_id = v_account.id and direction = 'credit'),
    'total_debits_cents', (select coalesce(sum(amount_cents),0) from public.transactions where account_id = v_account.id and direction = 'debit'),
    'month_credits_cents', (select coalesce(sum(amount_cents),0) from public.transactions where account_id = v_account.id and direction = 'credit' and created_at >= date_trunc('month', now())),
    'charges_by_status', (select coalesce(json_agg(json_build_object('status', s, 'n', n)), '[]'::json)
      from (select status, count(*) n from public.charges where account_id = v_account.id group by status) t)
  ) into v_result;

  return v_result;
end;
$$;
