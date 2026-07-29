/**
 * URL normalization and content-addressed keying.
 *
 * Screenshots are keyed by a hash of the *normalized URL*, not by HN story id.
 * Reposts are common on HN: the same article often appears under several story
 * ids, and story-id keying re-renders the identical page every time. Keying by
 * URL means we render each distinct page exactly once, ever.
 */

const TRACKING_PARAMS: RegExp[] = [
  /^utm_/i,
  /^fbclid$/i,
  /^gclid$/i,
  /^dclid$/i,
  /^msclkid$/i,
  /^mc_(cid|eid)$/i,
  /^igshid$/i,
  /^_hs(enc|mi)$/i,
  /^ref$/i,
  /^referrer$/i,
  /^source$/i,
  /^s$/i,
];

function isTracking(key: string): boolean {
  return TRACKING_PARAMS.some((re) => re.test(key));
}

/**
 * Collapse cosmetically-different URLs onto one canonical form so that
 * `http://WWW.Example.com/post/?utm_source=hn#intro` and
 * `https://example.com/post` resolve to the same key.
 *
 * Returns null for anything we cannot or should not render (bad syntax,
 * non-http schemes such as mailto: or ftp:).
 */
export function normalizeUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }

  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  u.protocol = 'https:';
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
  u.hash = '';
  u.username = '';
  u.password = '';
  if (u.port === '80' || u.port === '443') u.port = '';

  // Drop tracking junk, then sort the survivors so param order cannot fork the key.
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !isTracking(k))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  u.search = '';
  for (const [k, v] of params) u.searchParams.append(k, v);

  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.slice(0, -1);
  }

  let out = u.toString();
  // URL#toString always emits a trailing slash for a bare origin; strip it.
  if (u.pathname === '/' && !u.search) out = out.replace(/\/$/, '');
  return out;
}

/** 80-bit content address. Collision risk is negligible at our scale. */
export async function urlKey(normalized: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(normalized)
  );
  return [...new Uint8Array(digest).slice(0, 10)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function r2KeyFor(key: string): string {
  return `shots/${key}.webp`;
}
