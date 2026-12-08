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
  index.js          nó da chain: API REST, persistência e static
  chain.js          blocos, PoW, halving, supply, validação, saldos
  wallet.js         chaves ECDSA, endereços, assinatura/verificação
public/             carteira web (index.html, app.js, styles.css)
```

## Legado (versão BRL de pagamentos)

As primeiras iterações do projeto ficam preservadas no repositório, sem uso pelo nó atual:

- `server/db.js`, `server/auth.js`, `server/pix.js`, `server/gateway.js`, `server/routes/` — sistema BRL (PIX/cartão/boleto) com SQLite
- `supabase/`, `site/` — variante Supabase + GitHub Pages
- `mistral.json`, `deploy/` — configuração de deploy em container

## Publicação

O nó da blockchain é um processo de servidor: o GitHub Pages (estático) sozinho não consegue executá-lo. Opções reais de publicação:

1. **VPS próprio** (barato e sem terceiros no protocolo): `npm install && npm start` atrás de um proxy com HTTPS.
2. **Container**: `deploy/docker/Dockerfile.getra` (imagem Node 22, `node server/index.js`).
3. **Plataformas com runtime Node** (Render, Railway, Fly.io): apontar o start command para `node server/index.js`.
