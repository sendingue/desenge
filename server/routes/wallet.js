import { Router } from 'express';
import db, { recordTransaction, withTransaction } from '../db.js';
import { authMiddleware } from '../auth.js';
import { gateway } from '../gateway.js';
import { settleCharge } from './charges.js';

const router = Router();
router.use(authMiddleware);

router.get('/transactions', (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.per_page, 10) || 30, 1), 100);
  const offset = Math.max((parseInt(req.query.page, 10) || 1) - 1, 0) * limit;
  const rows = db.prepare(`
    SELECT * FROM transactions WHERE account_id = ?
    ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}
  `).all(req.user.account_id);
  const total = db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?').get(req.user.account_id).n;
  res.json({ total, page: Number(req.query.page || 1), per_page: limit, data: rows });
});

router.get('/summary', (req, res) => {
  const aid = req.user.account_id;
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const monthIso = monthStart.toISOString().slice(0, 19).replace('T', 'T');
  const sums = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN direction='credit' THEN amount_cents END), 0) AS credits,
      COALESCE(SUM(CASE WHEN direction='debit'  THEN amount_cents END), 0) AS debits,
      COUNT(*) AS count
    FROM transactions WHERE account_id = ?
  `).get(aid);
  const month = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN direction='credit' THEN amount_cents END), 0) AS credits
    FROM transactions WHERE account_id = ? AND created_at >= ?
  `).get(aid, monthIso);
  const charges = db.prepare(`
    SELECT status, COUNT(*) AS n, COALESCE(SUM(amount_cents),0) AS total
    FROM charges WHERE account_id = ? GROUP BY status
  `).all(aid);
  res.json({
    total_credits_cents: sums.credits,
    total_debits_cents: sums.debits,
    transactions: sums.count,
    month_credits_cents: month.credits,
    charges_by_status: charges,
  });
});

router.post('/transfers', (req, res) => {
  const { to_email, amount_cents, description } = req.body || {};
  const amount = Number(amount_cents);
  if (!Number.isInteger(amount) || amount <= 0) return res.status(400).json({ error: 'valor inválido' });
  const target = db.prepare(`
    SELECT a.id, u.name, u.email FROM users u JOIN accounts a ON a.user_id = u.id
    WHERE u.email = ?
  `).get(String(to_email || '').toLowerCase());
  if (!target) return res.status(404).json({ error: 'conta de destino não encontrada' });
  if (target.id === req.user.account_id) return res.status(400).json({ error: 'não é possível transferir para a própria conta' });

  try {
    withTransaction(() => {
      recordTransaction(db, {
        accountId: req.user.account_id, direction: 'debit', kind: 'transfer_out',
        amountCents: amount, description: description || `Transferência para ${target.email}`, counterparty: target.email,
      });
      recordTransaction(db, {
        accountId: target.id, direction: 'credit', kind: 'transfer_in',
        amountCents: amount, description: description || `Transferência de ${req.user.email}`, counterparty: req.user.email,
      });
    });
  } catch (e) {
    if (e.message === 'saldo insuficiente') return res.status(402).json({ error: 'saldo insuficiente' });
    throw e;
  }
  const account = db.prepare('SELECT balance_cents FROM accounts WHERE id = ?').get(req.user.account_id);
  res.status(201).json({ ok: true, balance_cents: account.balance_cents });
});

router.post('/deposits', async (req, res) => {
  const amount = Number(req.body?.amount_cents);
  const method = ['pix', 'card', 'boleto'].includes(req.body?.method) ? req.body.method : 'pix';
  if (!Number.isInteger(amount) || amount <= 0) return res.status(400).json({ error: 'valor inválido' });

  const reference = 'DEP' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
  const info = db.prepare(`
    INSERT INTO charges (account_id, method, amount_cents, description, payer_name, payer_email, reference)
    VALUES (?, ?, ?, 'Depósito de saldo', ?, ?, ?)
  `).run(req.user.account_id, method, amount, req.user.name, req.user.email, reference);
  const charge = db.prepare('SELECT * FROM charges WHERE id = ?').get(info.lastInsertRowid);

  const result = await gateway.charge(charge, { ...(req.body || {}), method });
  if (!result.approved) {
    db.prepare("UPDATE charges SET status = 'failed', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(charge.id);
    return res.status(402).json({ error: result.reason || 'depósito recusado', provider: result.provider });
  }
  settleCharge(charge);
  const account = db.prepare('SELECT balance_cents FROM accounts WHERE id = ?').get(req.user.account_id);
  res.status(201).json({ ok: true, reference, auth_code: result.auth_code, balance_cents: account.balance_cents });
});

router.post('/withdrawals', (req, res) => {
  const amount = Number(req.body?.amount_cents);
  const pixKey = String(req.body?.pix_key || '').trim();
  if (!Number.isInteger(amount) || amount <= 0) return res.status(400).json({ error: 'valor inválido' });
  if (!pixKey) return res.status(400).json({ error: 'informe a chave pix de destino' });

  try {
    withTransaction(() => {
      recordTransaction(db, {
        accountId: req.user.account_id, direction: 'debit', kind: 'withdrawal',
        amountCents: amount, description: `Saque via PIX para ${pixKey}`, counterparty: pixKey,
      });
    });
  } catch {
    return res.status(402).json({ error: 'saldo insuficiente' });
  }
  const account = db.prepare('SELECT balance_cents FROM accounts WHERE id = ?').get(req.user.account_id);
  res.status(201).json({ ok: true, balance_cents: account.balance_cents });
});

export default router;
