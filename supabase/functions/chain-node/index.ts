// Getra Chain Node — Edge Function (Deno).
// Expõe a mesma API do nó standalone (server/index.js), com os blocos no Postgres.
// Verificação de assinaturas WebCrypto, PoW e regras de consenso em ./logic.ts.
// Deploy sugerido: supabase functions deploy chain-node --no-verify-jwt (API pública).

import {
  DIFFICULTY, MAX_SUPPLY, MAX_TXS_PER_BLOCK,
  addressFromPubJwk, coinbaseTx, computeBalances, currentReward, hashBlock,
  minedSupply, mine, nextDifficulty, txHash, validateChain, verifyTransaction,
} from './logic.ts';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const HEADERS = {
  apikey: SB_KEY,
  Authorization: `Bearer ${SB_KEY}`,
  'Content-Type': 'application/json',
};

type Row = Record<string, unknown>;

async function sbGet(path: string): Promise<unknown[]> {
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: HEADERS });
  if (!res.ok) throw new Error(`postgrest ${res.status}: ${await res.text()}`);
  return res.json();
}

async function sbInsert(table: string, rows: unknown): Promise<{ status: number; body: string }> {
  const res = await fetch(`${SB_URL}/rest/v1/${table}`, {
    method: 'POST',
    headers: { ...HEADERS, Prefer: 'resolution=none' },
    body: JSON.stringify(rows),
  });
  return { status: res.status, body: await res.text() };
}

async function sbDelete(path: string): Promise<void> {
  await fetch(`${SB_URL}/rest/v1/${path}`, { method: 'DELETE', headers: HEADERS });
}

function toBlock(row: Row) {
  return {
    index: Number(row.height),
    hash: row.hash,
    previousHash: row.previous_hash,
    timestamp: Number(row.block_timestamp),
    difficulty: Number(row.difficulty),
    nonce: Number(row.nonce),
    transactions: row.transactions,
  };
}

function toRow(block: Record<string, unknown>) {
  return {
    height: block.index,
    hash: block.hash,
    previous_hash: block.previousHash,
    block_timestamp: block.timestamp,
    difficulty: block.difficulty,
    nonce: block.nonce,
    transactions: block.transactions,
  };
}

async function loadChain(): Promise<Record<string, unknown>[]> {
  const rows = await sbGet(
    'chain_blocks?select=height,hash,previous_hash,block_timestamp,difficulty,nonce,transactions&order=height.asc');
  return rows.map(toBlock);
}

async function loadMempool(): Promise<Record<string, unknown>[]> {
  const rows = await sbGet('chain_mempool?select=tx_hash,tx&order=created_at.asc');
  return rows.map((r) => ({ ...(r as Row).tx as Record<string, unknown>, hash: (r as Row).tx_hash }));
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function fail(res: { status: number; body: string }) {
  let msg = 'erro no banco de dados';
  try {
    msg = JSON.parse(res.body).message || msg;
  } catch { /* mantém mensagem padrão */ }
  return json({ error: msg }, res.status === 409 ? 409 : 500);
}

async function handleGet(url: URL) {
  const action = url.searchParams.get('action');
  const chain = await loadChain();

  if (action === 'status') {
    const mempool = await loadMempool();
    const check = await validateChain(chain);
    const last = chain[chain.length - 1];
    return json({
      initialized: chain.length > 0,
      height: chain.length,
      difficulty: last ? last.difficulty : DIFFICULTY,
      supply: minedSupply(chain),
      max_supply: MAX_SUPPLY,
      mempool_size: mempool.length,
      chain_valid: check.valid,
      reason: check.reason ?? null,
    });
  }

  if (action === 'chain') {
    const limit = Math.min(Number(url.searchParams.get('limit')) || 100, 500);
    return json({ height: chain.length, chain: chain.slice(-limit) });
  }

  if (action === 'block') {
    const height = Number(url.searchParams.get('height'));
    const block = chain[height];
    if (!block) return json({ error: 'bloco não encontrado' }, 404);
    return json(block);
  }

  if (action === 'balances') {
    const mempool = await loadMempool();
    return json({ balances: Object.fromEntries(computeBalances(chain, mempool)) });
  }

  if (action === 'balance') {
    const address = url.searchParams.get('address') || '';
    const mempool = await loadMempool();
    const balance = computeBalances(chain, mempool).get(address) || 0;
    return json({ address, balance });
  }

  if (action === 'mempool') {
    return json({ transactions: await loadMempool() });
  }

  if (action === 'txs') {
    const address = url.searchParams.get('address') || '';
    const mempool = await loadMempool();
    const confirmed = chain.flatMap((block: Record<string, unknown>) =>
      (block.transactions as Record<string, unknown>[])
        .filter((tx) => tx.to === address || tx.from === address)
        .map((tx) => ({ ...tx, block: block.index, confirmed: true })));
    const pending = mempool
      .filter((tx) => tx.to === address || tx.from === address)
      .map((tx) => ({ ...tx, block: null, confirmed: false }));
    return json({ confirmed, pending });
  }

  if (action === 'explorer') {
    const mempool = await loadMempool();
    const check = await validateChain(chain);
    return json({
      height: chain.length,
      blocks: chain.slice(-20).reverse(),
      mempool,
      valid: check.valid,
    });
  }

  return json({ error: 'ação inválida' }, 400);
}

async function handlePost(body: Record<string, unknown>) {
  const action = body.action as string;

  if (action === 'genesis') {
    const chain = await loadChain();
    if (chain.length) return json({ error: 'rede já inicializada' }, 409);
    const publicJwk = body.publicJwk as Record<string, unknown> | undefined;
    if (!publicJwk?.x || !publicJwk?.y || publicJwk?.crv !== 'P-256') {
      return json({ error: 'publicJwk (P-256) é obrigatório' }, 400);
    }
    const founder = await addressFromPubJwk(publicJwk as never);
    const genesis = {
      index: 0,
      timestamp: Date.now(),
      previousHash: '0'.repeat(64),
      difficulty: DIFFICULTY,
      nonce: 0,
      transactions: [coinbaseTx({ to: founder, amount: 0, height: 0 })],
    };
    await mine(genesis);
    const res = await sbInsert('chain_blocks', toRow(genesis));
    if (res.status >= 300) return fail(res);
    return json({ founder, block: genesis }, 201);
  }

  if (action === 'tx') {
    const chain = await loadChain();
    if (!chain.length) return json({ error: 'rede não inicializada' }, 409);
    const tx = body.tx as Record<string, unknown> | undefined;
    if (!tx) return json({ error: 'tx é obrigatória' }, 400);
    if (tx.type === 'coinbase') return json({ error: 'coinbase só é criada ao minerar' }, 400);
    if (!Number.isInteger(tx.amount) || (tx.amount as number) <= 0) return json({ error: 'valor inválido' }, 400);
    if (tx.from === tx.to) return json({ error: 'remetente e destinatário iguais' }, 400);
    if (!(await verifyTransaction(tx as never))) return json({ error: 'assinatura inválida' }, 400);

    const hash = await txHash(tx as never);
    const mempool = await loadMempool();
    const known = new Set<string>([...mempool.map((t) => t.hash as string)]);
    for (const b of chain) {
      for (const t of b.transactions as Record<string, unknown>[]) known.add(await txHash(t as never));
    }
    if (known.has(hash)) return json({ error: 'transação duplicada' }, 409);

    const balances = computeBalances(chain, mempool);
    if ((balances.get(tx.from as string) || 0) < (tx.amount as number)) {
      return json({ error: 'saldo insuficiente' }, 402);
    }

    const res = await sbInsert('chain_mempool', { tx_hash: hash, tx });
    if (res.status >= 300) return fail(res);
    return json({ ok: true, hash, mempool_size: mempool.length + 1 }, 201);
  }

  if (action === 'mine-template') {
    const chain = await loadChain();
    if (!chain.length) return json({ error: 'rede não inicializada' }, 409);
    const minerAddress = body.minerAddress as string;
    if (!minerAddress) return json({ error: 'minerAddress é obrigatório' }, 400);

    const height = chain.length;
    const supply = minedSupply(chain);
    let reward = currentReward(height);
    if (supply + reward > MAX_SUPPLY) reward = MAX_SUPPLY - supply;

    const mempool = await loadMempool();
    return json({
      height,
      previousHash: (chain[chain.length - 1] as Record<string, unknown>).hash,
      difficulty: nextDifficulty(chain),
      reward,
      supply,
      minerAddress,
      transactions: mempool.slice(0, Math.max(MAX_TXS_PER_BLOCK - (reward > 0 ? 1 : 0), 0)),
    });
  }

  if (action === 'mine-submit') {
    const chain = await loadChain();
    if (!chain.length) return json({ error: 'rede não inicializada' }, 409);
    const block = body.block as Record<string, unknown> | undefined;
    if (!block) return json({ error: 'block é obrigatório' }, 400);

    const height = chain.length;
    const last = chain[chain.length - 1] as Record<string, unknown>;
    const difficulty = nextDifficulty(chain);

    if (block.index !== height) return json({ error: 'índice do bloco inválido' }, 400);
    if (block.previousHash !== last.hash) return json({ error: 'previousHash inválido' }, 400);
    if (block.difficulty !== difficulty) return json({ error: 'dificuldade inválida' }, 400);

    const hash = await hashBlock(block as never);
    if (hash !== block.hash) return json({ error: 'hash inválido' }, 400);
    if (!hash.startsWith('0'.repeat(difficulty))) return json({ error: 'prova de trabalho inválida' }, 400);

    const transactions = (block.transactions as Record<string, unknown>[]) || [];
    if (transactions.length > MAX_TXS_PER_BLOCK) return json({ error: 'bloco acima do limite de transações' }, 400);

    const coinbases = transactions.filter((t) => t.type === 'coinbase');
    if (coinbases.length > 1) return json({ error: 'no máximo uma coinbase por bloco' }, 400);
    const supply = minedSupply(chain);
    const reward = currentReward(height);
    if (coinbases.length) {
      const amount = coinbases[0].amount as number;
      if (amount > reward) return json({ error: 'recompensa excedente' }, 400);
      if (supply + amount > MAX_SUPPLY) return json({ error: 'supply máximo atingido' }, 400);
      if (coinbases[0].to !== body.minerAddress) return json({ error: 'coinbase deve pagar o minerador informado' }, 400);
    }

    const mempool = await loadMempool();
    const byHash = new Map(mempool.map((t) => [t.hash as string, t]));
    const included: string[] = [];
    for (const tx of transactions) {
      if (tx.type === 'coinbase') continue;
      if (!(await verifyTransaction(tx as never))) return json({ error: 'transação com assinatura inválida' }, 400);
      const h = await txHash(tx as never);
      if (!byHash.has(h)) return json({ error: 'transação fora do mempool' }, 400);
      included.push(h);
    }

    const res = await sbInsert('chain_blocks', toRow(block));
    if (res.status >= 300) return fail(res);
    if (included.length) {
      await sbDelete(`chain_mempool?tx_hash=in.(${included.map((h) => `"${h}"`).join(',')})`);
    }
    return json({
      ok: true,
      block,
      reward: coinbases.length ? coinbases[0].amount : 0,
      height: height + 1,
      supply: supply + (coinbases.length ? coinbases[0].amount as number : 0),
    }, 201);
  }

  return json({ error: 'ação inválida' }, 400);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const url = new URL(req.url);
    if (req.method === 'GET') return await handleGet(url);
    if (req.method === 'POST') return await handlePost(await req.json());
    return json({ error: 'método não suportado' }, 405);
  } catch (err) {
    console.error(err);
    return json({ error: 'erro interno' }, 500);
  }
});
