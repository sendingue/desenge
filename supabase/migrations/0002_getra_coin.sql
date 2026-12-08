-- Getra Coin: moeda própria do ecossistema

alter table public.profiles add column if not exists is_admin boolean not null default false;

-- Novos tipos de movimentação: emissão de moeda e cobranças entre usuários
alter table public.transactions drop constraint transactions_kind_check;
alter table public.transactions add constraint transactions_kind_check
  check (kind in ('deposit','charge_payment','transfer_in','transfer_out',
                  'withdrawal','refund','mint','payment_received','payment_sent'));

-- Bônus de boas-vindas em GTC para novos usuários
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_account uuid;
  v_bonus bigint := 10000; -- 100,00 GTC
begin
  insert into public.profiles (id, name, email)
  values (new.id, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)), new.email)
  on conflict (id) do nothing;

  insert into public.accounts (user_id, balance_cents)
  values (new.id, v_bonus)
  on conflict (user_id) do nothing
  returning id into v_account;

  if v_account is not null then
    insert into public.transactions
      (account_id, direction, kind, amount_cents, balance_after_cents, description, counterparty)
    values
      (v_account, 'credit', 'mint', v_bonus, v_bonus, 'Bônus de boas-vindas', 'Emissão Getra');
  end if;

  return new;
end;
$$;

-- Cobranças entre usuários (em GTC): um usuário cobra outro; o devedor aceita e o valor é transferido
create table public.payment_requests (
  id uuid primary key default gen_random_uuid(),
  creditor_account uuid not null references public.accounts(id) on delete cascade,
  debtor_user uuid not null references public.profiles(id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  description text not null default '',
  status text not null default 'pending'
    check (status in ('pending','paid','declined','canceled')),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);

create index if not exists idx_pr_debtor on public.payment_requests(debtor_user, status);
create index if not exists idx_pr_creditor on public.payment_requests(creditor_account, status);

alter table public.payment_requests enable row level security;

create policy "credor ve as proprias cobrancas" on public.payment_requests
  for select using (
    exists (select 1 from public.accounts a where a.id = creditor_account and a.user_id = auth.uid())
  );

create policy "devedor ve cobrancas recebidas" on public.payment_requests
  for select using (debtor_user = auth.uid());

create policy "credor cria cobrancas" on public.payment_requests
  for insert with check (
    exists (select 1 from public.accounts a where a.id = creditor_account and a.user_id = auth.uid())
  );

-- Emite GTC para um usuário (somente admin)
create or replace function public.mint_coins(p_to_email text, p_amount_cents bigint, p_note text default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_admin boolean;
  v_target record;
begin
  select is_admin into v_admin from public.profiles where id = auth.uid();
  if not coalesce(v_admin, false) then raise exception 'apenas administradores podem emitir moeda'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 then raise exception 'valor invalido'; end if;

  select a.id, a.balance_cents into v_target
    from public.accounts a join public.profiles pr on pr.id = a.user_id
    where lower(pr.email) = lower(p_to_email);
  if not found then raise exception 'usuario nao encontrado'; end if;

  update public.accounts set balance_cents = balance_cents + p_amount_cents
    where id = v_target.id returning balance_cents into v_target.balance_cents;

  insert into public.transactions
    (account_id, direction, kind, amount_cents, balance_after_cents, description, counterparty)
  values
    (v_target.id, 'credit', 'mint', p_amount_cents, v_target.balance_cents,
     coalesce(p_note, 'Emissão de Getra Coin'), 'Emissão Getra');

  return v_target.balance_cents;
end;
$$;

-- Aceita uma cobrança recebida: debita o devedor e credita o credor
create or replace function public.accept_payment_request(p_request_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_req public.payment_requests;
  v_payer_account record;
  v_creditor_balance bigint;
begin
  select * into v_req from public.payment_requests where id = p_request_id for update;
  if not found then raise exception 'cobranca nao encontrada'; end if;
  if v_req.status <> 'pending' then raise exception 'cobranca ja esta %', v_req.status; end if;
  if v_req.debtor_user <> auth.uid() then raise exception 'cobranca nao e sua'; end if;

  select id, balance_cents into v_payer_account from public.accounts
    where user_id = auth.uid() for update;
  if v_payer_account.balance_cents < v_req.amount_cents then raise exception 'saldo insuficiente'; end if;

  update public.accounts set balance_cents = balance_cents - v_req.amount_cents
    where id = v_payer_account.id
    returning balance_cents into v_payer_account.balance_cents;

  update public.accounts set balance_cents = balance_cents + v_req.amount_cents
    where id = v_req.creditor_account
    returning balance_cents into v_creditor_balance;

  insert into public.transactions
    (account_id, direction, kind, amount_cents, balance_after_cents, description, counterparty)
  values
    (v_payer_account.id, 'debit', 'payment_sent', v_req.amount_cents, v_payer_account.balance_cents,
     coalesce(nullif(v_req.description, ''), 'Cobrança aceita'), null),
    (v_req.creditor_account, 'credit', 'payment_received', v_req.amount_cents, v_creditor_balance,
     coalesce(nullif(v_req.description, ''), 'Cobrança recebida'), null);

  update public.payment_requests
    set status = 'paid', settled_at = now() where id = p_request_id;
end;
$$;

-- Devedor recusa a cobrança
create or replace function public.decline_payment_request(p_request_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.payment_requests
    set status = 'declined', settled_at = now()
    where id = p_request_id and debtor_user = auth.uid() and status = 'pending';
  if not found then raise exception 'cobranca nao encontrada ou nao pendente'; end if;
end;
$$;

-- Credor cancela a cobrança
create or replace function public.cancel_payment_request(p_request_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.payment_requests pr
    set status = 'canceled', settled_at = now()
    from public.accounts a
    where pr.id = p_request_id and pr.creditor_account = a.id
      and a.user_id = auth.uid() and pr.status = 'pending';
  if not found then raise exception 'cobranca nao encontrada ou nao pendente'; end if;
end;
$$;

-- Resumo da carteira em GTC (substitui a versão anterior)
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
    'is_admin', (select coalesce(is_admin, false) from public.profiles where id = auth.uid()),
    'total_credits_cents', (select coalesce(sum(amount_cents),0) from public.transactions where account_id = v_account.id and direction = 'credit'),
    'total_debits_cents', (select coalesce(sum(amount_cents),0) from public.transactions where account_id = v_account.id and direction = 'debit'),
    'month_credits_cents', (select coalesce(sum(amount_cents),0) from public.transactions where account_id = v_account.id and direction = 'credit' and created_at >= date_trunc('month', now())),
    'pending_requests', (select count(*) from public.payment_requests where debtor_user = auth.uid() and status = 'pending')
  ) into v_result;

  return v_result;
end;
$$;
