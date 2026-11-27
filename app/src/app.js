import express from 'express';
import compression from 'compression';
import path from 'node:path';
import { IS_PROD, PUBLIC_DIR } from './config.js';
import { attachUser } from './auth.js';
import { authRouter } from './routes/auth.js';
import { videosRouter } from './routes/videos.js';
import { channelsRouter } from './routes/channels.js';
import { meRouter, homeRouter } from './routes/me.js';
import { youtubeRouter } from './routes/youtube.js';
import { get } from './db.js';
import { csrfGuard, securityHeaders } from './security.js';
import { rateLimit } from './ratelimit.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(securityHeaders);
  app.use(compression());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(attachUser);
  app.use(csrfGuard);

  // Broad abuse ceiling; per-route limits tighten the sensitive endpoints.
  app.use('/api', rateLimit({ name: 'api', windowMs: 60_000, max: 600 }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      videos: get('SELECT COUNT(*) AS n FROM videos').n,
      users: get('SELECT COUNT(*) AS n FROM users').n,
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/videos', videosRouter);
  app.use('/api/channels', channelsRouter);
  app.use('/api/me', meRouter);
  app.use('/api/home', homeRouter);
  app.use('/api/youtube', youtubeRouter);

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Unknown API endpoint' }));

  app.use(express.static(PUBLIC_DIR, {
    index: false,
    etag: true,
    lastModified: true,
    maxAge: '1h',
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      else res.setHeader('Cache-Control', 'public, max-age=3600');
    },
  }));

  // Single-page app: every non-API path renders the shell, the client router takes over.
  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  app.use((err, _req, res, _next) => {
    // Multer surfaces upload problems as plain errors with a code.
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'That file is too large for this server', code: 'FILE_TOO_LARGE' });
    }
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error('[error]', err);
    const message = status >= 500
      ? (IS_PROD ? 'Internal server error' : err.message)
      : err.message;
    return res.status(status).json({ error: message });
  });

  return app;
}

export { attachUser };
