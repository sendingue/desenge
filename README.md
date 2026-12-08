# Getra 💜

Sistema de **pagamentos e recebimentos** — carteira digital com cobranças via **PIX, cartão e boleto**, transferências entre contas, saques e extrato completo.

## Stack

- **Backend:** Node.js 22+ (ESM), Express, SQLite (`node:sqlite`, sem dependências nativas)
- **Frontend:** SPA vanilla (HTML/CSS/JS) servida pelo próprio servidor
- **Segurança:** senhas com `scrypt`, tokens HMAC-SHA256, webhooks assinados

## Funcionalidades

| Módulo | Recursos |
|---|---|
| Autenticação | Cadastro, login, token de 7 dias |
| Carteira | Saldo, depósito, saque via PIX, transferência entre contas Getra |
| Cobranças | PIX Copia e Cola (BR Code EMV com CRC16 válido), boleto (linha digitável), cartão com gateway |
| Extrato | Histórico completo com saldo após cada movimentação |
| Webhooks | `POST /api/webhooks/gateway` com assinatura HMAC, eventos de pagamento |
| Dashboard | Recebido no mês, cobranças pagas/pendentes, últimas movimentações |

## Como rodar

```bash
npm install
cp .env.example .env   # ajuste TOKEN_SECRET e demais variáveis
npm start              # http://localhost:3000
```

## API

```
POST   /api/auth/register        { name, email, password }
POST   /api/auth/login           { email, password }
GET    /api/auth/me
POST   /api/charges              { method: pix|card|boleto, amount_cents, description, payer_name?, payer_email? }
GET    /api/charges              ?status=&method=&page=&per_page=
GET    /api/charges/:id
POST   /api/charges/:id/pay      { card_number, card_cvv, card_exp_month, card_exp_year, card_holder }
POST   /api/charges/:id/cancel
GET    /api/wallet/transactions  ?page=&per_page=
GET    /api/wallet/summary
POST   /api/wallet/deposits      { method, amount_cents, card_number? }
POST   /api/wallet/withdrawals   { amount_cents, pix_key }
POST   /api/wallet/transfers     { to_email, amount_cents, description? }
POST   /api/webhooks/gateway     { event, reference } + header x-getra-signature
GET    /api/health
```

Todos os valores são inteiros em **centavos** (`amount_cents`).

## Gateway de pagamento

O provedor padrão é `sandbox` (modo de teste):

- Cartões válidos por Luhn são **aprovados** — exceto os terminados em `0000` (recusados) e CVV inválido.
- PIX e boleto são confirmados via `POST /api/charges/:id/pay` ou webhook `payment.succeeded`.

Para conectar um provedor real (ex.: Mercado Pago, Pagar.me, Stripe), defina no `.env`:

```
GATEWAY_PROVIDER=mercadopago
GATEWAY_API_KEY=seu-token
```

e implemente a função `providerCharge` em `server/gateway.js` — toda a aplicação consome apenas essa interface.

## Geração de webhooks de teste

```bash
REF=GETRA<referencia-da-cobranca>
SECRET=getra-whsec-troque
BODY="{\"event\":\"payment.succeeded\",\"reference\":\"$REF\"}"
SIG="sha256=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -r | cut -d' ' -f1)"
curl -X POST http://localhost:3000/api/webhooks/gateway \
  -H "Content-Type: application/json" -H "x-getra-signature: $SIG" -d "$BODY"
```

## Estrutura

```
server/
  index.js          servidor Express + static
  db.js             schema SQLite e helper de transações
  auth.js           scrypt, tokens HMAC, middleware
  pix.js            BR Code EMV (PIX), linha digitável, referências
  gateway.js        adaptador de provedor de pagamento
  routes/           auth, charges, wallet, webhooks
public/             SPA (index.html, app.js, styles.css)
```

## Publicação real (Supabase + GitHub Pages)

O Getra pode rodar 100% em infraestrutura real:

- **Backend:** Supabase — Postgres (`supabase/migrations/0001_init.sql`), Auth e Edge Functions (`supabase/functions/`)
- **Frontend:** site estático em `site/` publicado no GitHub Pages

### Passos

1. Crie um projeto gratuito em [supabase.com](https://supabase.com) e execute a migração `supabase/migrations/0001_init.sql` (SQL Editor).
2. Faça o deploy das funções: `supabase functions deploy create-charge` e `supabase functions deploy webhook-gateway` (requer `SUPABASE_ACCESS_TOKEN`).
3. Configure os secrets das funções (Dashboard → Edge Functions → Secrets): `PIX_KEY` (sua chave PIX real de recebimento), `PIX_MERCHANT_NAME`, `PIX_MERCHANT_CITY`, `GATEWAY_WEBHOOK_SECRET`.
4. Preencha `site/config.js` com `SUPABASE_URL` e `SUPABASE_ANON_KEY` (Settings → API).
5. Publie a pasta `site/` no GitHub Pages (Settings → Pages).

### Integração de cartão (gateway real)

Para cobranças de cartão reais, defina nas funções os secrets `GATEWAY_PROVIDER`, `GATEWAY_API_KEY` (ex.: Mercado Pago, Stripe, Asaas) e implemente a chamada na `create-charge`/`pay-charge` — os webhooks de confirmação chegam em `/functions/v1/webhook-gateway` com o header `x-getra-signature` (HMAC-SHA256).

### Node.js standalone (opcional)

A versão com servidor próprio permanece disponível: `npm install && npm start`.
