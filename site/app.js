const $app = document.getElementById('app');
const WALLET_KEY = 'getra_wallet';

const CFG = window.GETRA_CONFIG || {};
if (!CFG.SUPABASE_URL) {
  document.body.innerHTML = '<p style="color:#fff;font-family:sans-serif;padding:24px">' +
    'Configure <code>site/config.js</code> com o SUPABASE_URL do seu projeto (Dashboard → Settings → API).</p>';
  throw new Error('GETRA_CONFIG incompleto');
}
const NODE = `${CFG.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/${CFG.CHAIN_FUNCTION || 'chain-node'}`;

let wallet = null;
let status = null;
let view = 'carteira';

function fmtGtc(cents) {
  return (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' GTC';
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer;
function toast(msg, type = '') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

async function api(action, body = null) {
  const opts = { headers: { 'Content-Type': 'application/json' } };
  if (body) {
    opts.method = 'POST';
    opts.body = JSON.stringify({ action, ...body });
  }
  const res = await fetch(`${NODE}?action=${encodeURIComponent(action)}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'erro na rede');
  return data;
}

async function sha256Hex(str) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function b64(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}

async function createWallet() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const canonical = JSON.stringify({ crv: publicJwk.crv, kty: 'EC', x: publicJwk.x, y: publicJwk.y });
  const address = 'GTC' + (await sha256Hex(canonical)).slice(0, 40);
  return { address, publicJwk, privateJwk };
}

function saveWallet(w) {
  localStorage.setItem(WALLET_KEY, JSON.stringify(w));
  wallet = w;
}

async function importWallet() {
  const raw = prompt('Cole a chave privada (JWK JSON):');
  if (!raw) return;
  try {
    const privateJwk = JSON.parse(raw);
    const privKey = await crypto.subtle.importKey(
      'jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
    const publicJwk = await crypto.subtle.exportKey('jwk', privKey);
    const canonical = JSON.stringify({ crv: publicJwk.crv, kty: 'EC', x: publicJwk.x, y: publicJwk.y });
    saveWallet({ address: 'GTC' + (await sha256Hex(canonical)).slice(0, 40), publicJwk, privateJwk });
    toast('Carteira importada!', 'success');
    boot();
  } catch {
    toast('Chave privada inválida', 'error');
  }
}

async function signTransaction(tx) {
  const key = await crypto.subtle.importKey(
    'jwk', wallet.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const preimage = JSON.stringify({
    from: tx.from, to: tx.to, amount: tx.amount, timestamp: tx.timestamp, nonce: tx.nonce ?? 0,
  });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(preimage));
  return b64(sig);
}

async function hashBlock(block) {
  return sha256Hex(JSON.stringify({
    index: block.index,
    timestamp: block.timestamp,
    transactions: block.transactions,
    previousHash: block.previousHash,
    nonce: block.nonce,
  }));
}

async function mineBlock(block, onProgress) {
  const target = '0'.repeat(block.difficulty);
  block.nonce = 0;
  let hash = await hashBlock(block);
  while (!hash.startsWith(target)) {
    block.nonce++;
    hash = await hashBlock(block);
    if (block.nonce % 500 === 0) {
      onProgress?.(block.nonce);
      await new Promise(r => setTimeout(r));
    }
  }
  block.hash = hash;
  return block;
}

function navItems() {
  return [
    ['carteira', '◎', 'Carteira'],
    ['enviar', '↗', 'Enviar GTC'],
    ['minerar', '⛏', 'Minerar'],
    ['explorador', '⬡', 'Explorador'],
    ['extrato', '⇅', 'Extrato'],
  ];
}

function renderShell() {
  $app.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="brand"><div class="brand-logo">G</div>Getra Coin</div>
        ${navItems().map(([id, icon, label]) =>
          `<button class="nav-item ${view === id ? 'active' : ''}" data-view="${id}"><span class="icon">${icon}</span> ${label}</button>`).join('')}
        <div class="spacer"></div>
        <div class="user-box">
          <div class="name">Carteira ativa</div>
          <div class="email" style="font-family:ui-monospace,monospace">${esc(wallet.address)}</div>
          <button class="link" id="forget" style="background:none;border:none;padding:8px 0 0;cursor:pointer;font-family:inherit">Remover carteira deste dispositivo</button>
        </div>
      </aside>
      <main class="main" id="view"></main>
    </div>`;
  document.querySelectorAll('.nav-item').forEach(b => b.onclick = () => { view = b.dataset.view; renderView(); });
  document.getElementById('forget').onclick = () => {
    if (!confirm('Remover a carteira deste dispositivo? Sem a chave privada, os GTC desta carteira ficam inacessíveis para sempre.')) return;
    localStorage.removeItem(WALLET_KEY);
    wallet = null;
    boot();
  };
}

async function renderView() {
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  const viewEl = document.getElementById('view');
  status = await api('status');

  if (!status.initialized) return renderGenesis(viewEl);
  if (view === 'carteira') return renderWallet(viewEl);
  if (view === 'enviar') return renderSend(viewEl);
  if (view === 'minerar') return renderMine(viewEl);
  if (view === 'explorador') return renderExplorer(viewEl);
  if (view === 'extrato') return renderTxs(viewEl);
}

function renderGenesis(viewEl) {
  viewEl.innerHTML = `
    <div class="topbar"><h2>Inicializar a rede Getra</h2></div>
    <div class="card">
      <p class="muted">A blockchain ainda não existe. O bloco gênese será criado vinculado à sua carteira
      (${esc(wallet.address)}) como endereço fundador. Toda a emissão de GTC passa a ocorrer exclusivamente por mineração,
      com recompensa inicial de 50 GTC por bloco e oferta máxima de 21 milhões.</p>
      <button class="btn mt" id="genesis">Criar bloco gênese</button>
    </div>`;
  document.getElementById('genesis').onclick = async () => {
    try {
      const res = await api('genesis', { publicJwk: wallet.publicJwk });
      toast(`Bloco gênese criado! Fundador: ${res.founder.slice(0, 18)}…`, 'success');
      renderView();
    } catch (e) { toast(e.message, 'error'); }
  };
}

async function renderWallet(viewEl) {
  const { balance } = await fetch(`${NODE}?action=balance&address=${encodeURIComponent(wallet.address)}`).then(r => r.json());
  viewEl.innerHTML = `
    <div class="topbar"><h2>Carteira</h2></div>
    <div class="balance-card">
      <div class="label">Saldo GTC</div>
      <div class="value">${fmtGtc(balance)}</div>
      <div class="muted" style="font-family:ui-monospace,monospace">${esc(wallet.address)}</div>
    </div>
    <div class="grid cols-3">
      <div class="card stat"><div class="label">Altura da rede</div><div class="value">${status.height}</div></div>
      <div class="card stat"><div class="label">GTC emitidos</div><div class="value">${fmtGtc(status.supply)}</div></div>
      <div class="card stat"><div class="label">Dificuldade</div><div class="value">${status.difficulty}</div></div>
    </div>
    <div class="card mt">
      <div class="row-between"><h3 style="font-size:16px">Chave privada</h3>
        <button class="btn small ghost" id="show-key">Revelar</button></div>
      <p class="muted mt-sm">Guardada apenas neste navegador. Faça backup — sem ela, os GTC são irrecuperáveis.</p>
      <div class="pix-code-box hidden" id="key-box">${esc(JSON.stringify(wallet.privateJwk))}</div>
    </div>`;
  document.getElementById('show-key').onclick = () =>
    document.getElementById('key-box').classList.toggle('hidden');
}

function renderSend(viewEl) {
  viewEl.innerHTML = `
    <div class="topbar"><h2>Enviar GTC</h2></div>
    <div class="card">
      <form id="send-form">
        <label>Endereço de destino</label>
        <input id="to" required placeholder="GTC…" style="font-family:ui-monospace,monospace" />
        <label>Valor (GTC)</label>
        <input id="amount" type="number" min="0.01" step="0.01" required placeholder="0,00" />
        <button class="btn full mt" type="submit">Assinar e transmitir</button>
      </form>
      <p class="muted mt">A transação entra no mempool e é confirmada no próximo bloco minerado.</p>
    </div>`;
  document.getElementById('send-form').onsubmit = async (e) => {
    e.preventDefault();
    const to = document.getElementById('to').value.trim();
    const amount = Math.round(parseFloat(document.getElementById('amount').value) * 100);
    if (!to.startsWith('GTC') || to.length !== 43) return toast('Endereço inválido', 'error');
    if (!Number.isInteger(amount) || amount <= 0) return toast('Valor inválido', 'error');
    try {
      const tx = {
        type: 'transfer',
        from: wallet.address,
        to,
        amount,
        timestamp: Date.now(),
        nonce: 0,
        pubKeyJwk: wallet.publicJwk,
      };
      tx.signature = await signTransaction(tx);
      const res = await api('tx', { tx });
      toast(`Transação no mempool (${res.hash.slice(0, 12)}…). Minere um bloco para confirmar.`, 'success');
      view = 'minerar';
      renderView();
    } catch (err) { toast(err.message, 'error'); }
  };
}

function renderMine(viewEl) {
  viewEl.innerHTML = `
    <div class="topbar"><h2>Minerar</h2></div>
    <div class="card">
      <p class="muted">A prova de trabalho roda neste dispositivo: o nó fornece o gabarito do bloco
      (altura, hash anterior, dificuldade e mempool), o navegador resolve o PoW e envia o bloco pronto.
      A recompensa (${fmtGtc(Math.floor(50 * 100 / 2 ** Math.floor(status.height / 210000)))}) é creditada na sua carteira.</p>
      <div class="grid cols-3 mt">
        <div class="stat"><div class="label">Altura</div><div class="value">${status.height}</div></div>
        <div class="stat"><div class="label">No mempool</div><div class="value">${status.mempool_size}</div></div>
        <div class="stat"><div class="label">Dificuldade</div><div class="value">${status.difficulty}</div></div>
      </div>
      <button class="btn success mt" id="mine">Minerar agora</button>
      <div id="mine-result"></div>
    </div>`;
  document.getElementById('mine').onclick = async (e) => {
    e.target.disabled = true;
    const resultEl = document.getElementById('mine-result');
    resultEl.innerHTML = '<p class="muted mt" id="mine-progress">Buscando gabarito do bloco…</p>';
    try {
      const tpl = await api('mine-template', { minerAddress: wallet.address });
      const block = {
        index: tpl.height,
        timestamp: Date.now(),
        previousHash: tpl.previousHash,
        difficulty: tpl.difficulty,
        nonce: 0,
        transactions: [],
      };
      if (tpl.reward > 0) {
        block.transactions.push({
          type: 'coinbase', from: 'COINBASE', to: wallet.address,
          amount: tpl.reward, timestamp: Date.now(), height: tpl.height,
        });
      }
      block.transactions.push(...tpl.transactions);
      resultEl.innerHTML = '<p class="muted mt" id="mine-progress">Minerando… 0 hashes</p>';
      await mineBlock(block, n => {
        const el = document.getElementById('mine-progress');
        if (el) el.textContent = `Minerando… ${n.toLocaleString('pt-BR')} hashes`;
      });
      const res = await api('mine-submit', { block, minerAddress: wallet.address });
      resultEl.innerHTML = `
        <div class="pix-code-box mt">Bloco #${res.block.index} • hash ${esc(res.block.hash.slice(0, 24))}… • nonce ${res.block.nonce} • recompensa ${fmtGtc(res.reward)}</div>`;
      toast(`Bloco #${res.block.index} minerado! +${fmtGtc(res.reward)}`, 'success');
    } catch (err) { toast(err.message, 'error'); resultEl.innerHTML = ''; }
    e.target.disabled = false;
  };
}

function txRow(tx) {
  const dir = tx.from === wallet.address ? 'neg' : 'pos';
  const label = tx.type === 'coinbase' ? 'Recompensa de mineração' : `De ${esc(tx.from.slice(0, 16))}… para ${esc(tx.to.slice(0, 16))}…`;
  return `
    <tr>
      <td class="muted">${new Date(tx.timestamp).toLocaleString('pt-BR')}</td>
      <td>${label}${tx.block === null ? ' <span class="badge pending">mempool</span>' : ` <span class="muted">bloco #${tx.block}</span>`}</td>
      <td class="amount ${dir}">${tx.from === wallet.address ? '−' : '+'} ${fmtGtc(tx.amount)}</td>
    </tr>`;
}

async function renderTxs(viewEl) {
  viewEl.innerHTML = '<div class="topbar"><h2>Extrato</h2></div><div class="card"><div id="txs"><p class="muted">Carregando…</p></div></div>';
  const { confirmed, pending } = await fetch(`${NODE}?action=txs&address=${encodeURIComponent(wallet.address)}`).then(r => r.json());
  const all = [...pending, ...confirmed];
  document.getElementById('txs').innerHTML = all.length
    ? `<table><thead><tr><th>Data</th><th>Transação</th><th>Valor</th></tr></thead><tbody>${all.map(txRow).join('')}</tbody></table>`
    : '<div class="empty">Nenhuma transação envolvendo esta carteira.</div>';
}

async function renderExplorer(viewEl) {
  viewEl.innerHTML = '<div class="topbar"><h2>Explorador</h2></div><div id="expl"><p class="muted">Carregando…</p></div>';
  const data = await api('explorer');
  document.getElementById('expl').innerHTML = `
    <div class="grid cols-3">
      <div class="card stat"><div class="label">Altura</div><div class="value">${data.height}</div></div>
      <div class="card stat"><div class="label">Mempool</div><div class="value">${data.mempool.length}</div></div>
      <div class="card stat"><div class="label">Integridade</div><div class="value" style="color:${data.valid ? 'var(--accent-2)' : 'var(--danger)'}">${data.valid ? 'Válida ✓' : 'Inválida ✗'}</div></div>
    </div>
    ${data.blocks.map(b => `
      <div class="card mt">
        <div class="row-between">
          <h3 style="font-size:15px">Bloco #${b.index}</h3>
          <span class="muted">${new Date(b.timestamp).toLocaleString('pt-BR')} • ${b.transactions.length} tx • nonce ${b.nonce}</span>
        </div>
        <div class="pix-code-box mt">hash ${esc(b.hash)}<br>anterior ${esc(b.previousHash)}</div>
        <div class="table-wrap mt-sm">
          <table><tbody>
            ${b.transactions.map(tx => `
              <tr>
                <td class="muted">${tx.type === 'coinbase' ? '⛏ coinbase' : esc(tx.from.slice(0, 20)) + '…'}</td>
                <td style="font-family:ui-monospace,monospace;font-size:12px">${esc(tx.to.slice(0, 24))}…</td>
                <td class="amount pos">${fmtGtc(tx.amount)}</td>
              </tr>`).join('')}
          </tbody></table>
        </div>
      </div>`).join('')}`;
}

function renderOnboarding() {
  $app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card">
        <div class="brand"><div class="brand-logo">G</div>Getra Coin</div>
        <h1>Criptomoeda própria, sem terceiros</h1>
        <p class="sub">Blockchain própria com prova de trabalho. Sua chave privada nunca sai deste dispositivo.</p>
        <button class="btn full" id="create">Criar carteira</button>
        <button class="btn ghost full" id="import" style="margin-top:10px">Importar carteira</button>
      </div>
    </div>`;
  document.getElementById('create').onclick = async () => {
    const w = await createWallet();
    saveWallet(w);
    toast('Carteira criada! Faça backup da chave privada.', 'success');
    boot();
  };
  document.getElementById('import').onclick = importWallet;
}

async function boot() {
  const stored = localStorage.getItem(WALLET_KEY);
  if (!stored) { wallet = null; renderOnboarding(); return; }
  wallet = JSON.parse(stored);
  renderShell();
  await renderView();
}

boot();
