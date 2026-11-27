import { Router } from 'express';
import {
  YouTubeError, getPlaylist, getVideo, hasApiKey, parseYouTubeInput, searchYouTube,
} from '../youtube.js';
import { YOUTUBE_REGION } from '../config.js';

export const youtubeRouter = Router();

function fail(res, err) {
  const status = err instanceof YouTubeError ? err.status : 500;
  res.status(status).json({
    error: err.message,
    code: err.code || 'ERROR',
    searchConfigured: hasApiKey(),
  });
}

youtubeRouter.get('/config', (_req, res) => {
  res.json({ searchConfigured: hasApiKey(), region: YOUTUBE_REGION, player: 'iframe-api' });
});

youtubeRouter.get('/search', async (req, res) => {
  try {
    const limit = Math.min(24, Math.max(1, Number.parseInt(req.query.limit, 10) || 12));
    const result = await searchYouTube(req.query.q, { limit, pageToken: req.query.pageToken || '' });
    res.json({ ...result, region: YOUTUBE_REGION });
  } catch (err) {
    fail(res, err);
  }
});

youtubeRouter.get('/video/:id', async (req, res) => {
  try {
    res.json({ video: await getVideo(req.params.id) });
  } catch (err) {
    fail(res, err);
  }
});

youtubeRouter.get('/playlist/:id', async (req, res) => {
  try {
    res.json({ playlist: await getPlaylist(req.params.id) });
  } catch (err) {
    fail(res, err);
  }
});

/** Resolves a pasted link/id: { kind: 'video' | 'playlist', video?, playlist?, listId? } */
youtubeRouter.get('/resolve', async (req, res) => {
  try {
    const parsed = parseYouTubeInput(req.query.input);
    if (!parsed) {
      return res.status(400).json({ error: 'Paste a YouTube link, video id or playlist link.', code: 'BAD_INPUT' });
    }

    if (!parsed.videoId) {
      const playlist = await getPlaylist(parsed.listId);
      return res.json({ kind: 'playlist', playlist });
    }

    let video = null;
    let searchConfigured = hasApiKey();
    try {
      video = await getVideo(parsed.videoId);
    } catch (err) {
      // A playlist-only link still plays even when the seed video is unavailable.
      if (!parsed.listId) throw err;
      video = null;
      searchConfigured = hasApiKey();
    }

    res.json({ kind: 'video', video, listId: parsed.listId || null, searchConfigured });
  } catch (err) {
    fail(res, err);
  }
});
