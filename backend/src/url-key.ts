/**
 * Screenshots are keyed by a hash of the normalized URL, not by story id.
 * Reposts put the same article under several ids, and id-keying would re-render
 * the identical page each time.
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

/** Hosts can serve different content at the www subdomain or the slash path. */
export function captureUrl(raw: string): string | null {
  const normalized = normalizeUrl(raw);
  if (!normalized) return null;
  const target = new URL(raw.trim());
  const clean = new URL(normalized);
  clean.hostname = target.hostname;
  clean.pathname = target.pathname;
  return clean.href;
}

/**
 * Collapse cosmetically different URLs onto one canonical form, so
 * `http://WWW.Example.com/post/?utm_source=hn#intro` and `https://example.com/post`
 * share a key. Returns null for anything unrenderable (bad syntax, non-http scheme).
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

  // Sort surviving params so order cannot fork the key.
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !isTracking(k))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  u.search = '';
  for (const [k, v] of params) u.searchParams.append(k, v);

  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.slice(0, -1);
  }

  let out = u.toString();
  // URL#toString always emits a trailing slash for a bare origin.
  if (u.pathname === '/' && !u.search) out = out.replace(/\/$/, '');
  return out;
}

/** 80-bit content address. */
export async function urlKey(normalized: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(normalized)
  );
  return [...new Uint8Array(digest).slice(0, 10)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const R2_PREFIX = 'betterhacker/';

export function r2KeyFor(key: string): string {
  return `shots/${key}.webp`;
}

export function r2ObjectKey(relativePath: string): string {
  return `${R2_PREFIX}${relativePath.replace(/^\/+/, '')}`;
}

/** One IPv6 client usually owns a whole /64, so count that as one address. */
export function clientNetwork(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [left, right] = ip.split('::');
  const groups = left.split(':');
  if (right !== undefined) groups.push(...Array(Math.max(0, 8 - groups.length - right.split(':').length)).fill('0'), ...right.split(':'));
  return groups.slice(0, 4).join(':');
}
