const API = '/api';
let token = localStorage.getItem('getra_token') || '';
let me = null;
let currentView = 'dashboard';
let newChargeMethod = 'pix';

const $app = document.getElementById('app');

function fmtMoney(cents) {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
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
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && token) { logout(); }
    throw new Error(data.error || 'erro na requisição');
  }
  return data;
}

function closeModal() {
  document.querySelectorAll('.modal-backdrop').forEach(el => el.remove());
}

function openModal(html) {
  closeModal();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `<div class="modal">${html}</div>`;
  backdrop.addEventListener('click', e => { if (e.target === backdrop) closeModal(); });
  document.body.appendChild(backdrop);
}

const STATUS_LABEL = { pending: 'Pendente', paid: 'Paga', failed: 'Recusada', canceled: 'Cancelada', refunded: 'Reembolsada' };
const KIND_LABEL = { deposit: 'Depósito', charge_payment: 'Cobrança recebida', transfer_in: 'Transferência recebida', transfer_out: 'Transferência enviada', withdrawal: 'Saque', refund: 'Reembolso' };
const METHOD_LABEL = { pix: 'PIX', card: 'Cartão', boleto: 'Boleto' };

function renderAuth(mode = 'login') {
  const isRegister = mode === 'register';
  $app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card">
        <div class="brand"><div class="brand-logo">G</div>Getra</div>
        <h1>${isRegister ? 'Crie sua conta' : 'Bem-vindo de volta'}</h1>
        <p class="sub">${isRegister ? 'Pagamentos e recebimentos em um só lugar.' : 'Acesse sua carteira Getra.'}</p>
        <form id="auth-form">
          ${isRegister ? '<label>Nome completo</label><input name="name" required placeholder="Maria Silva" />' : ''}
          <label>E-mail</label><input name="email" type="email" required placeholder="voce@empresa.com" />
          <label>Senha</label><input name="password" type="password" required minlength="8" placeholder="mínimo 8 caracteres" />
          <button class="btn full" type="submit">${isRegister ? 'Criar conta' : 'Entrar'}</button>
        </form>
        <p class="mt" style="text-align:center">
          ${isRegister
            ? 'Já tem conta? <a class="link" id="switch">Entrar</a>'
            : 'Não tem conta? <a class="link" id="switch">Criar conta</a>'}
        </p>
      </div>
    </div>`;

  document.getElementById('switch').onclick = () => renderAuth(isRegister ? 'login' : 'register');
  document.getElementById('auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const body = Object.fromEntries(fd.entries());
      const res = await api(`/auth/${isRegister ? 'register' : 'login'}`, { method: 'POST', body });
      token = res.token;
      localStorage.setItem('getra_token', token);
      await boot();
      toast(isRegister ? 'Conta criada com sucesso!' : 'Bem-vindo!', 'success');
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  };
}

function renderShell() {
  $app.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <div class="brand"><div class="brand-logo">G</div>Getra</div>
        <button class="nav-item" data-view="dashboard"><span class="icon">◎</span> Início</button>
        <button class="nav-item" data-view="charges"><span class="icon">▤</span> Cobranças</button>
        <button class="nav-item" data-view="transactions"><span class="icon">⇅</span> Extrato</button>
        <div class="spacer"></div>
        <div class="user-box">
          <div class="name">${esc(me.name)}</div>
          <div class="email">${esc(me.email)}</div>
          <button class="link" id="logout" style="background:none;border:none;padding:8px 0 0;cursor:pointer;font-family:inherit">Sair</button>
        </div>
      </aside>
      <main class="main" id="view"></main>
    </div>`;

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.onclick = () => { currentView = btn.dataset.view; renderView(); };
  });
  document.getElementById('logout').onclick = logout;
}

function setActiveNav() {
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === currentView));
}

function logout() {
  token = '';
  localStorage.removeItem('getra_token');
  renderAuth();
}

async function renderView() {
  setActiveNav();
  const view = document.getElementById('view');
  if (currentView === 'dashboard') await renderDashboard(view);
  else if (currentView === 'charges') await renderCharges(view);
  else if (currentView === 'transactions') await renderTransactions(view);
}

async function renderDashboard(view) {
  view.innerHTML = '<p class="muted">Carregando…</p>';
  const [meFresh, summary] = await Promise.all([api('/auth/me'), api('/wallet/summary')]);
  me = { ...me, balance_cents: meFresh.balance_cents };
  const pending = summary.charges_by_status.find(s => s.status === 'pending');
  const paid = summary.charges_by_status.find(s => s.status === 'paid');

  view.innerHTML = `
    <div class="topbar">
      <h2>Olá, ${esc(me.name.split(' ')[0])} 👋</h2>
      <button class="btn" id="new-charge">+ Nova cobrança</button>
    </div>
    <div class="balance-card">
      <div class="label">Saldo disponível</div>
      <div class="value">${fmtMoney(meFresh.balance_cents)}</div>
      <div class="balance-actions">
        <button class="btn small success" id="btn-deposit">Depositar</button>
        <button class="btn small ghost" id="btn-withdraw">Sacar</button>
        <button class="btn small ghost" id="btn-transfer">Transferir</button>
      </div>
    </div>
    <div class="grid cols-3">
      <div class="card stat"><div class="label">Recebido no mês</div><div class="value" style="color:var(--accent-2)">${fmtMoney(summary.month_credits_cents)}</div></div>
      <div class="card stat"><div class="label">Cobranças pagas</div><div class="value">${paid ? paid.n : 0}</div></div>
      <div class="card stat"><div class="label">Cobranças pendentes</div><div class="value" style="color:var(--warn)">${pending ? pending.n : 0}</div></div>
    </div>
    <div class="card mt">
      <div class="row-between">
        <h3 style="font-size:16px">Últimas movimentações</h3>
        <a class="link" id="see-all">Ver extrato completo</a>
      </div>
      <div class="table-wrap mt-sm"><div id="recent"></div></div>
    </div>`;

  document.getElementById('new-charge').onclick = openNewChargeModal;
  document.getElementById('btn-deposit').onclick = openDepositModal;
  document.getElementById('btn-withdraw').onclick = openWithdrawModal;
  document.getElementById('btn-transfer').onclick = openTransferModal;
  document.getElementById('see-all').onclick = () => { currentView = 'transactions'; renderView(); };

  const recent = await api('/wallet/transactions?per_page=6');
  document.getElementById('recent').innerHTML = recent.data.length
    ? txTable(recent.data)
    : '<div class="empty">Nenhuma movimentação ainda. Crie uma cobrança ou faça um depósito.</div>';
}

function txTable(rows) {
  return `<table>
    <thead><tr><th>Data</th><th>Descrição</th><th>Tipo</th><th style="text-align:right">Valor</th></tr></thead>
    <tbody>
      ${rows.map(t => `
        <tr>
          <td class="muted">${fmtDate(t.created_at)}</td>
          <td>${esc(t.description)}</td>
          <td><span class="badge ${t.direction}">${KIND_LABEL[t.kind] || t.kind}</span></td>
          <td class="amount ${t.direction === 'credit' ? 'pos' : 'neg'}" style="text-align:right">
            ${t.direction === 'credit' ? '+' : '−'} ${fmtMoney(t.amount_cents)}
          </td>
        </tr>`).join('')}
    </tbody>
  </table>`;
}

async function renderCharges(view) {
  view.innerHTML = `
    <div class="topbar">
      <h2>Cobranças</h2>
      <button class="btn" id="new-charge">+ Nova cobrança</button>
    </div>
    <div class="card"><div class="table-wrap"><div id="charges-list"><p class="muted">Carregando…</p></div></div></div>`;
  document.getElementById('new-charge').onclick = openNewChargeModal;

  const data = await api('/charges?per_page=50');
  const list = document.getElementById('charges-list');
  if (!data.data.length) {
    list.innerHTML = '<div class="empty">Nenhuma cobrança criada ainda.</div>';
    return;
  }
  list.innerHTML = `<table>
    <thead><tr><th>Referência</th><th>Descrição</th><th>Método</th><th>Valor</th><th>Status</th><th>Criada em</th><th></th></tr></thead>
    <tbody>
      ${data.data.map(c => `
        <tr>
          <td class="muted" style="font-family:ui-monospace,monospace;font-size:12px">${esc(c.reference)}</td>
          <td>${esc(c.description || '—')}</td>
          <td class="method-tag">${METHOD_LABEL[c.method]}</td>
          <td style="font-weight:600">${fmtMoney(c.amount_cents)}</td>
          <td><span class="badge ${c.status}">${STATUS_LABEL[c.status]}</span></td>
          <td class="muted">${fmtDate(c.created_at)}</td>
          <td>
            ${c.status === 'pending' ? `
              ${c.method === 'card'
                ? `<button class="btn small success" data-pay="${c.id}">Pagar</button>`
                : `<button class="btn small ghost" data-show="${c.id}">Ver código</button>`}
              <button class="btn small danger" data-cancel="${c.id}">Cancelar</button>` : ''}
        ${c.status === 'paid' ? `<button class="btn small ghost" data-receipt="${c.id}">Recibo</button>` : ''}
          </td>
        </tr>`).join('')}
    </tbody>
  </table>`;

  list.querySelectorAll('[data-pay]').forEach(b => b.onclick = () => openCardPayModal(Number(b.dataset.pay)));
  list.querySelectorAll('[data-show]').forEach(b => b.onclick = () => showChargeCode(Number(b.dataset.show)));
  list.querySelectorAll('[data-cancel]').forEach(b => b.onclick = async () => {
    if (!confirm('Cancelar esta cobrança?')) return;
    try {
      await api(`/charges/${b.dataset.cancel}/cancel`, { method: 'POST' });
      toast('Cobrança cancelada', 'success');
      renderCharges(view);
    } catch (e) { toast(e.message, 'error'); }
  });
  list.querySelectorAll('[data-receipt]').forEach(b => b.onclick = () => showReceipt(Number(b.dataset.receipt)));
}

function amountInputHtml(id = 'amount') {
  return `<label>Valor (R$)</label><input id="${id}" type="number" min="0.01" step="0.01" required placeholder="0,00" />`;
}

function parseAmount() {
  const raw = document.getElementById('amount').value;
  const cents = Math.round(parseFloat(raw) * 100);
  return Number.isInteger(cents) && cents > 0 ? cents : null;
}

function openNewChargeModal() {
  openModal(`
    <h3>Nova cobrança</h3>
    <p class="sub">Gere um PIX, boleto ou cobre no cartão.</p>
    <form id="charge-form">
      <label>Método</label>
      <div class="method-picker">
        ${['pix', 'boleto', 'card'].map(m => `
          <button type="button" class="method-opt ${m === newChargeMethod ? 'active' : ''}" data-m="${m}">${METHOD_LABEL[m]}</button>`).join('')}
      </div>
      ${amountInputHtml()}
      <label>Descrição</label><input id="desc" placeholder="Mensalidade de outubro" maxlength="200" />
      <label>Nome do pagador (opcional)</label><input id="payer-name" placeholder="João Souza" />
      <label>E-mail do pagador (opcional)</label><input id="payer-email" type="email" placeholder="joao@email.com" />
      <div class="modal-actions">
        <button type="button" class="btn ghost" id="cancel-btn">Cancelar</button>
        <button type="submit" class="btn">Criar cobrança</button>
      </div>
    </form>`);

  document.querySelectorAll('.method-opt').forEach(b => b.onclick = () => {
    newChargeMethod = b.dataset.m;
    document.querySelectorAll('.method-opt').forEach(x => x.classList.toggle('active', x.dataset.m === newChargeMethod));
  });
  document.getElementById('cancel-btn').onclick = closeModal;

  document.getElementById('charge-form').onsubmit = async (e) => {
    e.preventDefault();
    const cents = parseAmount();
    if (!cents) return toast('Informe um valor válido', 'error');
    try {
      const charge = await api('/charges', {
        method: 'POST',
        body: {
          method: newChargeMethod,
          amount_cents: cents,
          description: document.getElementById('desc').value,
          payer_name: document.getElementById('payer-name').value || undefined,
          payer_email: document.getElementById('payer-email').value || undefined,
        },
      });
      closeModal();
      toast('Cobrança criada!', 'success');
      if (newChargeMethod === 'pix' || newChargeMethod === 'boleto') showCodeModal(charge);
      else openCardPayModal(charge.id);
      if (currentView === 'charges') renderView();
    } catch (err) { toast(err.message, 'error'); }
  };
}

async function showChargeCode(id) {
  const c = await api(`/charges/${id}`);
  showCodeModal(c);
}

function showCodeModal(c) {
  const code = c.pix_code || c.boleto_line;
  openModal(`
    <h3>${c.method === 'pix' ? 'PIX Copia e Cola' : 'Linha digitável do boleto'}</h3>
    <p class="sub">${fmtMoney(c.amount_cents)} — ref. ${esc(c.reference)}</p>
    <div class="pix-code-box">${esc(code)}</div>
    <div class="modal-actions">
      <button class="btn ghost" id="close-code">Fechar</button>
      <button class="btn" id="copy-code">Copiar código</button>
    </div>`);
  document.getElementById('close-code').onclick = closeModal;
  document.getElementById('copy-code').onclick = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast('Código copiado!', 'success');
    } catch { toast('Não foi possível copiar', 'error'); }
  };
}

function openCardPayModal(chargeId) {
  openModal(`
    <h3>Pagamento no cartão</h3>
    <p class="sub">Modo sandbox: cartões terminados em 0000 são recusados.</p>
    <form id="card-form">
      <label>Número do cartão</label><input id="card-number" required placeholder="4111 1111 1111 1111" inputmode="numeric" />
      <div class="grid cols-2">
        <div><label>Validade</label><input id="card-exp" required placeholder="12/28" /></div>
        <div><label>CVV</label><input id="card-cvv" required placeholder="123" inputmode="numeric" maxlength="4" /></div>
      </div>
      <label>Nome no cartão</label><input id="card-name" required placeholder="MARIA S SILVA" />
      <div class="modal-actions">
        <button type="button" class="btn ghost" id="cancel-btn">Cancelar</button>
        <button type="submit" class="btn success">Pagar agora</button>
      </div>
    </form>`);
  document.getElementById('cancel-btn').onclick = closeModal;

  document.getElementById('card-form').onsubmit = async (e) => {
    e.preventDefault();
    const [mm, yy] = document.getElementById('card-exp').value.split('/').map(s => s.trim());
    try {
      await api(`/charges/${chargeId}/pay`, {
        method: 'POST',
        body: {
          method: 'card',
          card_number: document.getElementById('card-number').value.replace(/\s/g, ''),
          card_exp_month: mm,
          card_exp_year: yy ? (yy.length === 2 ? '20' + yy : yy) : '',
          card_cvv: document.getElementById('card-cvv').value,
          card_holder: document.getElementById('card-name').value,
        },
      });
      closeModal();
      toast('Pagamento aprovado! 🎉', 'success');
      renderView();
    } catch (err) { toast(err.message, 'error'); }
  };
}

async function showReceipt(id) {
  const c = await api(`/charges/${id}`);
  openModal(`
    <h3>Recibo</h3>
    <p class="sub">Cobrança ${esc(c.reference)}</p>
    <div class="pix-code-box" style="font-family:inherit;font-size:14px">
      <div class="row-between"><span class="muted">Valor</span><strong>${fmtMoney(c.amount_cents)}</strong></div>
      <div class="row-between mt-sm"><span class="muted">Método</span><span>${METHOD_LABEL[c.method]}</span></div>
      <div class="row-between mt-sm"><span class="muted">Status</span><span class="badge ${c.status}">${STATUS_LABEL[c.status]}</span></div>
      <div class="row-between mt-sm"><span class="muted">Pagador</span><span>${esc(c.payer_name || '—')}</span></div>
      <div class="row-between mt-sm"><span class="muted">Paga em</span><span>${fmtDate(c.paid_at)}</span></div>
    </div>
    <div class="modal-actions"><button class="btn ghost" id="close-rec">Fechar</button></div>`);
  document.getElementById('close-rec').onclick = closeModal;
}

function openDepositModal() {
  openModal(`
    <h3>Depositar</h3>
    <p class="sub">Adicione saldo à sua carteira Getra (sandbox).</p>
    <form id="dep-form">
      <label>Método</label>
      <select id="dep-method">
        <option value="pix">PIX</option>
        <option value="card">Cartão</option>
        <option value="boleto">Boleto</option>
      </select>
      ${amountInputHtml()}
      <label>Número do cartão (se cartão)</label><input id="dep-card" placeholder="4111 1111 1111 1111" inputmode="numeric" />
      <div class="modal-actions">
        <button type="button" class="btn ghost" id="cancel-btn">Cancelar</button>
        <button type="submit" class="btn success">Depositar</button>
      </div>
    </form>`);
  document.getElementById('cancel-btn').onclick = closeModal;

  document.getElementById('dep-form').onsubmit = async (e) => {
    e.preventDefault();
    const cents = parseAmount();
    if (!cents) return toast('Informe um valor válido', 'error');
    try {
      await api('/wallet/deposits', {
        method: 'POST',
        body: {
          method: document.getElementById('dep-method').value,
          amount_cents: cents,
          card_number: document.getElementById('dep-card').value.replace(/\s/g, ''),
          card_cvv: '123',
        },
      });
      closeModal();
      toast('Depósito concluído!', 'success');
      renderView();
    } catch (err) { toast(err.message, 'error'); }
  };
}

function openWithdrawModal() {
  openModal(`
    <h3>Sacar</h3>
    <p class="sub">Transfira seu saldo para uma chave PIX.</p>
    <form id="wd-form">
      <label>Chave PIX de destino</label><input id="wd-key" required placeholder="email, CPF/CNPJ ou aleatória" />
      ${amountInputHtml()}
      <div class="modal-actions">
        <button type="button" class="btn ghost" id="cancel-btn">Cancelar</button>
        <button type="submit" class="btn">Sacar</button>
      </div>
    </form>`);
  document.getElementById('cancel-btn').onclick = closeModal;

  document.getElementById('wd-form').onsubmit = async (e) => {
    e.preventDefault();
    const cents = parseAmount();
    if (!cents) return toast('Informe um valor válido', 'error');
    try {
      await api('/wallet/withdrawals', { method: 'POST', body: { amount_cents: cents, pix_key: document.getElementById('wd-key').value } });
      closeModal();
      toast('Saque solicitado!', 'success');
      renderView();
    } catch (err) { toast(err.message, 'error'); }
  };
}

function openTransferModal() {
  openModal(`
    <h3>Transferir</h3>
    <p class="sub">Envie saldo para outra conta Getra pelo e-mail.</p>
    <form id="tr-form">
      <label>E-mail da conta de destino</label><input id="tr-email" type="email" required placeholder="destino@email.com" />
      ${amountInputHtml()}
      <label>Descrição (opcional)</label><input id="tr-desc" placeholder="Almoço" />
      <div class="modal-actions">
        <button type="button" class="btn ghost" id="cancel-btn">Cancelar</button>
        <button type="submit" class="btn">Transferir</button>
      </div>
    </form>`);
  document.getElementById('cancel-btn').onclick = closeModal;

  document.getElementById('tr-form').onsubmit = async (e) => {
    e.preventDefault();
    const cents = parseAmount();
    if (!cents) return toast('Informe um valor válido', 'error');
    try {
      await api('/wallet/transfers', {
        method: 'POST',
        body: { to_email: document.getElementById('tr-email').value, amount_cents: cents, description: document.getElementById('tr-desc').value },
      });
      closeModal();
      toast('Transferência realizada!', 'success');
      renderView();
    } catch (err) { toast(err.message, 'error'); }
  };
}

async function renderTransactions(view) {
  view.innerHTML = `
    <div class="topbar"><h2>Extrato</h2></div>
    <div class="card"><div class="table-wrap"><div id="tx-list"><p class="muted">Carregando…</p></div></div></div>`;
  const data = await api('/wallet/transactions?per_page=50');
  const list = document.getElementById('tx-list');
  list.innerHTML = data.data.length
    ? txTable(data.data)
    : '<div class="empty">Nenhuma movimentação registrada.</div>';
}

async function boot() {
  try {
    me = await api('/auth/me');
    renderShell();
    await renderView();
  } catch {
    renderAuth();
  }
}

boot();
