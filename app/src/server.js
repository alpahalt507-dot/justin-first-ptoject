import { createApp } from './app.js';
import { PORT, DATA_DIR, DB_FILE } from './config.js';
import { get, purgeExpiredTokens } from './db.js';

purgeExpiredTokens();
setInterval(purgeExpiredTokens, 6 * 60 * 60 * 1000).unref();

const app = createApp();

const server = app.listen(PORT, () => {
  const videos = get('SELECT COUNT(*) AS n FROM videos').n;
  console.log(`\n  JustinTube is running → http://localhost:${PORT}`);
  console.log(`  Data:  ${DATA_DIR}`);
  console.log(`  DB:    ${DB_FILE}`);
  console.log(`  Videos in library: ${videos}${videos ? '' : '  (run `npm run seed` to add demo clips)'}\n`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`\n[${signal}] shutting down`);
    server.close(() => process.exit(0));
  });
}

export { app, server };
