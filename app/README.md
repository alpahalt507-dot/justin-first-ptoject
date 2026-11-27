# JustinTube

A YouTube-style video app with a **real backend**: Express API, SQLite persistence, JWT accounts, real file uploads streamed over HTTP range requests, and a vanilla-JS single-page frontend.

The original `JustinTube.html` was one self-contained file with hardcoded videos drawn on a canvas and all state in `localStorage`. This build replaces every one of those shortcuts with a server.

## Quick start

```bash
npm install
npm run seed     # creates demo accounts/channels + downloads 6 real CC0/CC-BY clips (~9 MB)
npm start        # http://localhost:4000
```

Sign in with **demo@justintube.dev / demo1234**, or register a new account (every account gets its own channel).

`npm run dev` starts the same server with `--watch`.

## What is real now

| Concern | Before | Now |
|---|---|---|
| Video content | Procedurally animated canvas, no files | Real MP4/WebM files on disk, streamed with `206 Partial Content` and `Accept-Ranges` |
| Video metadata | Hardcoded array in the HTML | `videos` table in SQLite |
| Accounts | None (`localStorage` profile) | `users` table, bcrypt hashes, 7-day JWT |
| Likes / subscriptions / history | In-memory objects | Tables, per user, survive restarts |
| Comments | Hardcoded array | `comments` table, posted to the API |
| Search | Client-side filter | SQL `LIKE` query + persisted recent searches per user |
| Personalisation | Weighted counter in `localStorage` | Server-side rows: subscriptions feed, recently watched, top-category recommendations |
| Upload | `URL.createObjectURL` (only visible to you) | Multipart upload (512 MB cap), thumbnail captured client-side, playable by everyone |
| Thumbnails | Canvas drawn per card | Poster images from uploads, or deterministic generated SVG when absent |

## Project layout

```
src/
  server.js        entrypoint (listen + graceful shutdown)
  app.js           express wiring, security headers, SPA fallback, error handler
  config.js        env, paths, limits, categories
  db.js            node:sqlite schema + query helpers
  auth.js          bcrypt, JWT, req.user middleware
  middleware.js    optionalAuthUser / requireAuth exports
  format.js        serialisers: duration, compact views, "3 days ago"
  poster.js        generated SVG thumbnails
  youtube.js       Data API search, oEmbed resolve, duration/error helpers
  routes/
    auth.js        register / login / me
    videos.js      list, search, detail, upload, delete, like, view, comments, stream, poster
    channels.js    channel page, subscribe toggle
    me.js          home feed, history, liked, subscriptions, searches, stats
    youtube.js     /api/youtube/* (config, search, video, playlist, resolve)
  seed.js          demo data + clip downloads
public/
  index.html       app shell
  css/style.css    dark YouTube-ish theme (carried over from the original file)
  js/api.js        fetch wrapper with token handling
  js/app.js        router, views, player, upload, auth UI
test/api.test.js   16 end-to-end API tests (node:test, no extra deps)
```

## YouTube integration

YouTube videos play through the **official IFrame Player API** — nothing is downloaded, proxied or re-hosted, and no audio is extracted. Our uploaded videos keep using the native `<video>` element with our own controls; YouTube playback swaps in YouTube's player so quality menus, captions, chapters, playlist UI and fullscreen stay exactly as YouTube ships them.

Two independent pieces:

| Piece | Where | Key needed |
|---|---|---|
| Playback (`https://www.youtube.com/iframe_api`, `/embed/...`) | Browser | No |
| Search + metadata (`youtube/v3/search`, `videos.list`) | Server | **Yes** — `YOUTUBE_API_KEY` |
| Link resolution (`oembed`) | Server | No |

```bash
# enable in-app YouTube search
export YOUTUBE_API_KEY="AIza…"     # Data API v3 key, server-side only
npm start
```

Without a key the app still works: **paste any YouTube link or 11-character id** into the search box and it opens in the player, with title/channel/thumbnail resolved via oEmbed. The search page explains the missing key instead of silently returning nothing, and a quota error is surfaced as "quota reached" rather than an empty list.

Routes:

| URL | Behaviour |
|---|---|
| `/yt/<videoId>` | Single video embed |
| `/yt/<videoId>?list=<playlistId>` | Starts inside a playlist |
| `/yt/playlist/<playlistId>` | Playlist-only embed (`/embed/videoseries?list=…`) |

### Playlists

Playlist playback uses YouTube's documented embed URLs (`/embed/<video>?list=…` and `/embed/videoseries?list=…`). The IFrame **JS API** path (`listType`/`list`) was tested and rejects playlist mounts with player error `150`, while the plain embed URL plays, so playlists deliberately skip the JS wrapper and keep the raw iframe.

### When a video can't be embedded

| Signal | What the user sees |
|---|---|
| `onError` 101 / 150 | "The owner does not allow this video to be played outside YouTube" + **Watch on YouTube** |
| `onError` 100 | "This video is private or has been removed" |
| `onError` 2 / 5 | Invalid id / HTML5 player failure, with a retry hint |
| API 404 / not found | "Video unavailable" card with a direct link |
| Playlist refused | Inline hint under the title + **Open on YouTube** button |
| Meta API returns `embeddable: false` | Player is never mounted; fallback card is shown immediately |

The iframe player script failing to load (offline, blocker) is also caught and replaced with the same fallback card, so the watch page never goes blank.

## API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | – | liveness + counters |
| POST | `/api/auth/register` | – | `{email, handle, password, displayName}` → token |
| POST | `/api/auth/login` | – | `{identifier, password}` → token |
| GET | `/api/auth/me` | ✔ | current user + channel |
| GET | `/api/home` | optional | personalised rows, grid, categories, recent searches |
| GET | `/api/videos?q=&category=&channelId=&maxDuration=&sort=&limit=&offset=` | optional | list/search with pagination |
| GET | `/api/videos/:id` | optional | detail + `liked` / `subscribed` + related |
| POST | `/api/videos` | ✔ | multipart upload: `video`, optional `poster`, `title`, `description`, `category`, `duration` |
| DELETE | `/api/videos/:id` | ✔ owner | delete video + files |
| POST | `/api/videos/:id/like` | ✔ | toggle like |
| POST | `/api/videos/:id/view` | optional | increment views, upsert watch position |
| GET/POST | `/api/videos/:id/comments` | post ✔ | list / create comments |
| GET | `/api/videos/:id/stream` | – | byte-range streaming (`302` for external URLs) |
| GET | `/api/videos/:id/poster` | – | uploaded thumbnail or generated SVG |
| GET | `/api/channels/:id` | optional | channel + videos + stats |
| POST | `/api/channels/:id/subscribe` | ✔ | toggle subscription |
| GET | `/api/me/history` `/liked` `/subscriptions` `/searches` `/stats` | ✔ | user data |
| GET | `/api/youtube/config` | – | whether search is configured + region |
| GET | `/api/youtube/search?q=&limit=&pageToken=` | – | Data API search (503 `NO_API_KEY` without a key) |
| GET | `/api/youtube/video/:id` | – | metadata (Data API, else oEmbed) |
| GET | `/api/youtube/playlist/:id` | – | playlist metadata + first video when a key exists |
| GET | `/api/youtube/resolve?input=` | – | parses a pasted link/id → video or playlist |
| POST/DELETE | `/api/me/searches` | ✔ | save / clear a search term |

Send the token as `Authorization: Bearer <jwt>`.

## Tests

```bash
npm test
```

Boots the app against a throwaway SQLite file and exercises registration, login, upload validation, listing, search, range streaming (including `416`), poster fallback, likes, comments, subscriptions, watch history, home personalisation, and owner-only deletion.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4000` | HTTP port |
| `DATA_DIR` | `./data` | database, uploads, generated JWT secret |
| `DB_FILE` | `$DATA_DIR/justintube.db` | SQLite file |
| `JWT_SECRET` | generated + persisted | signing key |
| `MAX_UPLOAD_BYTES` | `536870912` | upload size cap |
| `YOUTUBE_API_KEY` | – | enables YouTube search/metadata; server-side only |
| `YOUTUBE_REGION` | `US` | region hint for YouTube search results |

Copy `.env.example` if you prefer a file; the app reads plain environment variables (no dotenv dependency).

## Docker

```bash
docker build -t justintube .
docker run -p 4000:4000 -v justintube-data:/app/data justintube
```

## Notes and limits

- `node:sqlite` is used instead of `better-sqlite3`, so there is **no native build step**; it needs Node **22.13+** (developed on 22.23).
- Seed clips are CC0 (MDN shared assets) / CC-BY 3.0 (Blender open movies via test-videos.co.uk); each description credits the source. Swap them for your own content any time.
- The seed library deliberately mixes one **WebM (VP8)** clip with **MP4 (H.264)** clips so both containers are exercised; Chromium builds without proprietary codecs can still play the WebM one.
- Video transcoding is not implemented: uploads are served as-is, so MP4/H.264 is the safest format for browser playback.
- Tokens are stored in `localStorage` for simplicity. For a multi-tenant deployment, move them to httpOnly cookies and add CSRF protection.

## Security model

| Area | Implementation |
|---|---|
| Sessions | JWT in an **httpOnly, SameSite=Lax, Secure-in-production** cookie; nothing sensitive in `localStorage` |
| CSRF | Cookie-authenticated writes must carry a same-origin `Origin`/`Referer`; bearer-token clients are unaffected |
| Passwords | bcrypt, cost 10, min 8 chars, generic "wrong credentials" error |
| Brute force | 20 logins / IP / 15 min, 10 registrations / IP / hour, 30 uploads / user / hour, 600 API calls / min |
| Uploads | MIME allow-list **plus byte-signature sniffing** (ftyp / EBML / OggS, JPEG / PNG / WebP); random filenames; size cap |
| Headers | CSP scoped to self + YouTube, `nosniff`, `SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, HSTS in production |
| SQL | Every query is parameterised; no string-built SQL |
| Output | All render paths escape with `esc()`; JSON only |

Generate a production secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## Deployment

### Docker (recommended)

```bash
cp .env.example .env        # set JWT_SECRET, optionally YOUTUBE_API_KEY
docker compose up --build -d
docker compose exec app node src/seed.js   # optional demo library
```

`data/` is a named volume (`justintube-data`) so uploads and the SQLite file survive restarts.
The container runs as `node` (non-root) with a healthcheck on `/api/health`.

### Any Node host (Render, Railway, Fly, VPS)

```bash
npm ci --omit=dev
NODE_ENV=production JWT_SECRET=... npm start
```

Checklist:

1. `JWT_SECRET` set (otherwise sessions reset on every restart).
2. `DATA_DIR` on a persistent disk; back it up — it holds the database and every uploaded file.
3. Terminate TLS at the proxy and keep `app.set('trust proxy', 1)` (already set) so cookies are marked `Secure`.
4. Point the healthcheck at `/api/health`.
5. Single instance only: rate limiting is in-process. For multiple replicas, move `src/ratelimit.js` to a shared store.
6. SQLite in WAL mode handles the read-heavy load of a small deployment; move to Postgres before horizontal scaling.

## Testing

```bash
npm test
```

32 tests across three files: `test/api.test.js` (auth, upload, streaming ranges, likes, comments, subscriptions, history, home feed, ownership), `test/security.test.js` (headers, cookie flags, CSRF, signature sniffing, rate limiting), `test/youtube.test.js` (link parsing, durations, error mapping, keyless behaviour).

### Platform manifests

- `render.yaml` — Render blueprint: Docker runtime, `/api/health` check, auto-generated `JWT_SECRET`, 5 GB disk at `/app/data`.
- `fly.toml` — Fly.io: `fly volumes create jt_data --size 5`, then `fly deploy`. HTTPS forced, machine suspends when idle.

Both mount the same `/app/data` path the Dockerfile declares, so uploads and the SQLite file survive redeploys.

## Smoke test any deployment

```bash
npm run smoke                              # http://localhost:4000
npm run smoke -- https://your-domain.com   # live site
```

19 checks: SPA shell + CSP, health/DB read, cookie login, like, comment, range streaming,
poster, subscribe, search, upload, ownership delete, fake-container rejection, logout.
Exits non-zero on failure, so it can gate a deploy.

## Sessions are revocable

Logout blacklists the token's `jti` in `revoked_tokens` until its natural expiry, so a copied
cookie stops working immediately rather than staying valid for 7 days. Expired rows are purged
on boot and every 6 hours.

## Vercel is not a supported host

Vercel functions run on a read-only bundle with no persistent disk. This app opens SQLite and
creates `data/uploads` at import time, so on Vercel every dynamic route fails with
`FUNCTION_INVOCATION_FAILED` while static files still serve. That is a runtime-model mismatch,
not a bug you can patch: either deploy to a host with a volume (Docker, Render, Fly — see below)
or replace SQLite and disk uploads with managed services and make the data layer async.
