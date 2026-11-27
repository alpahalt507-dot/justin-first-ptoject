import { Router } from 'express';
import { all, get, now, run } from '../db.js';
import { optionalAuthUser, requireAuth } from '../middleware.js';
import { VIDEO_SELECT, serializeChannel, serializeVideo, viewsLabel } from '../format.js';

export const channelsRouter = Router();

channelsRouter.get('/', (_req, res) => {
  const rows = all(
    `SELECT c.*, (SELECT COUNT(*) FROM subscriptions s WHERE s.channel_id = c.id) AS subscribers
       FROM channels c ORDER BY subscribers DESC, c.id ASC`,
  );
  res.json({ channels: rows.map(serializeChannel) });
});

channelsRouter.get('/:id', optionalAuthUser, (req, res) => {
  const id = Number(req.params.id);
  const row = get(
    `SELECT c.*, (SELECT COUNT(*) FROM subscriptions s WHERE s.channel_id = c.id) AS subscribers
       FROM channels c WHERE c.id = ?`, id,
  );
  if (!row) return res.status(404).json({ error: 'Channel not found' });

  const videos = all(`${VIDEO_SELECT} WHERE v.channel_id = ? ORDER BY v.created_at DESC`, id).map(serializeVideo);
  const totalViews = videos.reduce((sum, v) => sum + v.views, 0);
  const subscribed = req.user
    ? !!get('SELECT 1 AS x FROM subscriptions WHERE user_id = ? AND channel_id = ?', req.user.id, id)
    : false;

  res.json({
    channel: serializeChannel(row),
    videos,
    subscribed,
    stats: { videos: videos.length, views: totalViews, viewsLabel: viewsLabel(totalViews) },
  });
});

channelsRouter.post('/:id/subscribe', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!get('SELECT 1 AS x FROM channels WHERE id = ?', id)) return res.status(404).json({ error: 'Channel not found' });

  const exists = get('SELECT 1 AS x FROM subscriptions WHERE user_id = ? AND channel_id = ?', req.user.id, id);
  if (exists) run('DELETE FROM subscriptions WHERE user_id = ? AND channel_id = ?', req.user.id, id);
  else run('INSERT INTO subscriptions (user_id, channel_id, created_at) VALUES (?, ?, ?)', req.user.id, id, now());

  const subscribers = get('SELECT COUNT(*) AS n FROM subscriptions WHERE channel_id = ?', id).n;
  res.json({ subscribed: !exists, subscribers });
});
