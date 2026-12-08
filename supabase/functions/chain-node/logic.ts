// Getra Coin — núcleo da blockchain.
// 100% WebCrypto: roda igual na Edge Function (Deno), no Node (testes) e no navegador.
// Espelha exatamente server/chain.js e server/wallet.js (mesmos hashes e assinaturas).

export const DIFFICULTY = 4;
export const DIFFICULTY_ADJUST_INTERVAL = 10;
export const TARGET_BLOCK_TIME_MS = 30_000;
export const BLOCK_REWARD = 50 * 100;
export const HALVING_INTERVAL = 210_000;
export const MAX_SUPPLY = 21_000_000 * 100;
export const MAX_TXS_PER_BLOCK = 200;

const enc = new TextEncoder();

export async function sha256Hex(str) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(str));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export function canonicalJwk(jwk) {
  const { crv, x, y } = jwk;
  return JSON.stringify({ crv, kty: 'EC', x, y });
}

export async function addressFromPubJwk(pubJwk) {
  return 'GTC' + (await sha256Hex(canonicalJwk(pubJwk))).slice(0, 40);
}

export function txHashPreimage(tx) {
  return JSON.stringify({
    from: tx.from,
    to: tx.to,
    amount: tx.amount,
    timestamp: tx.timestamp,
    nonce: tx.nonce ?? 0,
  });
}

export async function txHash(tx) {
  return sha256Hex(txHashPreimage(tx));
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

export async function hashBlock(block) {
  return sha256Hex(JSON.stringify({
    index: block.index,
    timestamp: block.timestamp,
    transactions: block.transactions,
    previousHash: block.previousHash,
    nonce: block.nonce,
  }));
}

export async function mine(block) {
  block.nonce = 0;
  let hash = await hashBlock(block);
  const target = '0'.repeat(block.difficulty);
  while (!hash.startsWith(target)) {
    block.nonce++;
    hash = await hashBlock(block);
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

export async function verifyTransaction(tx) {
  if (tx.type === 'coinbase') return true;
  if (!tx.pubKeyJwk || !tx.signature) return false;
  if (tx.from !== (await addressFromPubJwk(tx.pubKeyJwk))) return false;
  try {
    const key = await crypto.subtle.importKey(
      'jwk', tx.pubKeyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      Uint8Array.from(atob(tx.signature), c => c.charCodeAt(0)),
      enc.encode(txHashPreimage(tx)),
    );
  } catch {
    return false;
  }
}

export async function validateChain(chain) {
  if (!chain.length) return { valid: true, reason: 'chain vazia' };
  for (let i = 0; i < chain.length; i++) {
    const block = chain[i];
    if (block.index !== i) return { valid: false, reason: `índice inválido no bloco ${i}` };
    if ((await hashBlock(block)) !== block.hash) return { valid: false, reason: `hash inválido no bloco ${i}` };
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
