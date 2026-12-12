import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { ensureSchema } from './db.js';
import { ensureSeeded } from './seed.js';
import { inventoryRouter } from './routes/inventory.js';
import { erpRouter } from './routes/erp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(express.json({ limit: '2mb' }));

// Ensure PostgreSQL schema & initial seed once per cold start
app.use('/api', async (req, res, next) => {
  try {
    await ensureSchema();
    await ensureSeeded();
    next();
  } catch (err) {
    next(err);
  }
});

app.get('/api/v1/health', (req, res) => {
  res.json({ ok: true, service: 'Golden Pharma Wholesale API', database: 'PostgreSQL' });
});

// Centralized Inventory & Catalog Service (shared across Wholesale & Retail panels)
app.use('/api/v1/inventory', inventoryRouter);

// Core Wholesale / Admin / SuperAdmin Endpoints
app.use('/api/v1', erpRouter);

// Serve built React frontend in standalone Node production mode
const distDir = path.resolve(__dirname, '../dist');
if (fs.existsSync(distDir) && !process.env.VERCEL) {
  app.use(express.static(distDir));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Unified API Error Handler
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) {
    console.error('[API ERROR]', err);
  }
  res.status(status).json({ error: err.message || 'Internal server error.' });
});

export default app;
