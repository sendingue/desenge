import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, 'getra.sqlite'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
  balance_cents INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS charges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  method TEXT NOT NULL CHECK (method IN ('pix','card','boleto')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  description TEXT NOT NULL DEFAULT '',
  payer_name TEXT,
  payer_email TEXT,
  reference TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','canceled','refunded')),
  pix_code TEXT,
  boleto_line TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  paid_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  direction TEXT NOT NULL CHECK (direction IN ('credit','debit')),
  kind TEXT NOT NULL CHECK (kind IN ('deposit','charge_payment','transfer_in','transfer_out','withdrawal','refund')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  balance_after_cents INTEGER NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  charge_id INTEGER REFERENCES charges(id),
  counterparty TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_charges_account ON charges(account_id, status);
CREATE INDEX IF NOT EXISTS idx_tx_account ON transactions(account_id, id DESC);
`);

export function withTransaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function recordTransaction(client, { accountId, direction, kind, amountCents, description, chargeId = null, counterparty = null, applyBalance = true }) {
  let balanceAfter;
  if (applyBalance) {
    const row = client.prepare('SELECT balance_cents FROM accounts WHERE id = ?').get(accountId);
    if (!row) throw new Error('conta não encontrada');
    const delta = direction === 'credit' ? amountCents : -amountCents;
    const next = row.balance_cents + delta;
    if (next < 0) throw new Error('saldo insuficiente');
    client.prepare('UPDATE accounts SET balance_cents = balance_cents + ? WHERE id = ?').run(delta, accountId);
    balanceAfter = next;
  } else {
    const row = client.prepare('SELECT balance_cents FROM accounts WHERE id = ?').get(accountId);
    balanceAfter = row.balance_cents;
  }
  const info = client.prepare(`
    INSERT INTO transactions (account_id, direction, kind, amount_cents, balance_after_cents, description, charge_id, counterparty)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(accountId, direction, kind, amountCents, balanceAfter, description, chargeId, counterparty);
  return info.lastInsertRowid;
}

export default db;
