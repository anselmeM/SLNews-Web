/**
 * Per-request Content Security Policy for the App Router.
 *
 * The policy used to live in `next.config.ts` as a static header. A static
 * header cannot contain a nonce, so it had to allow `'unsafe-inline'` scripts.
 * This module builds the policy with the per-request nonce supplied by the
 * middleware; script URLs that are not nonce-bearing are blocked.
 *
 * Better Auth runs on our own origin (`/api/auth/*`) and uses first-party
 * cookies, so the policy no longer needs any third-party identity-provider
 * origins. The third-party video/embedded/news origins below are content
 * features, not auth.
 */

/** Where browsers send CSP violation reports. */
export const CSP_REPORT_URI = "/api/csp-report";

/**
 * A domain allow-list is only a fallback for browsers that do not understand
 * `'strict-dynamic'`; the nonce is what authorises scripts in current browsers.
 */
const SCRIPT_FALLBACK =
  "https://challenges.cloudflare.com";

const EMBED_FRAMES =
  "https://*.youtube.com https://youtube.com https://*.youtube-nocookie.com " +
  "https://youtube-nocookie.com https://*.youtu.be https://youtu.be " +
  "https://*.google.com https://consent.youtube.com https://accounts.google.com " +
  "https://*.facebook.com https://facebook.com https://*.fb.watch https://fb.watch " +
  "https://*.instagram.com https://instagram.com https://*.tiktok.com https://tiktok.com " +
  "https://challenges.cloudflare.com";

const CONNECT_SOURCES =
  "'self' https://*.vercel.app https://*.neon.tech https://*.currentsapi.services " +
  "https://slnewsapiscapper.onrender.com https://*.youtube.com https://youtube.com " +
  "https://*.google.com";

/** CSP level-3 nonce: 16 random bytes, base64 encoded. */
export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Builds the complete policy for one response.
 *
 * `style-src` deliberately keeps `'unsafe-inline'`: Next and third-party embeds
 * inject inline styles, and style injection is not a script-execution vector.
 * `script-src` has no `'unsafe-inline'`; the nonce plus `'strict-dynamic'` lets
 * Next's hydration bootstrap and its dynamic imports run.
 */
export function buildCspHeader(nonce: string): string {
  const allowEval =
    process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : "";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${allowEval} ${SCRIPT_FALLBACK}`,
    "style-src 'self' 'unsafe-inline' fonts.googleapis.com",
    "img-src 'self' data: https: blob:",
    "font-src 'self' fonts.gstatic.com",
    `frame-src 'self' ${EMBED_FRAMES}`,
    `child-src 'self' ${EMBED_FRAMES}`,
    "media-src 'self' https: data: blob:",
    `connect-src ${CONNECT_SOURCES}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
    `report-uri ${CSP_REPORT_URI}`,
  ]
    .map((directive) => directive.replace(/\s+/g, " ").trim())
    .join("; ");
}
