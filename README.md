# Getra Coin (GTC) 💜

Criptomoeda completa e **autossuficiente**, sem qualquer conexão com terceiros: blockchain própria com prova de trabalho, carteiras de chaves públicas/privadas (ECDSA P-256), transações assinadas no navegador e supply limitado a **21 milhões de GTC** — seguindo o modelo das criptomoedas existentes.

## Como funciona

| Conceito | Implementação |
|---|---|
| Blockchain | `server/chain.js` — blocos encadeados por SHA-256, validação completa da cadeia |
| Consenso | Prova de trabalho (zeros hex à esquerda), dificuldade inicial 4, ajuste a cada 10 blocos (alvo: 1 bloco/30s) |
| Recompensa | 50 GTC por bloco, **halving** a cada 210.000 blocos, teto de 21.000.000 GTC |
| Carteiras | Par de chaves ECDSA P-256 gerada no navegador (WebCrypto); endereço = `GTC` + SHA-256 da chave pública (40 hex) |
| Transações | `{ from, to, amount, timestamp, nonce }` assinadas com a chave privada; o nó verifica a assinatura antes de aceitar no mempool |
| Unidades | 1 GTC = 100 unidades (valores inteiros em unidades menores) |
| Mempool | FIFO, sem duplicatas (por hash da transação); incluído nos saldos ainda não minerados |
| Persistência | `data/chain.json` (fora do git); a cadeia é revalidada ao iniciar |

Nenhuma chave privada nunca sai do navegador — o servidor só recebe chaves **públicas** e assinaturas.

## Como rodar

```bash
npm install
npm start        # http://localhost:3000
```

## Usando

1. **Criar carteira** — o navegador gera sua chave ECDSA P-256 e o endereço GTC (exporte a chave privada no formato JWK e guarde-a: é a única forma de acessar os fundos).
2. **Gênesis** — a rede nasce uma única vez: a primeira pessoa informa a chave pública e o bloco gênio é criado (coinbase inicial com valor 0).
3. **Minerar** — qualquer carteira pode minerar: o nó monta um bloco com o mempool + coinbase (recompensa para o minerador) e resolve o PoW.
4. **Enviar** — informe endereço de destino e valor; a transação é assinada no navegador e verificada pelo nó (saldo, nonce e assinatura).
5. **Explorar** — blocos, transações e saldos em tempo real.

## API do nó

```
GET  /api/health
GET  /api/status                     altura, dificuldade, supply, validade da chain
POST /api/genesis                    { publicJwk } — cria o bloco gênio (uma única vez)
GET  /api/chain                      ?limit= (explorer, mais recentes primeiro)
GET  /api/blocks/:height
GET  /api/balances                   todos os saldos
GET  /api/balance/:address
GET  /api/mempool
POST /api/tx                         { type, from, to, amount, timestamp, nonce, pubKeyJwk, signature }
POST /api/mine                       { minerAddress }
GET  /api/txs/:address               extrato da carteira
GET  /api/explorer                   visão resumida para a UI
```

## Estrutura

```
server/
  index.js                        nó da chain (standalone): API REST, persistência e static
  chain.js                        blocos, PoW, halving, supply, validação, saldos
  wallet.js                       chaves ECDSA, endereços, assinatura/verificação
public/                           carteira web do nó standalone
supabase/
  migrations/0003_getra_chain.sql blocos e mempool no Postgres (RLS)
  functions/chain-node/           nó da chain em Edge Function (Deno) + logic.ts compartilhado
site/                             carteira estática para GitHub Pages (usa config.js)
.github/workflows/                deploy Supabase + GitHub Pages
```

## Legado (versão BRL de pagamentos)

As primeiras iterações do projeto ficam preservadas no repositório, sem uso pelo nó atual:

- `server/db.js`, `server/auth.js`, `server/pix.js`, `server/gateway.js`, `server/routes/` — sistema BRL (PIX/cartão/boleto) com SQLite
- `supabase/migrations/0001_init.sql`, `0002_getra_coin.sql` e `supabase/functions/create-charge`, `webhook-gateway` — variante BRL no Supabase
- `mistral.json`, `deploy/` — configuração de deploy em container

## Publicação com GitHub + Supabase

A carteira roda no GitHub Pages e o **nó da blockchain roda em Supabase**: uma Edge Function (Deno) executa a mesma lógica de consenso (`supabase/functions/chain-node/logic.ts`, 100% WebCrypto) e o Postgres armazena os blocos (`chain_blocks`) e o mempool (`chain_mempool`) — migração `supabase/migrations/0003_getra_chain.sql`, com RLS bloqueando acesso direto dos clientes.

O PoW continua real: a Edge Function fornece o gabarito do bloco e **o navegador resolve a prova de trabalho e envia o bloco pronto** (`mine-template` → `mine-submit`), com validação completa no servidor (hash, PoW, dificuldade, assinaturas, recompensa e teto de supply). A lógica Supabase é verificada como bit-a-bit compatível com o nó Node standalone (mesmos hashes e assinaturas).

### Configuração (uma vez)

1. Crie um projeto em [supabase.com](https://supabase.com).
2. No repositório GitHub, configure os secrets (**Settings → Secrets and variables → Actions**):
   - `SUPABASE_ACCESS_TOKEN` — Account → Access Tokens
   - `SUPABASE_PROJECT_ID` — Settings → General → Reference ID
3. No GitHub, ative **Settings → Pages → Source: GitHub Actions**.

### Deploy

O deploy é automático: os workflows em `.github/workflows/` aplicam as migrações, publicam a função `chain-node` (`--no-verify-jwt`, API pública) e publicam a pasta `site/` no Pages a cada push em `main` (ou manualmente em **Actions → Run workflow**).

Manualmente, se preferir:

```bash
supabase link --project-ref SEU_PROJECT_ID
supabase db push
supabase functions deploy chain-node --no-verify-jwt
```

Depois, preencha `site/config.js` com `SUPABASE_URL` (Settings → API) e faça um commit — a carteira publica no `https://SEU_USUARIO.github.io/desenge/`.

### Alternativa: nó próprio (VPS)

O nó standalone continua disponível e é a opção com menor dependência externa: `npm install && npm start` (porta 3000, API idêntica em `/api/*`). A imagem Docker está em `deploy/docker/Dockerfile.getra`.
