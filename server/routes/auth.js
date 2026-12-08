import { Router } from 'express';
import db, { withTransaction } from '../db.js';
import { hashPassword, verifyPassword, issueToken, authMiddleware } from '../auth.js';

const router = Router();

const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.post('/register', (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || String(name).trim().length < 3) return res.status(400).json({ error: 'nome inválido' });
  if (!emailRe.test(String(email || ''))) return res.status(400).json({ error: 'email inválido' });
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'senha deve ter ao menos 8 caracteres' });

  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(String(email).toLowerCase());
  if (exists) return res.status(409).json({ error: 'email já cadastrado' });

  const userId = withTransaction(() => {
    const u = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)')
      .run(String(name).trim(), String(email).toLowerCase(), hashPassword(String(password)));
    db.prepare('INSERT INTO accounts (user_id) VALUES (?)').run(u.lastInsertRowid);
    return u.lastInsertRowid;
  });
  res.status(201).json({ token: issueToken(userId) });
});

router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(String(email || '').toLowerCase());
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
    return res.status(401).json({ error: 'credenciais inválidas' });
  }
  res.json({ token: issueToken(user.id) });
});

router.get('/me', authMiddleware, (req, res) => {
  const account = db.prepare('SELECT id, balance_cents FROM accounts WHERE user_id = ?').get(req.user.id);
  const totalReceived = db.prepare(`
    SELECT COALESCE(SUM(amount_cents), 0) AS total FROM transactions
    WHERE account_id = ? AND direction = 'credit'
  `).get(account.id).total;
  res.json({
    id: req.user.id,
    name: req.user.name,
    email: req.user.email,
    account_id: account.id,
    balance_cents: account.balance_cents,
    total_received_cents: totalReceived,
  });
});

export function getAccountByUser(userId) {
  return db.prepare('SELECT id, balance_cents FROM accounts WHERE user_id = ?').get(userId);
}

export default router;
