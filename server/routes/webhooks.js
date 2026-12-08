import { Router } from 'express';
import crypto from 'node:crypto';
import db from '../db.js';
import { settleCharge } from './charges.js';

const router = Router();

router.post('/gateway', (req, res) => {
  const secret = process.env.GATEWAY_WEBHOOK_SECRET || '';
  const signature = req.headers['x-getra-signature'] || '';
  const raw = JSON.stringify(req.body);
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(String(signature));
  const b = Buffer.from(expected);
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!valid) return res.status(401).json({ error: 'assinatura inválida' });

  const { event, reference } = req.body || {};
  db.prepare('INSERT INTO webhook_events (event, payload) VALUES (?, ?)').run(String(event || 'unknown'), raw);

  if (event === 'payment.succeeded' && reference) {
    const charge = db.prepare('SELECT * FROM charges WHERE reference = ?').get(String(reference));
    if (charge && charge.status === 'pending') {
      try { settleCharge(charge); } catch { /* already settled */ }
    }
  }
  if (event === 'payment.refunded' && reference) {
    const charge = db.prepare('SELECT * FROM charges WHERE reference = ?').get(String(reference));
    if (charge && charge.status === 'paid') {
      db.prepare("UPDATE charges SET status = 'refunded', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(charge.id);
    }
  }
  res.json({ received: true });
});

router.get('/events', (_req, res) => {
  const rows = db.prepare('SELECT * FROM webhook_events ORDER BY id DESC LIMIT 50').all();
  res.json({ data: rows });
});

export default router;
