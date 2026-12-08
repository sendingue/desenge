const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.GETRA_CONFIG || {};

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  document.getElementById('app').innerHTML = `
    <div class="auth-wrap"><div class="auth-card">
      <div class="brand"><div class="brand-logo">G</div>Getra</div>
      <h1>Configuração pendente</h1>
      <p class="sub">Este site precisa estar conectado a um projeto Supabase.</p>
      <p class="muted">Edite <code>config.js</code> preenchendo <code>SUPABASE_URL</code> e <code>SUPABASE_ANON_KEY</code> com os dados do projeto (Supabase → Settings → API).</p>
    </div></div>`;
  throw new Error('GETRA: config.js sem SUPABASE_URL/SUPABASE_ANON_KEY');
}

const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $app = document.getElementById('app');
let me = null;
let currentView = 'dashboard';
let newChargeMethod = 'pix';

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

function errorMessage(err) {
  const map = {
    'Invalid login credentials': 'credenciais inválidas',
    'User already registered': 'email já cadastrado',
    'Password should be at least 6 characters': 'senha muito curta',
  };
  return map[err?.message] || err?.message || 'erro inesperado';
}

const STATUS_LABEL = { pending: 'Pendente', paid: 'Paga', failed: 'Recusada', canceled: 'Cancelada', refunded: 'Reembolsada' };
const KIND_LABEL = { deposit: 'Depósito', charge_payment: 'Cobrança recebida', transfer_in: 'Transferência recebida', transfer_out: 'Transferência enviada', withdrawal: 'Saque', refund: 'Reembolso' };
const METHOD_LABEL = { pix: 'PIX', card: 'Cartão', boleto: 'Boleto' };

async function getAccount() {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: account, error } = await supabase
    .from('accounts').select('id, balance_cents, user_id').eq('user_id', user.id).single();
  if (error) throw new Error(errorMessage(error));
  return { user, account };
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

async function renderAuth(mode = 'login') {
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
    const body = Object.fromEntries(new FormData(e.target).entries());
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const { error } = isRegister
        ? await supabase.auth.signUp({ email: body.email, password: body.password, options: { data: { name: body.name } } })
        : await supabase.auth.signInWithPassword({ email: body.email, password: body.password });
      if (error) throw error;
      if (isRegister) {
        toast('Conta criada! Verifique seu e-mail se solicitado.', 'success');
        if (!supabase.auth.getSession()) { renderAuth('login'); return; }
      }
      await boot();
    } catch (err) {
      toast(errorMessage(err), 'error');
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
          <div class="name">${esc(me.user.user_metadata?.name || me.user.email)}</div>
          <div class="email">${esc(me.user.email)}</div>
          <button class="link" id="logout" style="background:none;border:none;padding:8px 0 0;cursor:pointer;font-family:inherit">Sair</button>
        </div>
      </aside>
      <main class="main" id="view"></main>
    </div>`;

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.onclick = () => { currentView = btn.dataset.view; renderView(); };
  });
  document.getElementById('logout').onclick = async () => {
    await supabase.auth.signOut();
    renderAuth();
  };
}

function setActiveNav() {
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === currentView));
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
  const { data: summary, error } = await supabase.rpc('wallet_summary');
  if (error) { view.innerHTML = `<div class="card"><p class="muted">${esc(errorMessage(error))}</p></div>`; return; }

  const pending = (summary.charges_by_status || []).find(s => s.status === 'pending');
  const paid = (summary.charges_by_status || []).find(s => s.status === 'paid');

  view.innerHTML = `
    <div class="topbar">
      <h2>Olá, ${esc((me.user.user_metadata?.name || 'cliente').split(' ')[0])} 👋</h2>
      <button class="btn" id="new-charge">+ Nova cobrança</button>
    </div>
    <div class="balance-card">
      <div class="label">Saldo disponível</div>
      <div class="value">${fmtMoney(summary.balance_cents)}</div>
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

  const { data: recent } = await supabase
    .from('transactions').select('*').eq('account_id', summary.account_id)
    .order('created_at', { ascending: false }).limit(6);
  document.getElementById('recent').innerHTML = recent?.length
    ? txTable(recent)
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

  const { data: charges, error } = await supabase
    .from('charges').select('*').order('created_at', { ascending: false }).limit(50);
  if (error) { document.getElementById('charges-list').innerHTML = `<div class="empty">${esc(errorMessage(error))}</div>`; return; }
  const list = document.getElementById('charges-list');
  if (!charges.length) {
    list.innerHTML = '<div class="empty">Nenhuma cobrança criada ainda.</div>';
    return;
  }
  list.innerHTML = `<table>
    <thead><tr><th>Referência</th><th>Descrição</th><th>Método</th><th>Valor</th><th>Status</th><th>Criada em</th><th></th></tr></thead>
    <tbody>
      ${charges.map(c => `
        <tr>
          <td class="muted" style="font-family:ui-monospace,monospace;font-size:12px">${esc(c.reference)}</td>
          <td>${esc(c.description || '—')}</td>
          <td class="method-tag">${METHOD_LABEL[c.method]}</td>
          <td style="font-weight:600">${fmtMoney(c.amount_cents)}</td>
          <td><span class="badge ${c.status}">${STATUS_LABEL[c.status]}</span></td>
          <td class="muted">${fmtDate(c.created_at)}</td>
          <td>
            ${c.status === 'pending' ? `
              ${c.pix_code || c.boleto_line
                ? `<button class="btn small ghost" data-show="${c.id}">Ver código</button>`
                : ''}
              <button class="btn small danger" data-cancel="${c.id}">Cancelar</button>` : ''}
          </td>
        </tr>`).join('')}
    </tbody>
  </table>`;

  list.querySelectorAll('[data-show]').forEach(b => b.onclick = () => {
    const c = charges.find(x => x.id === b.dataset.show);
    showCodeModal(c);
  });
  list.querySelectorAll('[data-cancel]').forEach(b => b.onclick = async () => {
    if (!confirm('Cancelar esta cobrança?')) return;
    const { error } = await supabase.from('charges')
      .update({ status: 'canceled', updated_at: new Date().toISOString() })
      .eq('id', b.dataset.cancel).eq('status', 'pending');
    if (error) toast(errorMessage(error), 'error');
    else { toast('Cobrança cancelada', 'success'); renderCharges(view); }
  });
}

function parseAmount() {
  const cents = Math.round(parseFloat(document.getElementById('amount').value) * 100);
  return Number.isInteger(cents) && cents > 0 ? cents : null;
}

async function createCharge(body) {
  const res = await fetch(`${window.GETRA_CONFIG.SUPABASE_URL}/functions/v1/create-charge`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${(await supabase.auth.getSession()).data.session.access_token}`,
      apikey: window.GETRA_CONFIG.SUPABASE_ANON_KEY,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'erro ao criar cobrança');
  return data.charge;
}

function openNewChargeModal() {
  openModal(`
    <h3>Nova cobrança</h3>
    <p class="sub">Gere um PIX ou boleto real para o pagador.</p>
    <form id="charge-form">
      <label>Método</label>
      <div class="method-picker">
        ${['pix', 'boleto'].map(m => `
          <button type="button" class="method-opt ${m === newChargeMethod ? 'active' : ''}" data-m="${m}">${METHOD_LABEL[m]}</button>`).join('')}
      </div>
      <label>Valor (R$)</label><input id="amount" type="number" min="0.01" step="0.01" required placeholder="0,00" />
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
      const charge = await createCharge({
        method: newChargeMethod,
        amount_cents: cents,
        description: document.getElementById('desc').value,
        payer_name: document.getElementById('payer-name').value || undefined,
        payer_email: document.getElementById('payer-email').value || undefined,
      });
      closeModal();
      toast('Cobrança criada!', 'success');
      showCodeModal(charge);
      if (currentView === 'charges') renderView();
    } catch (err) { toast(errorMessage(err), 'error'); }
  };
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

async function openDepositModal() {
  openModal(`
    <h3>Depositar</h3>
    <p class="sub">Gera um PIX real para você pagar e creditar sua carteira.</p>
    <form id="dep-form">
      ${'<label>Valor (R$)</label><input id="amount" type="number" min="0.01" step="0.01" required placeholder="0,00" />'}
      <div class="modal-actions">
        <button type="button" class="btn ghost" id="cancel-btn">Cancelar</button>
        <button type="submit" class="btn success">Gerar PIX de depósito</button>
      </div>
    </form>`);
  document.getElementById('cancel-btn').onclick = closeModal;

  document.getElementById('dep-form').onsubmit = async (e) => {
    e.preventDefault();
    const cents = parseAmount();
    if (!cents) return toast('Informe um valor válido', 'error');
    try {
      const charge = await createCharge({ method: 'pix', amount_cents: cents, description: 'Depósito de saldo' });
      closeModal();
      showCodeModal(charge);
      toast('Pague o PIX gerado para creditar o saldo', 'success');
    } catch (err) { toast(errorMessage(err), 'error'); }
  };
}

function openWithdrawModal() {
  openModal(`
    <h3>Sacar</h3>
    <p class="sub">Transfira seu saldo para uma chave PIX.</p>
    <form id="wd-form">
      <label>Chave PIX de destino</label><input id="wd-key" required placeholder="email, CPF/CNPJ ou aleatória" />
      <label>Valor (R$)</label><input id="amount" type="number" min="0.01" step="0.01" required placeholder="0,00" />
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
    const { data, error } = await supabase.rpc('request_withdrawal', {
      p_pix_key: document.getElementById('wd-key').value,
      p_amount_cents: cents,
    });
    if (error) return toast(errorMessage(error), 'error');
    closeModal();
    toast('Saque registrado!', 'success');
    renderView();
  };
}

function openTransferModal() {
  openModal(`
    <h3>Transferir</h3>
    <p class="sub">Envie saldo para outra conta Getra pelo e-mail.</p>
    <form id="tr-form">
      <label>E-mail da conta de destino</label><input id="tr-email" type="email" required placeholder="destino@email.com" />
      <label>Valor (R$)</label><input id="amount" type="number" min="0.01" step="0.01" required placeholder="0,00" />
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
    const { data, error } = await supabase.rpc('transfer_funds', {
      p_to_email: document.getElementById('tr-email').value,
      p_amount_cents: cents,
      p_description: document.getElementById('tr-desc').value || null,
    });
    if (error) return toast(errorMessage(error), 'error');
    closeModal();
    toast('Transferência realizada!', 'success');
    renderView();
  };
}

async function renderTransactions(view) {
  view.innerHTML = `
    <div class="topbar"><h2>Extrato</h2></div>
    <div class="card"><div class="table-wrap"><div id="tx-list"><p class="muted">Carregando…</p></div></div></div>`;
  const { data: account } = await supabase
    .from('accounts').select('id').eq('user_id', me.user.id).single();
  const { data: txs, error } = await supabase
    .from('transactions').select('*').eq('account_id', account.id)
    .order('created_at', { ascending: false }).limit(50);
  const list = document.getElementById('tx-list');
  if (error) { list.innerHTML = `<div class="empty">${esc(errorMessage(error))}</div>`; return; }
  list.innerHTML = txs?.length ? txTable(txs) : '<div class="empty">Nenhuma movimentação registrada.</div>';
}

async function boot() {
  const session = await getAccount();
  if (!session) { renderAuth(); return; }
  me = session;
  renderShell();
  await renderView();
}

supabase.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') { renderAuth(); }
});

boot();
