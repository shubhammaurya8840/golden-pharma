import './env.js';
import express from 'express';
import { ensureSchema } from './db.js';
import { ensureSeeded } from './seed.js';
import { inventoryRouter } from './routes/inventory.js';
import { erpRouter } from './routes/erp.js';

const app = express();

// Cross-origin support so frontend (Vercel/Netlify) & backend (Render/AWS/Vercel) deploy independently
app.use((req, res, next) => {
  const configured = process.env.CORS_ORIGIN || '*';
  const reqOrigin = req.headers.origin;
  if (configured === '*') {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else {
    const allowed = configured.split(',').map(s => s.trim()).filter(Boolean);
    if (reqOrigin && allowed.includes(reqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
    } else if (allowed[0]) {
      res.setHeader('Access-Control-Allow-Origin', allowed[0]);
    }
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Panel-Scope, X-Shop-Id');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.use(express.json({ limit: '2mb' }));

// Root endpoint for Render / AWS / Load Balancer health checks
app.get('/', (req, res) => {
  res.json({
    ok: true,
    service: 'Golden Pharma Wholesale API',
    database: 'PostgreSQL',
    health: '/api/v1/health'
  });
});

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

// Unified API Error Handler
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) {
    console.error('[API ERROR]', err);
  }
  res.status(status).json({ error: err.message || 'Internal server error.' });
});

export default app;
