/**
 * YouTube integration — official Data API v3 for search/metadata, oEmbed for
 * keyless link resolution. Nothing is downloaded: playback happens in the
 * official IFrame player on the client.
 */
import { YOUTUBE_API_KEY, YOUTUBE_REGION } from './config.js';

const API = 'https://www.googleapis.com/youtube/v3';
const OEMBED = 'https://www.youtube.com/oembed';

const cache = new Map();
const TTL_SEARCH = 5 * 60 * 1000;
const TTL_META = 60 * 60 * 1000;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expires) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value, ttl) {
  if (cache.size > 500) cache.clear();
  cache.set(key, { value, expires: Date.now() + ttl });
}

export const hasApiKey = () => Boolean(YOUTUBE_API_KEY);

/** Accepts a bare 11-char id, youtu.be links, /watch?v=, /shorts/, /embed/, /live/. */
export function parseYouTubeInput(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return { videoId: raw, listId: null };

  const listMatch = raw.match(/[?&]list=([A-Za-z0-9_-]+)/);
  const listId = listMatch ? listMatch[1] : null;

  const patterns = [
    /(?:youtube\.com|youtube-nocookie\.com)\/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]{11})/,
    /(?:youtube\.com|youtube-nocookie\.com)\/embed\/([A-Za-z0-9_-]{11})/,
    /(?:youtube\.com|youtube-nocookie\.com)\/shorts\/([A-Za-z0-9_-]{11})/,
    /(?:youtube\.com|youtube-nocookie\.com)\/live\/([A-Za-z0-9_-]{11})/,
    /youtu\.be\/([A-Za-z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const m = raw.match(re);
    if (m) return { videoId: m[1], listId };
  }

  if (listId && /[?&]list=/.test(raw)) return { videoId: null, listId };
  return null;
}

/** ISO-8601 duration (PT1H2M3S) -> seconds. */
export function parseIsoDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(String(iso || ''));
  if (!m) return 0;
  const [, d, h, min, s] = m;
  return (Number(d) || 0) * 86400 + (Number(h) || 0) * 3600 + (Number(min) || 0) * 60 + Math.round(Number(s) || 0);
}

/** Maps IFrame player error codes to human copy (used by the client and tests). */
export function describePlayerError(code) {
  switch (Number(code)) {
    case 2:
      return 'The video ID looks invalid — check the link and try again.';
    case 5:
      return 'The HTML5 player could not start this video. Try reloading.';
    case 100:
      return 'This video is private or has been removed.';
    case 101:
    case 150:
      return 'The owner does not allow this video to be played outside YouTube.';
    default:
      return 'YouTube could not play this video.';
  }
}

function thumbnailFor(id) {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

function normalizeSnippet(item, details = {}) {
  const id = typeof item.id === 'string' ? item.id : item.id?.videoId || details.id;
  if (!id) return null;
  const snippet = item.snippet || details.snippet || {};
  const stats = details.statistics || {};
  return {
    source: 'youtube',
    videoId: id,
    title: snippet.title || 'Untitled',
    channel: snippet.channelTitle || '',
    channelId: snippet.channelId || null,
    description: snippet.description || '',
    publishedAt: snippet.publishedAt || null,
    thumbnail: snippet.thumbnails?.high?.url || snippet.thumbnails?.medium?.url || thumbnailFor(id),
    duration: details.contentDetails?.duration ? parseIsoDuration(details.contentDetails.duration) : 0,
    views: stats.viewCount ? Number(stats.viewCount) : null,
    embeddable: details.status ? details.status.embeddable !== false : null,
    privacyStatus: details.status?.privacyStatus || null,
    live: snippet.liveBroadcastContent === 'live',
  };
}

class YouTubeError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function dataApi(path, params) {
  const url = new URL(`${API}/${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  url.searchParams.set('key', YOUTUBE_API_KEY);

  const res = await fetch(url, { signal: AbortSignal.timeout(9000) });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* non-JSON error body */ }

  if (!res.ok) {
    const reason = data?.error?.errors?.[0]?.reason;
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
      throw new YouTubeError('YouTube search quota is exhausted for today. Try again later.', 429, 'QUOTA');
    }
    if (res.status === 400 && reason === 'keyInvalid') {
      throw new YouTubeError('The configured YouTube API key is invalid.', 503, 'BAD_KEY');
    }
    throw new YouTubeError(data?.error?.message || `YouTube API returned ${res.status}`, 502, 'UPSTREAM');
  }
  return data;
}

/** Search videos. Requires YOUTUBE_API_KEY. */
export async function searchYouTube(query, { limit = 12, pageToken = '' } = {}) {
  const q = String(query || '').trim();
  if (!q) throw new YouTubeError('A search term is required.', 400, 'BAD_QUERY');
  if (!hasApiKey()) {
    throw new YouTubeError(
      'YouTube search is not configured. Set YOUTUBE_API_KEY on the server, or paste a YouTube link to play it directly.',
      503,
      'NO_API_KEY',
    );
  }

  const key = `s:${YOUTUBE_REGION}:${limit}:${pageToken}:${q.toLowerCase()}`;
  const cached = cacheGet(key);
  if (cached) return { ...cached, cached: true };

  const search = await dataApi('search', {
    part: 'snippet',
    type: 'video',
    maxResults: Math.min(25, Math.max(1, limit)),
    q,
    regionCode: YOUTUBE_REGION,
    safeSearch: 'moderate',
    videoEmbeddable: 'any',
    pageToken,
  });

  const ids = (search.items || []).map((i) => i.id?.videoId).filter(Boolean);
  let details = [];
  if (ids.length) {
    const info = await dataApi('videos', { part: 'snippet,contentDetails,status,statistics', id: ids.join(',') });
    details = info.items || [];
  }
  const byId = new Map(details.map((d) => [d.id, d]));

  const items = (search.items || [])
    .map((item) => normalizeSnippet(item, byId.get(item.id?.videoId) || {}))
    .filter(Boolean);

  const result = { items, nextPageToken: search.nextPageToken || null, configured: true };
  cacheSet(key, result, TTL_SEARCH);
  return result;
}

/** Metadata for one video (used by the watch view). Falls back to oEmbed without a key. */
export async function getVideo(videoId) {
  const id = String(videoId || '').trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw new YouTubeError('That is not a valid YouTube video id.', 400, 'BAD_ID');

  const key = `v:${id}`;
  const cached = cacheGet(key);
  if (cached) return { ...cached, cached: true };

  if (hasApiKey()) {
    const data = await dataApi('videos', { part: 'snippet,contentDetails,status,statistics', id });
    const item = (data.items || [])[0];
    if (!item) throw new YouTubeError('This video is private, removed or region-locked.', 404, 'NOT_FOUND');
    const video = normalizeSnippet(item, item);
    cacheSet(key, video, TTL_META);
    return video;
  }

  // Keyless path: oEmbed still gives title/author/thumbnail for public videos.
  const video = await oEmbed(id);
  cacheSet(key, video, TTL_META);
  return video;
}

async function oEmbed(videoId) {
  const url = `${OEMBED}?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(9000) });
  } catch {
    throw new YouTubeError('Could not reach YouTube to look up that video.', 504, 'UNREACHABLE');
  }
  if (res.status === 401 || res.status === 403) {
    throw new YouTubeError('This video is private or cannot be embedded.', 404, 'NOT_EMBEDDABLE');
  }
  if (!res.ok) throw new YouTubeError('YouTube could not find that video.', 404, 'NOT_FOUND');

  const data = await res.json();
  return {
    source: 'youtube',
    videoId,
    title: data.title || 'YouTube video',
    channel: data.author_name || '',
    channelId: null,
    description: '',
    publishedAt: null,
    thumbnail: data.thumbnail_url || thumbnailFor(videoId),
    duration: 0,
    views: null,
    embeddable: true, // oEmbed only answers for embeddable videos
    privacyStatus: 'public',
    live: false,
  };
}

/** Playlist metadata (optional — the embed works without it). */
export async function getPlaylist(listId) {
  const id = String(listId || '').trim();
  if (!/^[A-Za-z0-9_-]{2,60}$/.test(id)) throw new YouTubeError('That is not a valid playlist id.', 400, 'BAD_LIST');

  const key = `p:${id}`;
  const cached = cacheGet(key);
  if (cached) return { ...cached, cached: true };

  if (!hasApiKey()) {
    return { playlistId: id, title: 'YouTube playlist', channel: '', count: null, configured: false };
  }

  const data = await dataApi('playlists', { part: 'snippet,contentDetails', id });
  const item = (data.items || [])[0];
  if (!item) throw new YouTubeError('That playlist is private or does not exist.', 404, 'NOT_FOUND');

  // The JS player needs a starting video, so resolve the first item when allowed.
  let firstVideoId = null;
  try {
    const first = await dataApi('playlistItems', { part: 'snippet,contentDetails', playlistId: id, maxResults: 1 });
    firstVideoId = first.items?.[0]?.contentDetails?.videoId || null;
  } catch { /* playlist may be private or quota-limited; the embed can still try */ }

  const playlist = {
    playlistId: id,
    title: item.snippet?.title || 'YouTube playlist',
    channel: item.snippet?.channelTitle || '',
    count: item.contentDetails?.itemCount ?? null,
    thumbnail: item.snippet?.thumbnails?.high?.url || null,
    firstVideoId,
    configured: true,
  };
  cacheSet(key, playlist, TTL_META);
  return playlist;
}

export { YouTubeError };
