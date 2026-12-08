import { Router } from 'express';
import db, { recordTransaction, withTransaction } from '../db.js';
import { authMiddleware } from '../auth.js';
import { buildPixCode, buildBoletoLine, newReference } from '../pix.js';
import { gateway, detectBrand } from '../gateway.js';

const router = Router();
router.use(authMiddleware);

function serializeCharge(c) {
  return {
    id: c.id,
    reference: c.reference,
    method: c.method,
    amount_cents: c.amount_cents,
    description: c.description,
    payer_name: c.payer_name,
    payer_email: c.payer_email,
    status: c.status,
    pix_code: c.pix_code,
    boleto_line: c.boleto_line,
    created_at: c.created_at,
    paid_at: c.paid_at,
  };
}

router.get('/', (req, res) => {
  const { status, method, page = 1, per_page = 20 } = req.query;
  const limit = Math.min(Math.max(parseInt(per_page, 10) || 20, 1), 100);
  const offset = Math.max(parseInt(page, 10) - 1, 0) * limit;
  const where = ['account_id = @accountId'];
  const params = { accountId: req.user.account_id };
  if (status && ['pending', 'paid', 'failed', 'canceled', 'refunded'].includes(status)) {
    where.push('status = @status');
    params.status = status;
  }
  if (method && ['pix', 'card', 'boleto'].includes(method)) {
    where.push('method = @method');
    params.method = method;
  }
  const rows = db.prepare(`
    SELECT * FROM charges WHERE ${where.join(' AND ')}
    ORDER BY id DESC LIMIT ${limit} OFFSET ${offset}
  `).all(params);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM charges WHERE ${where.join(' AND ')}`).get(params).n;
  res.json({ total, page: Number(page), per_page: limit, data: rows.map(serializeCharge) });
});

router.get('/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM charges WHERE id = ? AND account_id = ?').get(req.params.id, req.user.account_id);
  if (!c) return res.status(404).json({ error: 'cobrança não encontrada' });
  res.json(serializeCharge(c));
});

router.post('/', (req, res) => {
  const { method, amount_cents, description, payer_name, payer_email } = req.body || {};
  if (!['pix', 'card', 'boleto'].includes(method)) return res.status(400).json({ error: 'método inválido' });
  const amount = Number(amount_cents);
  if (!Number.isInteger(amount) || amount <= 0) return res.status(400).json({ error: 'valor inválido' });

  const reference = newReference();
  const pixCode = method === 'pix'
    ? buildPixCode({
        key: process.env.PIX_KEY || 'getra@sandbox.com.br',
        merchantName: process.env.PIX_MERCHANT_NAME || 'GETRA PAGAMENTOS',
        merchantCity: process.env.PIX_MERCHANT_CITY || 'SAO PAULO',
        amountCents: amount,
        txid: reference,
      })
    : null;
  const boletoLine = method === 'boleto' ? buildBoletoLine({ amountCents: amount, reference }) : null;

  const info = db.prepare(`
    INSERT INTO charges (account_id, method, amount_cents, description, payer_name, payer_email, reference, pix_code, boleto_line)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(req.user.account_id, method, amount, String(description || '').slice(0, 200), payer_name || null, payer_email || null, reference, pixCode, boletoLine);
  const c = db.prepare('SELECT * FROM charges WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(serializeCharge(c));
});

function settleCharge(charge) {
  withTransaction(() => {
    const current = db.prepare('SELECT status FROM charges WHERE id = ?').get(charge.id);
    if (!current || current.status !== 'pending') throw new Error('cobrança não está pendente');
    db.prepare("UPDATE charges SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(charge.id);
    recordTransaction(db, {
      accountId: charge.account_id,
      direction: 'credit',
      kind: 'charge_payment',
      amountCents: charge.amount_cents,
      description: `Cobrança ${charge.reference} (${charge.method}) paga por ${charge.payer_name || charge.payer_email || 'pagador'}`,
      chargeId: charge.id,
    });
  });
}

router.post('/:id/pay', async (req, res) => {
  const c = db.prepare('SELECT * FROM charges WHERE id = ? AND account_id = ?').get(req.params.id, req.user.account_id);
  if (!c) return res.status(404).json({ error: 'cobrança não encontrada' });
  if (c.status !== 'pending') return res.status(409).json({ error: `cobrança já está ${c.status}` });

  const payment = req.body || {};
  const result = await gateway.charge(c, { ...payment, method: c.method });
  if (!result.approved) {
    db.prepare("UPDATE charges SET status = 'failed', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(c.id);
    return res.status(402).json({ error: result.reason || 'pagamento recusado', provider: result.provider });
  }
  settleCharge(c);
  const updated = db.prepare('SELECT * FROM charges WHERE id = ?').get(c.id);
  res.json({ ...serializeCharge(updated), auth_code: result.auth_code, brand: result.brand });
});

router.post('/:id/cancel', (req, res) => {
  const c = db.prepare('SELECT * FROM charges WHERE id = ? AND account_id = ?').get(req.params.id, req.user.account_id);
  if (!c) return res.status(404).json({ error: 'cobrança não encontrada' });
  if (c.status !== 'pending') return res.status(409).json({ error: `cobrança já está ${c.status}` });
  db.prepare("UPDATE charges SET status = 'canceled', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(c.id);
  res.json(serializeCharge(db.prepare('SELECT * FROM charges WHERE id = ?').get(c.id)));
});

export { settleCharge };
export default router;
