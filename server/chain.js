import crypto from 'node:crypto';

export const DIFFICULTY = 4;
export const DIFFICULTY_ADJUST_INTERVAL = 10;
export const TARGET_BLOCK_TIME_MS = 30_000;
export const BLOCK_REWARD = 50 * 100;
export const HALVING_INTERVAL = 210_000;
export const MAX_SUPPLY = 21_000_000 * 100;
export const MAX_TXS_PER_BLOCK = 200;

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function hashBlock(block) {
  return sha256(JSON.stringify({
    index: block.index,
    timestamp: block.timestamp,
    transactions: block.transactions,
    previousHash: block.previousHash,
    nonce: block.nonce,
  }));
}

export function coinbaseTx({ to, amount, height }) {
  return {
    type: 'coinbase',
    from: 'COINBASE',
    to,
    amount,
    timestamp: Date.now(),
    height,
  };
}

export function currentReward(height) {
  const halvings = Math.floor(height / HALVING_INTERVAL);
  const reward = Math.floor(BLOCK_REWARD / 2 ** halvings);
  return reward > 0 ? reward : 0;
}

export function minedSupply(chain) {
  let supply = 0;
  for (const block of chain) {
    for (const tx of block.transactions) {
      if (tx.type === 'coinbase') supply += tx.amount;
    }
  }
  return supply;
}

export function mine(block) {
  block.nonce = 0;
  let hash = hashBlock(block);
  const target = '0'.repeat(block.difficulty);
  while (!hash.startsWith(target)) {
    block.nonce++;
    hash = hashBlock(block);
  }
  block.hash = hash;
  return block;
}

export function nextDifficulty(chain) {
  const height = chain.length;
  if (height < DIFFICULTY_ADJUST_INTERVAL || height % DIFFICULTY_ADJUST_INTERVAL !== 0) {
    return DIFFICULTY;
  }
  const last = chain[chain.length - 1];
  const first = chain[chain.length - DIFFICULTY_ADJUST_INTERVAL];
  const actual = last.timestamp - first.timestamp;
  const expected = TARGET_BLOCK_TIME_MS * DIFFICULTY_ADJUST_INTERVAL;
  if (actual < expected / 2) return Math.min((last.difficulty ?? DIFFICULTY) + 1, 8);
  if (actual > expected * 2) return Math.max((last.difficulty ?? DIFFICULTY) - 1, 2);
  return last.difficulty ?? DIFFICULTY;
}

export function computeBalances(chain, mempool = []) {
  const balances = new Map();
  const apply = (tx) => {
    if (tx.type === 'coinbase') {
      balances.set(tx.to, (balances.get(tx.to) || 0) + tx.amount);
      return;
    }
    balances.set(tx.from, (balances.get(tx.from) || 0) - tx.amount);
    balances.set(tx.to, (balances.get(tx.to) || 0) + tx.amount);
  };
  for (const block of chain) for (const tx of block.transactions) apply(tx);
  for (const tx of mempool) apply(tx);
  return balances;
}

export function validateChain(chain) {
  if (!chain.length) return { valid: true, reason: 'chain vazia' };
  for (let i = 0; i < chain.length; i++) {
    const block = chain[i];
    if (block.index !== i) return { valid: false, reason: `índice inválido no bloco ${i}` };
    if (hashBlock(block) !== block.hash) return { valid: false, reason: `hash inválido no bloco ${i}` };
    if (!block.hash.startsWith('0'.repeat(block.difficulty ?? DIFFICULTY))) {
      return { valid: false, reason: `prova de trabalho inválida no bloco ${i}` };
    }
    if (i > 0 && block.previousHash !== chain[i - 1].hash) {
      return { valid: false, reason: `previousHash inválido no bloco ${i}` };
    }
    for (const tx of block.transactions) {
      if (tx.type === 'coinbase' && tx.amount > currentReward(block.index)) {
        return { valid: false, reason: `recompensa excedente no bloco ${i}` };
      }
    }
  }
  return { valid: true };
}

export function formatGtc(cents) {
  return (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' GTC';
}
