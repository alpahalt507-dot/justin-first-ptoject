/**
 * Seeds JustinTube with demo accounts, channels and real (CC0 / CC-BY) sample clips.
 * Downloads each clip once into data/uploads, then records it in SQLite.
 *
 *   npm run seed            # only seeds when the library is empty
 *   npm run seed -- --force # wipes videos/channels and re-seeds
 */
import fs from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR } from './config.js';
import { get, run, now, transaction } from './db.js';
import { hashPassword } from './auth.js';

const force = process.argv.includes('--force');

const CHANNELS = [
  { name: 'Justin Studio', handle: 'justinstudio', color: '#e50914', owner: 'demo', about: 'Official JustinTube channel. Open movies and experiments.' },
  { name: 'Blender Studio', handle: 'blenderstudio', color: '#ff9a3c', about: 'Open movies from the Blender Foundation (CC-BY).' },
  { name: 'Ocean Lab', handle: 'oceanlab', color: '#3ea6ff', about: 'Slow nature footage for focus and calm.' },
  { name: 'Nairobi Beats', handle: 'nairobi', color: '#2ba640', about: 'Beats, loops and grooves.' },
  { name: 'Pixel Kitchen', handle: 'pixelkitchen', color: '#b44cff', about: 'Food, colour and short-form experiments.' },
  { name: 'Safari Tales', handle: 'safarit', color: '#00b8a9', about: 'Travel notes and field recordings.' },
];

const USERS = [
  { email: 'demo@justintube.dev', handle: 'demo', display: 'Justin', channel: 'justinstudio', password: 'demo1234' },
  { email: 'amara@justintube.dev', handle: 'amara', display: 'Amara', channel: null, password: 'justintube123' },
  { email: 'kevo@justintube.dev', handle: 'kevo254', display: 'Kevo254', channel: null, password: 'justintube123' },
  { email: 'wanjiru@justintube.dev', handle: 'wanjiru', display: 'Wanjiru', channel: null, password: 'justintube123' },
];

const VIDEOS = [
  {
    slug: 'bbb-720',
    url: 'https://test-videos.co.uk/vids/bigbuckbunny/webm/vp8/720/Big_Buck_Bunny_720_10s_2MB.webm',
    duration: 10,
    title: 'Big Buck Bunny — Blender Open Movie',
    channel: 'justinstudio',
    category: 'Film',
    views: 48213,
    description:
      'An open movie produced by the Blender Foundation, released under Creative Commons Attribution 3.0. Sample clip used to demo real HTTP range streaming on JustinTube.',
  },
  {
    slug: 'sintel-720',
    url: 'https://test-videos.co.uk/vids/sintel/mp4/h264/720/Sintel_720_10s_2MB.mp4',
    title: 'Sintel — Blender Open Movie',
    channel: 'blenderstudio',
    category: 'Film',
    views: 30412,
    description:
      'Sintel, the Blender Foundation open movie (CC-BY 3.0). Ten-second sample served from this server with 206 Partial Content support.',
  },
  {
    slug: 'jellyfish-720',
    url: 'https://test-videos.co.uk/vids/jellyfish/mp4/h264/720/Jellyfish_720_10s_2MB.mp4',
    title: 'Jellyfish Drift — Nature Sample',
    channel: 'oceanlab',
    category: 'Nature',
    views: 150233,
    description:
      'Test footage from test-videos.co.uk used for codec and streaming demos. Slow, silent, and strangely relaxing.',
  },
  {
    slug: 'flower',
    url: 'https://mdn.github.io/shared-assets/videos/flower.mp4',
    title: 'Flower — CC0 Sample Loop',
    channel: 'nairobi',
    category: 'Music',
    views: 8421,
    description:
      'Public-domain (CC0) clip published by MDN for the <video> element documentation. Loops nicely behind a beat.',
  },
  {
    slug: 'friday',
    url: 'https://mdn.github.io/shared-assets/videos/friday.mp4',
    title: 'Friday — CC0 Sample Clip',
    channel: 'safarit',
    category: 'Travel',
    views: 6710,
    description:
      'Another CC0 sample from the MDN shared assets collection, included so the feed has more than one aspect ratio to lay out.',
  },
  {
    slug: 'bbb-1080',
    url: 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/1080/Big_Buck_Bunny_1080_10s_1MB.mp4',
    title: 'Big Buck Bunny — 1080p Clip Upload',
    channel: 'pixelkitchen',
    category: 'Cooking',
    views: 12980,
    description:
      'A 1080p variant of the Big Buck Bunny sample, uploaded through the same API a real user upload uses (multipart + poster capture).',
  },
];

const COMMENTS = [
  { video: 'Big Buck Bunny — Blender Open Movie', author: 'amara', body: 'The streaming is instant — scrubbing actually works. 🔥' },
  { video: 'Big Buck Bunny — Blender Open Movie', author: 'kevo254', body: 'Who else is watching this in 2026?' },
  { video: 'Big Buck Bunny — Blender Open Movie', author: 'wanjiru', body: 'Uploaded from my phone and it just shows up in the feed. Nice.' },
  { video: 'Sintel — Blender Open Movie', author: 'kevo254', body: 'That opening shot still holds up.' },
  { video: 'Jellyfish Drift — Nature Sample', author: 'amara', body: 'Put this on loop while coding.' },
];

/** Minimal MP4 duration reader: walks to the mvhd box header. */
function mp4DurationSeconds(buffer) {
  const idx = buffer.indexOf('mvhd', 0, 'latin1');
  if (idx < 0) return 0;
  const version = buffer[idx + 4];
  try {
    if (version === 1) {
      const timescale = buffer.readUInt32BE(idx + 20);
      const duration = Number(buffer.readBigUInt64BE(idx + 24));
      return timescale ? duration / timescale : 0;
    }
    const timescale = buffer.readUInt32BE(idx + 16);
    const duration = buffer.readUInt32BE(idx + 20);
    return timescale ? duration / timescale : 0;
  } catch {
    return 0;
  }
}

async function ensureClip(video) {
  const ext = path.extname(new URL(video.url).pathname) || '.mp4';
  const file = path.join(UPLOAD_DIR, `seed-${video.slug}${ext}`);
  // Only MP4 carries an mvhd box we can parse without a media toolchain; WebM uses the declared hint.
  const durationOf = (buf) => (ext === '.mp4' ? mp4DurationSeconds(buf) : 0) || video.duration || 0;

  if (fs.existsSync(file) && fs.statSync(file).size > 10000) {
    return { file: path.basename(file), duration: durationOf(fs.readFileSync(file)) };
  }
  process.stdout.write(`  ↓ ${video.slug} … `);
  const res = await fetch(video.url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`download failed (${res.status}) for ${video.url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(file, buf);
  console.log(`${(buf.length / 1024 / 1024).toFixed(1)} MB`);
  return { file: path.basename(file), duration: durationOf(buf) };
}

async function main() {
  const existing = get('SELECT COUNT(*) AS n FROM videos').n;
  if (existing > 0 && !force) {
    console.log(`\nLibrary already has ${existing} video(s). Use \`npm run seed -- --force\` to re-seed.\n`);
    return;
  }

  if (force) {
    transaction(() => {
      run('DELETE FROM comments');
      run('DELETE FROM likes');
      run('DELETE FROM subscriptions');
      run('DELETE FROM watch_history');
      run('DELETE FROM searches');
      run('DELETE FROM videos');
      run('DELETE FROM channels');
      run('DELETE FROM users');
    });
    console.log('  cleared existing library');
  }

  console.log('\nSeeding JustinTube\n');

  const userIds = {};
  for (const user of USERS) {
    const hash = await hashPassword(user.password);
    const info = run(
      'INSERT INTO users (email, handle, display_name, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      user.email, user.handle, user.display, hash, '#e50914', now(),
    );
    userIds[user.handle] = Number(info.lastInsertRowid);
  }

  const channelIds = {};
  for (const channel of CHANNELS) {
    const ownerId = channel.owner ? userIds[channel.owner] : null;
    const info = run(
      'INSERT INTO channels (owner_id, name, handle, color, about, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ownerId, channel.name, channel.handle, channel.color, channel.about, now(),
    );
    channelIds[channel.handle] = Number(info.lastInsertRowid);
  }
  console.log(`  ${CHANNELS.length} channels, ${USERS.length} users`);

  const nowMs = Date.now();
  for (const [index, video] of VIDEOS.entries()) {
    const { file, duration } = await ensureClip(video);
    const createdAt = new Date(nowMs - (index * 7 + 1) * 3600 * 1000).toISOString();
    run(
      `INSERT INTO videos (channel_id, title, description, category, file_name, source_url, poster_name, duration_sec, views, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
      channelIds[video.channel], video.title, video.description, video.category,
      file, Math.round(duration) || 10, video.views, createdAt,
    );
  }
  console.log(`  ${VIDEOS.length} videos (real files in data/uploads)`);

  for (const comment of COMMENTS) {
    const video = get('SELECT id FROM videos WHERE title = ?', comment.video);
    if (!video) continue;
    run(
      'INSERT INTO comments (video_id, user_id, body, created_at) VALUES (?, ?, ?, ?)',
      video.id, userIds[comment.author], comment.body,
      new Date(nowMs - Math.floor(Math.random() * 72) * 3600 * 1000).toISOString(),
    );
  }
  console.log(`  ${COMMENTS.length} comments`);

  run('INSERT INTO subscriptions (user_id, channel_id, created_at) VALUES (?, ?, ?)', userIds.demo, channelIds.blenderstudio, now());
  run('INSERT INTO subscriptions (user_id, channel_id, created_at) VALUES (?, ?, ?)', userIds.demo, channelIds.oceanlab, now());

  console.log('\nDone. Sign in with demo@justintube.dev / demo1234\n');
}

main().catch((err) => {
  console.error('\nSeed failed:', err.message);
  process.exit(1);
});
