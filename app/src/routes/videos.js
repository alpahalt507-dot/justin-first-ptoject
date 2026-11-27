import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { all, get, now, run } from '../db.js';
import { optionalAuthUser, requireAuth } from '../middleware.js';
import { MAX_UPLOAD_BYTES, UPLOAD_DIR, CATEGORIES } from '../config.js';
import { VIDEO_SELECT, serializeVideo } from '../format.js';
import { posterSvg } from '../poster.js';
import { rateLimit } from '../ratelimit.js';

export const videosRouter = Router();

/** Container signatures — MIME headers are client-controlled, the bytes are not. */
function sniff(filePath, kind) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const read = fs.readSync(fd, buf, 0, 16, 0);
    const b = buf.subarray(0, read);
    if (kind === 'video') {
      if (b.length >= 12 && b.subarray(4, 8).toString('latin1') === 'ftyp') return true; // mp4/mov
      if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true; // webm/mkv
      return b.subarray(0, 4).toString('latin1') === 'OggS';
    }
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true; // jpeg
    if (b.length >= 8 && b[0] === 0x89 && b.subarray(1, 4).toString('latin1') === 'PNG') return true;
    return b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

function discard(files) {
  for (const list of Object.values(files || {})) {
    for (const f of list) {
      try { fs.unlinkSync(f.path); } catch { /* already gone */ }
    }
  }
}

const uploadLimiter = rateLimit({
  name: 'upload',
  windowMs: 60 * 60_000,
  max: 30,
  key: (req) => (req.user ? `user:${req.user.id}` : `ip:${req.ip}`),
});

const VIDEO_TYPES = new Map([
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
  ['video/quicktime', '.mov'],
  ['video/x-matroska', '.mkv'],
  ['video/ogg', '.ogv'],
]);
const POSTER_TYPES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
]);
const MIME_BY_EXT = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.ogv': 'video/ogg', '.jpg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp',
};

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const types = file.fieldname === 'poster' ? POSTER_TYPES : VIDEO_TYPES;
      const ext = types.get(file.mimetype) || path.extname(file.originalname).toLowerCase() || '.bin';
      cb(null, `${Date.now()}-${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 2 },
  fileFilter: (_req, file, cb) => {
    if (file.fieldname === 'video' && !VIDEO_TYPES.has(file.mimetype)) {
      return cb(new Error('Unsupported video format. Use MP4, WebM, MOV or MKV.'));
    }
    if (file.fieldname === 'poster' && !POSTER_TYPES.has(file.mimetype)) {
      return cb(new Error('Unsupported poster format. Use JPEG, PNG or WebP.'));
    }
    cb(null, true);
  },
});

const clampInt = (value, fallback, min, max) => {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

function likedVideoIds(userId) {
  if (!userId) return new Set();
  return new Set(all('SELECT video_id FROM likes WHERE user_id = ?', userId).map((r) => r.video_id));
}

function subscribedChannelIds(userId) {
  if (!userId) return new Set();
  return new Set(all('SELECT channel_id FROM subscriptions WHERE user_id = ?', userId).map((r) => r.channel_id));
}

/* ---------- list / search ---------- */
videosRouter.get('/', optionalAuthUser, (req, res) => {
  const { q, category, channelId, sort } = req.query;
  const limit = clampInt(req.query.limit, 24, 1, 60);
  const offset = clampInt(req.query.offset, 0, 0, 100000);
  const maxDuration = req.query.maxDuration ? clampInt(req.query.maxDuration, 0, 1, 100000) : null;

  const where = [];
  const params = [];
  if (category && category !== 'All' && CATEGORIES.includes(category)) {
    where.push('v.category = ?');
    params.push(category);
  }
  if (channelId) {
    where.push('v.channel_id = ?');
    params.push(Number(channelId));
  }
  if (maxDuration) {
    where.push('v.duration_sec <= ?');
    params.push(maxDuration);
  }
  if (typeof q === 'string' && q.trim()) {
    const term = `%${q.trim().toLowerCase().replace(/[%_]/g, (m) => `\\${m}`)}%`;
    where.push("(LOWER(v.title) LIKE ? ESCAPE '\\' OR LOWER(v.description) LIKE ? ESCAPE '\\' OR LOWER(c.name) LIKE ? ESCAPE '\\' OR LOWER(v.category) LIKE ? ESCAPE '\\')");
    params.push(term, term, term, term);
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const order = sort === 'views' ? 'v.views DESC, v.created_at DESC' : 'v.created_at DESC, v.id DESC';
  const rows = all(`${VIDEO_SELECT} ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, limit + 1, offset);
  const total = get(`SELECT COUNT(*) AS n FROM videos v JOIN channels c ON c.id = v.channel_id ${clause}`, ...params).n;
  const hasMore = rows.length > limit;

  res.json({ videos: rows.slice(0, limit).map(serializeVideo), total, hasMore, offset, limit });
});

/* ---------- single video ---------- */
videosRouter.get('/:id', optionalAuthUser, (req, res) => {
  const row = get(`${VIDEO_SELECT} WHERE v.id = ?`, Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Video not found' });

  const video = serializeVideo(row);
  const liked = req.user ? !!get('SELECT 1 AS x FROM likes WHERE user_id = ? AND video_id = ?', req.user.id, video.id) : false;
  const subscribed = req.user
    ? !!get('SELECT 1 AS x FROM subscriptions WHERE user_id = ? AND channel_id = ?', req.user.id, video.channel.id)
    : false;

  let related = all(
    `${VIDEO_SELECT} WHERE v.id <> ? AND v.category = ? ORDER BY v.views DESC LIMIT 12`,
    video.id, video.category,
  ).map(serializeVideo);
  if (related.length < 6) {
    const seen = new Set([video.id, ...related.map((v) => v.id)]);
    const fill = all(`${VIDEO_SELECT} ORDER BY v.created_at DESC LIMIT 12`).map(serializeVideo)
      .filter((v) => !seen.has(v.id));
    related = related.concat(fill).slice(0, 12);
  }

  res.json({ video, liked, subscribed, related });
});

/* ---------- upload ---------- */
videosRouter.post('/', requireAuth, uploadLimiter, (req, res, next) => {
  upload.fields([{ name: 'video', maxCount: 1 }, { name: 'poster', maxCount: 1 }])(req, res, (err) => {
    if (err) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ error: err.message || 'Upload failed' });
    }
    try {
      const videoFile = req.files?.video?.[0];
      const posterFile = req.files?.poster?.[0];
      if (!videoFile) return res.status(400).json({ error: 'A video file is required' });

      // Bytes, not headers, decide the container: MIME types are client-controlled.
      if (!sniff(videoFile.path, 'video')) {
        discard(req.files);
        return res.status(415).json({
          error: 'That file is not a valid MP4, WebM, MOV or MKV video.',
          code: 'BAD_MEDIA',
        });
      }
      if (posterFile && !sniff(posterFile.path, 'image')) {
        fs.rmSync(posterFile.path, { force: true });
        req.files.poster = undefined;
      }


      const title = String(req.body?.title || '').trim();
      if (title.length < 3) {
        fs.rmSync(videoFile.path, { force: true });
        if (posterFile) fs.rmSync(posterFile.path, { force: true });
        return res.status(400).json({ error: 'Title must be at least 3 characters' });
      }

      const channel = get('SELECT * FROM channels WHERE owner_id = ?', req.user.id);
      if (!channel) return res.status(400).json({ error: 'No channel for this account' });

      const category = CATEGORIES.includes(req.body?.category) ? req.body.category : 'Trending';
      const duration = Math.max(0, Number(req.body?.duration) || 0);
      const description = String(req.body?.description || '').slice(0, 5000);

      const info = run(
        `INSERT INTO videos (channel_id, title, description, category, file_name, source_url, poster_name, duration_sec, views, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 0, ?)`,
        channel.id, title.slice(0, 200), description, category,
        path.basename(videoFile.path), posterFile ? path.basename(posterFile.path) : null, duration, now(),
      );

      const row = get(`${VIDEO_SELECT} WHERE v.id = ?`, info.lastInsertRowid);
      res.status(201).json({ video: serializeVideo(row) });
    } catch (e) {
      if (req.files?.video?.[0]) fs.rmSync(req.files.video[0].path, { force: true });
      if (req.files?.poster?.[0]) fs.rmSync(req.files.poster[0].path, { force: true });
      next(e);
    }
  });
});

videosRouter.delete('/:id', requireAuth, (req, res) => {
  const row = get(`${VIDEO_SELECT} WHERE v.id = ?`, Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Video not found' });
  if (row.channel_owner_id !== req.user.id) return res.status(403).json({ error: 'You do not own this video' });

  run('DELETE FROM videos WHERE id = ?', row.id);
  for (const name of [row.file_name, row.poster_name]) {
    if (name) fs.rmSync(path.join(UPLOAD_DIR, name), { force: true });
  }
  res.json({ ok: true, deleted: row.id });
});

/* ---------- engagement ---------- */
videosRouter.post('/:id/like', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const video = get('SELECT id FROM videos WHERE id = ?', id);
  if (!video) return res.status(404).json({ error: 'Video not found' });

  const exists = get('SELECT 1 AS x FROM likes WHERE user_id = ? AND video_id = ?', req.user.id, id);
  if (exists) run('DELETE FROM likes WHERE user_id = ? AND video_id = ?', req.user.id, id);
  else run('INSERT INTO likes (user_id, video_id, created_at) VALUES (?, ?, ?)', req.user.id, id, now());

  const likes = get('SELECT COUNT(*) AS n FROM likes WHERE video_id = ?', id).n;
  res.json({ liked: !exists, likes });
});

videosRouter.post('/:id/view', optionalAuthUser, (req, res) => {
  const id = Number(req.params.id);
  const video = get('SELECT id FROM videos WHERE id = ?', id);
  if (!video) return res.status(404).json({ error: 'Video not found' });

  run('UPDATE videos SET views = views + 1 WHERE id = ?', id);
  if (req.user) {
    const position = Math.max(0, Number(req.body?.position) || 0);
    run(
      `INSERT INTO watch_history (user_id, video_id, position_sec, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, video_id) DO UPDATE SET position_sec = excluded.position_sec, updated_at = excluded.updated_at`,
      req.user.id, id, position, now(),
    );
  }
  res.json({ views: get('SELECT views FROM videos WHERE id = ?', id).views });
});

/* ---------- comments ---------- */
videosRouter.get('/:id/comments', (req, res) => {
  const id = Number(req.params.id);
  if (!get('SELECT 1 AS x FROM videos WHERE id = ?', id)) return res.status(404).json({ error: 'Video not found' });
  const rows = all(
    `SELECT cm.id, cm.body, cm.created_at, u.display_name, u.handle, u.avatar_color
       FROM comments cm JOIN users u ON u.id = cm.user_id
      WHERE cm.video_id = ? ORDER BY cm.created_at DESC LIMIT 100`,
    id,
  );
  res.json({
    comments: rows.map((r) => ({
      id: r.id,
      body: r.body,
      createdAt: r.created_at,
      author: {
        name: r.display_name,
        handle: r.handle,
        color: r.avatar_color,
        letter: (r.display_name || r.handle).charAt(0).toUpperCase(),
      },
    })),
  });
});

videosRouter.post('/:id/comments', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!get('SELECT 1 AS x FROM videos WHERE id = ?', id)) return res.status(404).json({ error: 'Video not found' });
  const body = String(req.body?.body || '').trim();
  if (!body) return res.status(400).json({ error: 'Comment cannot be empty' });
  if (body.length > 2000) return res.status(400).json({ error: 'Comment is too long (2000 characters max)' });

  const info = run('INSERT INTO comments (video_id, user_id, body, created_at) VALUES (?, ?, ?, ?)', id, req.user.id, body, now());
  res.status(201).json({
    comment: {
      id: info.lastInsertRowid,
      body,
      createdAt: now(),
      author: {
        name: req.user.displayName,
        handle: req.user.handle,
        color: req.user.avatarColor,
        letter: req.user.letter,
      },
    },
  });
});

/* ---------- media ---------- */
videosRouter.get('/:id/stream', (req, res) => {
  const row = get('SELECT * FROM videos WHERE id = ?', Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Video not found' });
  if (row.source_url) return res.redirect(302, row.source_url);
  if (!row.file_name) return res.status(404).json({ error: 'No media for this video' });

  const file = path.join(UPLOAD_DIR, path.basename(row.file_name));
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Media file is missing' });

  const stat = fs.statSync(file);
  const type = MIME_BY_EXT[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'public, max-age=3600');

  if (!range) {
    res.setHeader('Content-Length', stat.size);
    return fs.createReadStream(file).pipe(res);
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
  if (!match || (match[1] === '' && match[2] === '')) {
    res.setHeader('Content-Range', `bytes */${stat.size}`);
    return res.status(416).end();
  }

  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    start = Math.max(0, stat.size - suffix);
    end = stat.size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? stat.size - 1 : Math.min(Number(match[2]), stat.size - 1);
  }
  if (start >= stat.size || start > end) {
    res.setHeader('Content-Range', `bytes */${stat.size}`);
    return res.status(416).end();
  }

  res.status(206);
  res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
  res.setHeader('Content-Length', end - start + 1);
  fs.createReadStream(file, { start, end }).pipe(res);
});

videosRouter.get('/:id/poster', (req, res) => {
  const row = get(`${VIDEO_SELECT} WHERE v.id = ?`, Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Video not found' });

  res.setHeader('Cache-Control', 'public, max-age=86400');
  if (row.poster_name) {
    const file = path.join(UPLOAD_DIR, path.basename(row.poster_name));
    if (fs.existsSync(file)) {
      res.setHeader('Content-Type', MIME_BY_EXT[path.extname(file).toLowerCase()] || 'image/jpeg');
      return fs.createReadStream(file).pipe(res);
    }
  }
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.send(posterSvg({
    id: row.id,
    title: row.title,
    channel: row.channel_name,
    category: row.category,
    color: row.channel_color,
  }));
});

export { likedVideoIds, subscribedChannelIds };
