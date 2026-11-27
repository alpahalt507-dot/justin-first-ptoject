const MIN = 60;
const HOUR = 3600;
const DAY = 86400;
const WEEK = 604800;
const MONTH = 2592000;
const YEAR = 31536000;

export function durationLabel(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / HOUR);
  const m = Math.floor((s % HOUR) / MIN);
  const sec = s % MIN;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function viewsLabel(views) {
  const n = Number(views) || 0;
  if (n >= 1e9) return `${trim(n / 1e9)}B`;
  if (n >= 1e6) return `${trim(n / 1e6)}M`;
  if (n >= 1e3) return `${trim(n / 1e3)}K`;
  return String(n);
}

function trim(x) {
  return (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10).toString();
}

export function timeAgo(iso) {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const diff = Math.max(1, Math.floor((Date.now() - then) / 1000));
  const unit = (value, name) => `${value} ${name}${value > 1 ? 's' : ''} ago`;
  if (diff < MIN) return unit(diff, 'second');
  if (diff < HOUR) return unit(Math.floor(diff / MIN), 'minute');
  if (diff < DAY) return unit(Math.floor(diff / HOUR), 'hour');
  if (diff < WEEK) return unit(Math.floor(diff / DAY), 'day');
  if (diff < MONTH) return unit(Math.floor(diff / WEEK), 'week');
  if (diff < YEAR) return unit(Math.floor(diff / MONTH), 'month');
  return unit(Math.floor(diff / YEAR), 'year');
}

export function serializeChannel(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    handle: row.handle,
    color: row.color,
    about: row.about || '',
    letter: (row.name || '?').trim().charAt(0).toUpperCase(),
    ownerId: row.owner_id ?? null,
    subscribers: row.subscribers ?? 0,
  };
}

export function serializeVideo(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    category: row.category,
    duration: Math.round(Number(row.duration_sec) || 0),
    durationLabel: durationLabel(row.duration_sec),
    views: row.views,
    viewsLabel: viewsLabel(row.views),
    likes: row.likes ?? 0,
    comments: row.comments ?? 0,
    createdAt: row.created_at,
    ago: timeAgo(row.created_at),
    poster: `/api/videos/${row.id}/poster`,
    stream: `/api/videos/${row.id}/stream`,
    channel: serializeChannel({
      id: row.channel_id,
      name: row.channel_name,
      handle: row.channel_handle,
      color: row.channel_color,
      about: row.channel_about,
      owner_id: row.channel_owner_id,
      subscribers: row.channel_subscribers,
    }),
  };
}

/** Shared SELECT that decorates a video with its channel and counters. */
export const VIDEO_SELECT = `
  SELECT v.*,
         c.name  AS channel_name,
         c.handle AS channel_handle,
         c.color  AS channel_color,
         c.about  AS channel_about,
         c.owner_id AS channel_owner_id,
         (SELECT COUNT(*) FROM subscriptions s WHERE s.channel_id = v.channel_id) AS channel_subscribers,
         (SELECT COUNT(*) FROM likes l WHERE l.video_id = v.id) AS likes,
         (SELECT COUNT(*) FROM comments cm WHERE cm.video_id = v.id) AS comments
    FROM videos v
    JOIN channels c ON c.id = v.channel_id
`;
