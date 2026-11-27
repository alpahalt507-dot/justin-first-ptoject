import { IS_PROD, SESSION_COOKIE } from './config.js';

/**
 * CSP is scoped to what the app actually loads: own assets, YouTube's IFrame API
 * (www.youtube.com + s.ytimg.com) and thumbnails from ytimg/ggpht. Inline style
 * attributes are used for a few layout tweaks, hence 'unsafe-inline' for styles only.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://www.youtube.com https://s.ytimg.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://i.ytimg.com https://*.ytimg.com https://*.ggpht.com",
  "media-src 'self' blob:",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

export function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

function hasSessionCookie(req) {
  return new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=`).test(req.headers.cookie || '');
}

/**
 * Double-submit style protection for cookie-authenticated writes: SameSite=Lax
 * already blocks cross-site POSTs in modern browsers, and this adds an explicit
 * same-origin check so older agents or misconfigured clients cannot ride the cookie.
 * Bearer-token and anonymous requests are unaffected.
 */
export function csrfGuard(req, res, next) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
  if (!hasSessionCookie(req)) return next();

  // A custom header cannot be set by a cross-site form/browser request without a
  // CORS preflight, which this API never grants — so it is a valid CSRF token
  // for scripted clients that legitimately hold the cookie.
  if (req.get('x-requested-with') === 'XMLHttpRequest') return next();

  const source = req.get('origin') || req.get('referer');
  if (!source) {
    return res.status(403).json({ error: 'Blocked write without an origin header', code: 'CSRF' });
  }
  try {
    if (new URL(source).host === req.get('host')) return next();
  } catch {
    /* malformed origin falls through to rejection */
  }
  return res.status(403).json({ error: 'Cross-site request blocked', code: 'CSRF' });
}
