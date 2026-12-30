export const RENDERER_VERSION = 5;

export type CaptureErrorCode =
  | 'http_error'
  | 'bot_wall'
  | 'auth_required'
  | 'empty_document'
  | 'timeout'
  | 'navigation_failed'
  | 'renderer_failed'
  | 'capture_failed';

export interface DocumentState {
  title: string;
  heading: string;
  text: string;
  challenge: boolean;
  password: boolean;
  visual: boolean;
  url?: string;
}

export function isPdfUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if (path.endsWith('.pdf')) return true;
  if ((host === 'arxiv.org' || host.endsWith('.arxiv.org')) && /^\/pdf\/[^/]+/.test(path)) return true;
  if (host === 'openreview.net' && path === '/pdf') return true;
  return false;
}

export function isPdfContentType(contentType?: string): boolean {
  if (!contentType) return false;
  const mime = contentType.split(';')[0]?.trim().toLowerCase();
  return mime === 'application/pdf' || mime === 'application/x-pdf';
}

export function detectResponseBlocker(
  status: number | undefined,
  headers: Record<string, string>,
  finalUrl: string,
): CaptureErrorCode | undefined {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    normalized[key.toLowerCase()] = value;
  }

  const cfMitigated = normalized['cf-mitigated']?.toLowerCase() ?? '';
  if (cfMitigated.includes('challenge')) return 'bot_wall';

  const amznWaf = normalized['x-amzn-waf-action']?.trim().toLowerCase() ?? '';
  if (amznWaf === 'captcha' || amznWaf === 'challenge' || amznWaf === 'block') return 'bot_wall';

  const datadome = normalized['x-datadome']?.trim().toLowerCase() ?? '';
  if (datadome && (status === 401 || status === 403 || status === 429 || /captcha|block/.test(datadome) || Boolean(normalized['x-datadome-cid']))) {
    return 'bot_wall';
  }

  const server = normalized['server']?.toLowerCase() ?? '';
  if (server.includes('cloudflare') && status === 503 && Boolean(normalized['cf-ray'])) {
    return 'bot_wall';
  }

  try {
    const parsed = new URL(finalUrl);
    const host = parsed.hostname.toLowerCase().replace(/^(?:www|mobile)\./, '');
    const path = parsed.pathname.toLowerCase();
    if (path.includes('/cdn-cgi/challenge-platform') || host === 'challenges.cloudflare.com' ||
        host === 'captcha-delivery.com' || host.endsWith('.captcha-delivery.com')) {
      return 'bot_wall';
    }
    if ((host === 'x.com' || host === 'twitter.com') &&
        (path.startsWith('/i/flow/login') || path === '/login' || path.startsWith('/login/') || path.startsWith('/i/flow/signup'))) {
      return 'auth_required';
    }
    if ((host === 'linkedin.com' || host.endsWith('.linkedin.com')) &&
        (path.startsWith('/authwall') || path.startsWith('/uas/login') || path === '/login' || path.startsWith('/checkpoint/'))) {
      return 'auth_required';
    }
  } catch {
    // Ignore malformed finalUrl.
  }

  return undefined;
}

export function classifyDocument(state: DocumentState): CaptureErrorCode | undefined {
  if (state.url) {
    try {
      const parsed = new URL(state.url);
      const host = parsed.hostname.toLowerCase().replace(/^(?:www|mobile)\./, '');
      const path = parsed.pathname.toLowerCase();
      if ((host === 'linkedin.com' || host.endsWith('.linkedin.com')) &&
          (path.startsWith('/authwall') || path.startsWith('/uas/login') || path === '/login' || path.startsWith('/checkpoint/'))) {
        return 'auth_required';
      }
      if (host === 'x.com' || host === 'twitter.com') {
        if (path.startsWith('/i/flow/login') || path === '/login' || path.startsWith('/login/') || path.startsWith('/i/flow/signup')) {
          return 'auth_required';
        }
        if (/don['’]t miss what['’]s happening|sign in to x|log in to x|join x today/i.test(state.text)) {
          return 'auth_required';
        }
        if (/something went wrong|javascript is not available|this browser is no longer supported/i.test(state.text)) {
          return 'bot_wall';
        }
        if (state.text.trim().length < 160) {
          return 'auth_required';
        }
      }
    } catch {
      // Ignore malformed URL.
    }
  }

  const short = state.text.length < 4_000;
  const wallTitle = /^(?:just a moment|access denied|attention required|verify (?:you are|you['’]re|that you)(?: (?:human|a human|not a robot))?|checking your browser|robot check|security verification|please unblock|enable javascript and cookies|captcha|making sure you['’]re not a bot)\s*(?:[.!…]+\s*)?(?:$|[|:-]\s*\S)/i;
  const unanchoredWall = /verifying you are human|performing security verification|checking if the site connection is secure|needs to review the security of your connection|enable javascript and cookies to continue|making sure you['’]re not a bot/i;
  const rayIdWall = /ray id:\s*[0-9a-f]{10,}/i;
  const pxWall = /press\s*&\s*hold/i;
  const challengePhrase = /\b(?:just a moment|access denied|attention required|verify (?:you are|you['’]re|that you)(?: (?:human|a human|not a robot))?|checking your browser|robot check|security verification|security check|please unblock|enable javascript and cookies|complete the captcha|human verification|press\s*&\s*hold)\b/i;

  if (short && (
    wallTitle.test(state.title.trim()) ||
    unanchoredWall.test(state.heading) ||
    unanchoredWall.test(state.text) ||
    ((state.challenge || state.text.length < 2_000) && rayIdWall.test(state.text)) ||
    ((state.challenge || state.text.length < 1_500) && pxWall.test(state.text)) ||
    (state.challenge && (challengePhrase.test(state.heading) || challengePhrase.test(state.text)))
  )) return 'bot_wall';

  const auth = /^(?:sign in|log in|login|authentication required|sign in required|subscribe to (?:read|continue)|subscription required)(?:\b|[.!])/i;
  if (short && ((state.password && (auth.test(state.title.trim()) || auth.test(state.heading.trim()) || auth.test(state.text.trim()))) ||
      /^(?:subscription required|subscribe to (?:read|continue))\s*[.!]?$/i.test(state.heading.trim()) ||
      /^(?:please |you must |you need to )?(?:sign in|log in|subscribe) to (?:read|continue|access|view)\b/i.test(state.text.trim()))) return 'auth_required';
  if (state.text.trim().length < 80 && !state.visual) return 'empty_document';
  return undefined;
}

export interface StoryHint {
  title?: string;
  domain?: string;
  url: string;
  points?: number;
  user?: string;
  comments?: number;
}

export interface OgMetadata {
  title?: string;
  description?: string;
  siteName?: string;
  image?: string;
}

export interface TweetOEmbed {
  authorName?: string;
  authorHandle?: string;
  text?: string;
  url?: string;
}

export type FallbackCardKind = 'twitter' | 'pdf' | 'blocked';

export interface FallbackCardData {
  kind: FallbackCardKind;
  url: string;
  domain: string;
  title: string;
  excerpt?: string;
  authorName?: string;
  authorHandle?: string;
  points?: number;
  user?: string;
  comments?: number;
  badge?: string;
}

const CHALLENGE_TEXT_RE =
  /^(?:just a moment|attention required|access denied|verify (?:you are|you['’]re|that you)(?: (?:human|a human|not a robot))?|checking your browser|security verification|security check|please unblock|enable javascript and cookies|captcha|robot check|making sure you['’]re not a bot|sign in to x|log in to x|javascript is not available|something went wrong)\b/i;

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower === 'nbsp') return ' ';
    if (lower === 'mdash') return '—';
    if (lower === 'ndash') return '–';
    if (lower === 'hellip') return '…';
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

function cleanText(value?: string): string | undefined {
  if (!value) return undefined;
  const normalized = decodeHtmlEntities(value).replace(/\s+/g, ' ').trim();
  return normalized || undefined;
}

function isBlockedPlaceholder(value?: string): boolean {
  if (!value) return false;
  return CHALLENGE_TEXT_RE.test(value.trim());
}

export function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

export function isTwitterUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^(?:www|mobile)\./, '');
    return host === 'x.com' || host === 'twitter.com';
  } catch {
    return false;
  }
}

const MAX_META_HTML = 262_144;

export function extractOgMetadata(html: string): OgMetadata {
  if (!html) return {};
  // Page HTML is hostile. Both patterns must stay linear, so keep the length limits and the lookbehind.
  const metaTags = html.slice(0, MAX_META_HTML).match(/<meta\b[^<>]{0,4096}>/gi) ?? [];
  const values = new Map<string, string>();

  for (const tag of metaTags) {
    const attrs = new Map<string, string>();
    const attrRe = /(?<![-\w:.])([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let match: RegExpExecArray | null;
    while ((match = attrRe.exec(tag)) !== null) {
      const key = match[1].toLowerCase();
      const val = match[2] ?? match[3] ?? match[4] ?? '';
      attrs.set(key, val);
    }
    const key = (attrs.get('property') ?? attrs.get('name') ?? '').toLowerCase();
    const content = cleanText(attrs.get('content'));
    if (key && content && !values.has(key)) {
      values.set(key, content);
    }
  }

  const rawTitle = values.get('og:title') ?? values.get('twitter:title');
  if (rawTitle && isBlockedPlaceholder(rawTitle)) {
    return {};
  }

  const rawDesc = values.get('og:description') ?? values.get('twitter:description') ?? values.get('description');
  const description = rawDesc && !isBlockedPlaceholder(rawDesc) ? rawDesc : undefined;
  const siteName = values.get('og:site_name');
  const image = values.get('og:image') ?? values.get('twitter:image');

  return {
    title: rawTitle,
    description,
    siteName: siteName && !isBlockedPlaceholder(siteName) ? siteName : undefined,
    image,
  };
}

export function parseTwitterOEmbed(payload: unknown): TweetOEmbed | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  const authorName = typeof record.author_name === 'string' ? cleanText(record.author_name) : undefined;
  const authorUrl = typeof record.author_url === 'string' ? record.author_url : undefined;
  const url = typeof record.url === 'string' ? record.url : undefined;
  let authorHandle: string | undefined;
  if (authorUrl) {
    try {
      const slug = new URL(authorUrl).pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
      if (slug) authorHandle = `@${slug}`;
    } catch {
      authorHandle = undefined;
    }
  }

  let text: string | undefined;
  if (typeof record.html === 'string') {
    const paragraph = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(record.html)?.[1] ?? record.html;
    const withBreaks = paragraph.replace(/<br\s*\/?>/gi, '\n');
    const stripped = withBreaks.replace(/<[^>]+>/g, '');
    const decoded = decodeHtmlEntities(stripped)
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
    if (decoded) text = decoded;
  }

  if (!authorName && !text) return undefined;
  return { authorName, authorHandle, text, url };
}

export async function fetchTwitterOEmbed(url: string, timeoutMs = 5_000): Promise<TweetOEmbed | undefined> {
  try {
    const endpoint = `https://publish.twitter.com/oembed?url=${encodeURIComponent(url)}&omit_script=true`;
    const res = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return undefined;
    const json: unknown = await res.json();
    return parseTwitterOEmbed(json);
  } catch {
    return undefined;
  }
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1).trimEnd()}…`;
}

function formatUrlPath(url: string): string {
  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`.replace(/\/$/, '');
    if (!path || path === '/') return '';
    return truncate(path, 58);
  } catch {
    return '';
  }
}

export function buildFallbackCardData(
  hint: StoryHint,
  options?: { kind?: FallbackCardKind; og?: OgMetadata; tweet?: TweetOEmbed }
): FallbackCardData {
  const kind: FallbackCardKind = options?.kind ?? (isTwitterUrl(hint.url) ? 'twitter' : 'blocked');
  const domain = hint.domain?.trim() || extractDomain(hint.url);
  const og = options?.og;
  const tweet = options?.tweet;

  let title = hint.title?.trim() || og?.title?.trim() || domain;
  let excerpt = og?.description?.trim();
  let authorName: string | undefined;
  let authorHandle: string | undefined;

  if (kind === 'twitter' && tweet) {
    authorName = tweet.authorName;
    authorHandle = tweet.authorHandle;
    if (tweet.text) {
      if (!hint.title?.trim()) {
        title = truncate(tweet.text.replace(/\n+/g, ' '), 180);
      } else {
        excerpt = truncate(tweet.text, 420);
      }
    }
  } else if (excerpt) {
    excerpt = truncate(excerpt, 320);
  }

  if (excerpt && excerpt.toLowerCase() === title.toLowerCase()) {
    excerpt = undefined;
  }

  const badge =
    kind === 'twitter'
      ? 'X / TWITTER POST'
      : kind === 'pdf'
        ? 'PDF DOCUMENT'
        : 'LINK PREVIEW · SITE BLOCKS CAPTURE';

  return {
    kind,
    url: hint.url,
    domain,
    title: truncate(title, 200),
    excerpt,
    authorName,
    authorHandle,
    points: hint.points,
    user: hint.user,
    comments: hint.comments,
    badge,
  };
}

export function renderFallbackCardHtml(data: FallbackCardData): string {
  const badge = data.badge ?? (
    data.kind === 'twitter'
      ? 'X / TWITTER POST'
      : data.kind === 'pdf'
        ? 'PDF DOCUMENT'
        : 'LINK PREVIEW · SITE BLOCKS CAPTURE'
  );
  const titleSize = data.title.length > 110 ? 38 : data.title.length > 70 ? 44 : 50;
  const stats: string[] = [];
  if (typeof data.points === 'number' && Number.isFinite(data.points)) {
    stats.push(`${data.points} ${data.points === 1 ? 'point' : 'points'}`);
  }
  if (data.user) {
    stats.push(`by ${data.user}`);
  }
  if (typeof data.comments === 'number' && Number.isFinite(data.comments)) {
    stats.push(`${data.comments} ${data.comments === 1 ? 'comment' : 'comments'}`);
  }
  const pathSuffix = formatUrlPath(data.url);

  const authorBlock =
    data.authorName || data.authorHandle
      ? `<div class="author">${data.authorName ? `<span class="author-name">${escapeHtml(data.authorName)}</span>` : ''}${data.authorHandle ? `<span class="author-handle">${escapeHtml(data.authorHandle)}</span>` : ''}</div>`
      : '';

  const excerptBlock = data.excerpt
    ? `<p class="excerpt${data.kind === 'twitter' ? ' excerpt-tweet' : ''}">${escapeHtml(data.excerpt).replaceAll('\n', '<br>')}</p>`
    : '';

  const statsBlock = stats.length
    ? `<div class="stats">${escapeHtml(stats.join(' · '))}</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px;
    height: 720px;
    overflow: hidden;
    background: #050505;
    color: #f5f5f5;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .frame {
    position: relative;
    width: 1280px;
    height: 720px;
    padding: 44px 56px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    background: radial-gradient(circle at top right, rgba(255, 102, 0, 0.12), transparent 44%), #050505;
    border-top: 6px solid #ff6600;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 8px 14px;
    background: rgba(255, 102, 0, 0.14);
    border: 1px solid rgba(255, 102, 0, 0.55);
    color: #ff8533;
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }
  .brand {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.14em;
    color: #595959;
    text-transform: uppercase;
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 22px;
    margin: auto 0;
    padding: 20px 0;
  }
  .author {
    display: flex;
    align-items: baseline;
    gap: 12px;
  }
  .author-name {
    font-size: 24px;
    font-weight: 700;
    color: #ffffff;
  }
  .author-handle {
    font-size: 20px;
    font-weight: 500;
    color: #ff6600;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  h1 {
    font-size: ${titleSize}px;
    font-weight: 700;
    line-height: 1.16;
    letter-spacing: -0.025em;
    color: #fafafa;
    display: -webkit-box;
    -webkit-line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .excerpt {
    font-size: 23px;
    line-height: 1.48;
    color: #b5b5b5;
    display: -webkit-box;
    -webkit-line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .excerpt-tweet {
    padding-left: 20px;
    border-left: 3px solid #ff6600;
    color: #d4d4d4;
  }
  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    padding-top: 22px;
    border-top: 1px solid #262626;
  }
  .source {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
    overflow: hidden;
  }
  .domain {
    font-size: 20px;
    font-weight: 600;
    color: #f5f5f5;
    white-space: nowrap;
  }
  .path {
    font-size: 16px;
    color: #737373;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  .stats {
    font-size: 17px;
    font-weight: 500;
    color: #a3a3a3;
    white-space: nowrap;
  }
</style>
</head>
<body>
  <div class="frame">
    <div class="top">
      <div class="badge">${escapeHtml(badge)}</div>
      <div class="brand">BETTERHACKER</div>
    </div>
    <div class="body">
      ${authorBlock}
      <h1>${escapeHtml(data.title)}</h1>
      ${excerptBlock}
    </div>
    <div class="footer">
      <div class="source">
        <span class="domain">${escapeHtml(data.domain)}</span>
        ${pathSuffix ? `<span class="path">${escapeHtml(pathSuffix)}</span>` : ''}
      </div>
      ${statsBlock}
    </div>
  </div>
</body>
</html>`;
}

export function renderPdfViewerHtml(pngBase64: string, hint?: StoryHint): string {
  const domain = hint?.domain?.trim() || (hint?.url ? extractDomain(hint.url) : 'PDF');
  const title = hint?.title?.trim() || '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px;
    height: 720px;
    overflow: hidden;
    background: #050505;
    color: #f5f5f5;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .viewer {
    width: 1280px;
    height: 720px;
    display: flex;
    flex-direction: column;
    background: #050505;
  }
  .bar {
    height: 48px;
    flex: 0 0 48px;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 0 24px;
    background: #0d0d0d;
    border-bottom: 1px solid #262626;
  }
  .badge {
    padding: 4px 10px;
    background: #ff6600;
    color: #050505;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    flex: 0 0 auto;
  }
  .domain {
    font-size: 14px;
    font-weight: 600;
    color: #d4d4d4;
    flex: 0 0 auto;
  }
  .title {
    font-size: 14px;
    color: #8c8c8c;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .stage {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px 32px;
    background: radial-gradient(circle at center, #111111 0%, #050505 70%);
  }
  .page {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    background: #ffffff;
    border: 1px solid #333333;
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.72);
  }
</style>
</head>
<body>
  <div class="viewer">
    <div class="bar">
      <span class="badge">PDF</span>
      <span class="domain">${escapeHtml(domain)}</span>
      ${title ? `<span class="title">${escapeHtml(title)}</span>` : ''}
    </div>
    <div class="stage">
      <img class="page" src="data:image/png;base64,${pngBase64}" alt="PDF page 1">
    </div>
  </div>
</body>
</html>`;
}
