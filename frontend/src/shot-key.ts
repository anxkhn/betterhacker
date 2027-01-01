import { normalizeUrl, r2KeyFor, urlKey } from '../../shared/url-key';

export async function shotKeyForUrl(rawUrl: string): Promise<string | null> {
  const normalized = normalizeUrl(rawUrl);
  if (!normalized || !globalThis.crypto?.subtle) return null;
  return r2KeyFor(await urlKey(normalized));
}
