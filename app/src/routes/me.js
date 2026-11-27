import { Router } from 'express';
import { all, get, now, run } from '../db.js';
import { optionalAuthUser, requireAuth } from '../middleware.js';
import { CATEGORIES } from '../config.js';
import { VIDEO_SELECT, serializeChannel, serializeVideo, viewsLabel } from '../format.js';

export const meRouter = Router();

/** Top category for a user, derived from watch history and likes. */
function topCategory(userId) {
  const row = get(
    `SELECT v.category AS category, COUNT(*) AS n FROM (
        SELECT video_id FROM watch_history WHERE user_id = ?
        UNION ALL
        SELECT video_id FROM likes WHERE user_id = ?
     ) AS src
     JOIN videos v ON v.id = src.video_id
     GROUP BY v.category ORDER BY n DESC LIMIT 1`,
    userId, userId,
  );
  return row?.category || null;
}

/** Mounted at /api/home */
export const homeRouter = Router();

homeRouter.get('/', optionalAuthUser, (req, res) => {
  const rows = [];
  let top = null;

  if (req.user) {
    const subVideos = all(
      `${VIDEO_SELECT} WHERE v.channel_id IN (SELECT channel_id FROM subscriptions WHERE user_id = ?)
       ORDER BY v.created_at DESC LIMIT 12`, req.user.id,
    ).map(serializeVideo);
    if (subVideos.length) {
      rows.push({ id: 'new', title: 'New for you', subtitle: 'From channels you subscribe to', videos: subVideos });
    }

    const history = all(
      `${VIDEO_SELECT} JOIN watch_history h ON h.video_id = v.id
        WHERE h.user_id = ? ORDER BY h.updated_at DESC LIMIT 10`, req.user.id,
    ).map(serializeVideo);
    if (history.length) {
      rows.push({ id: 'recent', title: 'Recently watched', subtitle: '', videos: history });
    }

    top = topCategory(req.user.id);
    if (top) {
      const watchedIds = new Set(history.map((v) => v.id));
      const rec = all(`${VIDEO_SELECT} WHERE v.category = ? ORDER BY v.views DESC LIMIT 16`, top)
        .map(serializeVideo)
        .filter((v) => !watchedIds.has(v.id))
        .slice(0, 12);
      if (rec.length) {
        rows.push({ id: 'recommended', title: 'Recommended for you', subtitle: `Because you like ${top}`, videos: rec });
      }
    }
  }

  if (!rows.length) {
    const trending = all(`${VIDEO_SELECT} ORDER BY v.views DESC LIMIT 12`).map(serializeVideo);
    if (trending.length) {
      rows.push({ id: 'trending', title: 'Trending now', subtitle: 'Most watched on JustinTube', videos: trending });
    }
  }

  const grid = all(`${VIDEO_SELECT} ORDER BY v.created_at DESC LIMIT 24`).map(serializeVideo);
  const searches = req.user
    ? all('SELECT term FROM searches WHERE user_id = ? ORDER BY created_at DESC LIMIT 8', req.user.id).map((r) => r.term)
    : [];

  res.json({
    categories: CATEGORIES,
    rows,
    grid,
    searches,
    interest: top,
    channelCount: get('SELECT COUNT(*) AS n FROM channels').n,
    videoCount: get('SELECT COUNT(*) AS n FROM videos').n,
  });
});

meRouter.get('/history', requireAuth, (req, res) => {
  const rows = all(
    `${VIDEO_SELECT} JOIN watch_history h ON h.video_id = v.id
      WHERE h.user_id = ? ORDER BY h.updated_at DESC LIMIT 60`, req.user.id,
  );
  const positions = new Map(
    all('SELECT video_id, position_sec FROM watch_history WHERE user_id = ?', req.user.id)
      .map((r) => [r.video_id, r.position_sec]),
  );
  res.json({
    videos: rows.map((r) => ({ ...serializeVideo(r), position: Math.round(positions.get(r.id) || 0) })),
  });
});

meRouter.get('/liked', requireAuth, (req, res) => {
  const rows = all(
    `${VIDEO_SELECT} JOIN likes l ON l.video_id = v.id
      WHERE l.user_id = ? ORDER BY l.created_at DESC LIMIT 60`, req.user.id,
  );
  res.json({ videos: rows.map(serializeVideo) });
});

meRouter.get('/subscriptions', requireAuth, (req, res) => {
  const channels = all(
    `SELECT c.*,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.channel_id = c.id) AS subscribers,
            (SELECT COUNT(*) FROM videos v WHERE v.channel_id = c.id) AS video_count
       FROM channels c
       JOIN subscriptions s ON s.channel_id = c.id AND s.user_id = ?
      ORDER BY s.created_at DESC`, req.user.id,
  ).map((c) => ({ ...serializeChannel(c), videoCount: c.video_count }));

  const feed = all(
    `${VIDEO_SELECT} WHERE v.channel_id IN (SELECT channel_id FROM subscriptions WHERE user_id = ?)
      ORDER BY v.created_at DESC LIMIT 24`, req.user.id,
  ).map(serializeVideo);

  res.json({ channels, videos: feed });
});

meRouter.get('/searches', requireAuth, (req, res) => {
  res.json({ searches: all('SELECT term FROM searches WHERE user_id = ? ORDER BY created_at DESC LIMIT 8', req.user.id).map((r) => r.term) });
});

meRouter.post('/searches', requireAuth, (req, res) => {
  const term = String(req.body?.term || '').trim().slice(0, 120);
  if (!term) return res.json({ ok: true, searches: [] });
  run('DELETE FROM searches WHERE user_id = ? AND LOWER(term) = LOWER(?)', req.user.id, term);
  run('INSERT INTO searches (user_id, term, created_at) VALUES (?, ?, ?)', req.user.id, term, now());
  res.json({ searches: all('SELECT term FROM searches WHERE user_id = ? ORDER BY created_at DESC LIMIT 8', req.user.id).map((r) => r.term) });
});

meRouter.delete('/searches', requireAuth, (req, res) => {
  run('DELETE FROM searches WHERE user_id = ?', req.user.id);
  res.json({ searches: [] });
});

meRouter.get('/stats', requireAuth, (req, res) => {
  const views = get('SELECT COUNT(*) AS n FROM watch_history WHERE user_id = ?', req.user.id).n;
  const likes = get('SELECT COUNT(*) AS n FROM likes WHERE user_id = ?', req.user.id).n;
  const subs = get('SELECT COUNT(*) AS n FROM subscriptions WHERE user_id = ?', req.user.id).n;
  const comments = get('SELECT COUNT(*) AS n FROM comments WHERE user_id = ?', req.user.id).n;
  res.json({ watched: views, liked: likes, subscribed: subs, comments, viewsLabel: viewsLabel(views) });
});
