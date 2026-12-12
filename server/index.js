import 'dotenv/config';
import app from './app.js';
import { ensureSchema } from './db.js';
import { ensureSeeded } from './seed.js';

const PORT = Number(process.env.PORT || 3001);

async function start() {
  await ensureSchema();
  await ensureSeeded();
  app.listen(PORT, () => {
    console.log(`Golden Pharma PostgreSQL API running on http://localhost:${PORT}`);
  });
}

start().catch(err => {
  console.error('Failed to start Golden Pharma server:', err);
  process.exit(1);
});
