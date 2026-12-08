import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import authRoutes from './routes/auth.js';
import chargesRoutes from './routes/charges.js';
import walletRoutes from './routes/wallet.js';
import webhooksRoutes from './routes/webhooks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.json({ limit: '1mb' }));
app.use((err, _req, res, next) => {
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'json inválido' });
  next(err);
});

app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'getra', time: new Date().toISOString() }));
app.use('/api/auth', authRoutes);
app.use('/api/charges', chargesRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/webhooks', webhooksRoutes);

const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(publicDir, 'index.html'));
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'erro interno' });
});

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  console.log(`Getra rodando em http://localhost:${PORT}`);
});
