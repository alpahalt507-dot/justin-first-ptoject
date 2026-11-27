const xml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

const HUES = {
  Music: 285, Coding: 205, Travel: 25, Cooking: 12, Tech: 190,
  Trending: 350, Film: 265, Nature: 140, Live: 0, All: 210,
};

/**
 * Deterministic SVG thumbnail used for seeded videos (and any upload without a captured frame).
 * Same visual language as the original canvas scenes: gradient wash, rings, play glyph, channel badge.
 */
export function posterSvg({ id = 1, title = '', channel = '', category = 'All', color = '#e50914' }) {
  const hue = (HUES[category] ?? 210) + ((id * 37) % 40) - 20;
  const hue2 = (hue + 55) % 360;
  const letter = xml((channel || '?').trim().charAt(0).toUpperCase());
  const rings = [0, 1, 2]
    .map((i) => {
      const r = 60 + i * 46;
      return `<circle cx="880" cy="120" r="${r}" fill="none" stroke="rgba(255,255,255,.10)" stroke-width="2"/>`;
    })
    .join('');
  const bars = Array.from({ length: 16 }, (_, i) => {
    const h = 18 + Math.abs(Math.sin((i + id) * 1.7)) * 66;
    return `<rect x="${44 + i * 18}" y="${322 - h}" width="9" height="${h}" rx="3" fill="rgba(255,255,255,${0.06 + (i % 4) * 0.02})"/>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360" role="img" aria-label="${xml(title)}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue},62%,12%)"/>
      <stop offset="0.55" stop-color="hsl(${(hue + 20) % 360},70%,20%)"/>
      <stop offset="1" stop-color="hsl(${hue2},80%,34%)"/>
    </linearGradient>
    <linearGradient id="v" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="rgba(0,0,0,0)"/>
      <stop offset="1" stop-color="rgba(0,0,0,.55)"/>
    </linearGradient>
  </defs>
  <rect width="640" height="360" fill="url(#g)"/>
  <g opacity=".7">${rings}</g>
  ${bars}
  <rect width="640" height="360" fill="url(#v)"/>
  <circle cx="320" cy="168" r="34" fill="rgba(0,0,0,.42)"/>
  <path d="M310 151l26 17-26 17z" fill="#fff"/>
  <g transform="translate(28,286)">
    <circle r="18" fill="${xml(color)}"/>
    <text x="0" y="6" font-family="Arial,Helvetica,sans-serif" font-size="17" font-weight="700" fill="#fff" text-anchor="middle">${letter}</text>
    <text x="28" y="6" font-family="Arial,Helvetica,sans-serif" font-size="17" fill="rgba(255,255,255,.92)">${xml(
      (channel || '').slice(0, 28),
    )}</text>
  </g>
  <text x="612" y="38" font-family="Arial,Helvetica,sans-serif" font-size="15" font-weight="700" fill="rgba(255,255,255,.85)" text-anchor="end">${xml(
    category,
  )}</text>
</svg>`;
}
