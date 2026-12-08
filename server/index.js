import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  DIFFICULTY, MAX_SUPPLY, MAX_TXS_PER_BLOCK,
  coinbaseTx, currentReward, minedSupply, mine,
  nextDifficulty, computeBalances, validateChain,
} from './chain.js';
import { addressFromPubJwk, verifyTransaction, txHash } from './wallet.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });
const chainFile = path.join(dataDir, 'chain.json');

let chain = [];
let mempool = [];

function persist() {
  fs.writeFileSync(chainFile, JSON.stringify({ chain, mempool }, null, 2));
}

function load() {
  if (!fs.existsSync(chainFile)) return;
  const state = JSON.parse(fs.readFileSync(chainFile, 'utf8'));
  chain = state.chain || [];
  mempool = state.mempool || [];
  const check = validateChain(chain);
  if (!check.valid) {
    console.error(`chain inválida: ${check.reason}`);
    process.exit(1);
  }
}

load();

const app = express();
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'getra-chain' }));

app.get('/api/status', (_req, res) => {
  const check = validateChain(chain);
  res.json({
    initialized: chain.length > 0,
    height: chain.length,
    difficulty: chain.length ? chain[chain.length - 1].difficulty : DIFFICULTY,
    supply: minedSupply(chain),
    max_supply: MAX_SUPPLY,
    mempool_size: mempool.length,
    chain_valid: check.valid,
    reason: check.reason || null,
  });
});

app.post('/api/genesis', (req, res) => {
  if (chain.length) return res.status(409).json({ error: 'rede já inicializada' });
  const { publicJwk } = req.body || {};
  if (!publicJwk?.x || !publicJwk?.y || publicJwk?.crv !== 'P-256') {
    return res.status(400).json({ error: 'publicJwk (P-256) é obrigatório' });
  }
  const founder = addressFromPubJwk(publicJwk);
  const genesis = {
    index: 0,
    timestamp: Date.now(),
    previousHash: '0'.repeat(64),
    difficulty: DIFFICULTY,
    nonce: 0,
    transactions: [coinbaseTx({ to: founder, amount: 0, height: 0 })],
  };
  mine(genesis);
  chain = [genesis];
  persist();
  res.status(201).json({ founder, block: genesis });
});

app.get('/api/chain', (_req, res) => {
  res.json({ height: chain.length, chain });
});

app.get('/api/blocks/:height', (req, res) => {
  const block = chain[Number(req.params.height)];
  if (!block) return res.status(404).json({ error: 'bloco não encontrado' });
  res.json(block);
});

app.get('/api/balances', (_req, res) => {
  const balances = Object.fromEntries(computeBalances(chain, mempool));
  res.json({ balances });
});

app.get('/api/balance/:address', (req, res) => {
  const balances = computeBalances(chain, mempool);
  res.json({ address: req.params.address, balance: balances.get(req.params.address) || 0 });
});

app.get('/api/mempool', (_req, res) => res.json({ transactions: mempool }));

app.post('/api/tx', (req, res) => {
  const tx = req.body;
  if (tx.type === 'coinbase') return res.status(400).json({ error: 'coinbase só é criada ao minerar' });
  if (!Number.isInteger(tx.amount) || tx.amount <= 0) return res.status(400).json({ error: 'valor inválido' });
  if (tx.from === tx.to) return res.status(400).json({ error: 'remetente e destinatário iguais' });
  if (!verifyTransaction(tx)) return res.status(400).json({ error: 'assinatura inválida' });

  const hash = txHash(tx);
  const known = new Set([
    ...mempool.map(txHash),
    ...chain.flatMap(b => b.transactions.map(txHash)),
  ]);
  if (known.has(hash)) return res.status(409).json({ error: 'transação duplicada' });

  const balances = computeBalances(chain, mempool);
  if ((balances.get(tx.from) || 0) < tx.amount) {
    return res.status(402).json({ error: 'saldo insuficiente' });
  }

  mempool.push(tx);
  persist();
  res.status(201).json({ ok: true, hash, mempool_size: mempool.length });
});

app.post('/api/mine', (req, res) => {
  if (!chain.length) return res.status(409).json({ error: 'rede não inicializada' });
  const { minerAddress } = req.body || {};
  if (!minerAddress) return res.status(400).json({ error: 'minerAddress é obrigatório' });

  const height = chain.length;
  const supply = minedSupply(chain);
  let reward = currentReward(height);
  if (supply + reward > MAX_SUPPLY) reward = MAX_SUPPLY - supply;

  const transactions = [];
  if (reward > 0) transactions.push(coinbaseTx({ to: minerAddress, amount: reward, height }));
  transactions.push(...mempool.splice(0, MAX_TXS_PER_BLOCK - transactions.length));

  const block = {
    index: height,
    timestamp: Date.now(),
    previousHash: chain[chain.length - 1].hash,
    difficulty: nextDifficulty(chain),
    nonce: 0,
    transactions,
  };
  mine(block);
  chain.push(block);
  persist();

  res.status(201).json({
    ok: true,
    block,
    reward,
    height: chain.length,
    supply: minedSupply(chain),
  });
});

app.get('/api/txs/:address', (req, res) => {
  const address = req.params.address;
  const confirmed = chain.flatMap(block =>
    block.transactions
      .filter(tx => tx.to === address || tx.from === address)
      .map(tx => ({ ...tx, block: block.index, confirmed: true })));
  const pending = mempool
    .filter(tx => tx.to === address || tx.from === address)
    .map(tx => ({ ...tx, block: null, confirmed: false }));
  res.json({ confirmed, pending });
});

app.get('/api/explorer', (_req, res) => {
  res.json({
    height: chain.length,
    blocks: chain.slice(-20).reverse(),
    mempool,
    valid: validateChain(chain).valid,
  });
});

const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(publicDir, 'index.html'));
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'erro interno' });
});

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  console.log(`Getra Chain rodando em http://localhost:${PORT}`);
});
