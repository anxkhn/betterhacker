import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RENDERER_VERSION,
  buildFallbackCardData,
  classifyDocument,
  decodeHtmlEntities,
  detectResponseBlocker,
  escapeHtml,
  extractOgMetadata,
  isPdfContentType,
  isPdfUrl,
  isTwitterUrl,
  parseTwitterOEmbed,
  renderFallbackCardHtml,
  renderPdfViewerHtml,
} from './fallback-card.ts';

test('escapeHtml and decodeHtmlEntities handle special characters safely', () => {
  assert.equal(
    escapeHtml(`<script>alert("x" & 'y')</script>`),
    '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;'
  );
  assert.equal(decodeHtmlEntities('A &amp; B &mdash; &#39;ok&#39; &quot;yes&quot; &#x2192;'), `A & B — 'ok' "yes" →`);
});

test('extractOgMetadata parses OG/Twitter tags and rejects challenge placeholders', () => {
  const html = `<!doctype html><html><head>
    <meta property="og:title" content="Deep Dive into Rust &amp; WebAssembly">
    <meta content='Fast, safe &quot;systems&quot; code in the browser.' name='twitter:description'>
    <meta property="og:site_name" content="Example Engineering">
    <meta property="og:image" content="https://example.com/og.png">
  </head></html>`;
  const og = extractOgMetadata(html);
  assert.equal(og.title, 'Deep Dive into Rust & WebAssembly');
  assert.equal(og.description, 'Fast, safe "systems" code in the browser.');
  assert.equal(og.siteName, 'Example Engineering');
  assert.equal(og.image, 'https://example.com/og.png');

  const blockedHtml = `<html><head>
    <meta property="og:title" content="Just a moment...">
    <meta property="og:description" content="Verifying you are human">
  </head></html>`;
  assert.deepEqual(extractOgMetadata(blockedHtml), {});
});

test('extractOgMetadata stays fast on hostile HTML', () => {
  const start = performance.now();
  extractOgMetadata(`<!--<meta ${'a'.repeat(3_000_000)}-->`);
  extractOgMetadata(`<meta ${'a'.repeat(4_000)}>`.repeat(100));
  extractOgMetadata('<meta '.repeat(100_000));
  extractOgMetadata(`<meta ${'a '.repeat(2_000)}>`.repeat(100));
  assert.ok(performance.now() - start < 2_000);
  assert.equal(extractOgMetadata(`<meta property="og:title" content="Real title">${'x'.repeat(1_000_000)}`).title, 'Real title');
});

test('parseTwitterOEmbed extracts author, handle, and clean tweet text', () => {
  assert.equal(isTwitterUrl('https://x.com/karpathy/status/123456'), true);
  assert.equal(isTwitterUrl('https://mobile.twitter.com/openai/status/789'), true);
  assert.equal(isTwitterUrl('https://example.com/x.com'), false);

  const parsed = parseTwitterOEmbed({
    author_name: 'Andrej Karpathy',
    author_url: 'https://twitter.com/karpathy',
    url: 'https://twitter.com/karpathy/status/123',
    html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">First line &amp; more.<br><br>Second line <a href="https://t.co/abc">pic.twitter.com/abc</a></p>&mdash; Andrej Karpathy (@karpathy)</blockquote>',
  });
  assert.deepEqual(parsed, {
    authorName: 'Andrej Karpathy',
    authorHandle: '@karpathy',
    text: 'First line & more.\nSecond line pic.twitter.com/abc',
    url: 'https://twitter.com/karpathy/status/123',
  });

  assert.equal(parseTwitterOEmbed(null), undefined);
  assert.equal(parseTwitterOEmbed({}), undefined);
});

test('isPdfUrl and isPdfContentType detect PDFs accurately', () => {
  assert.equal(isPdfUrl('https://example.com/papers/report.pdf'), true);
  assert.equal(isPdfUrl('https://example.com/papers/REPORT.PDF?download=1#page=2'), true);
  assert.equal(isPdfUrl('https://arxiv.org/pdf/2401.12345'), true);
  assert.equal(isPdfUrl('https://openreview.net/pdf?id=abc123'), true);
  assert.equal(isPdfUrl('https://example.com/blog/pdf-rendering'), false);
  assert.equal(isPdfUrl('not a url'), false);

  assert.equal(isPdfContentType('application/pdf'), true);
  assert.equal(isPdfContentType('application/pdf; charset=utf-8'), true);
  assert.equal(isPdfContentType('application/x-pdf'), true);
  assert.equal(isPdfContentType('text/html; charset=utf-8'), false);
  assert.equal(isPdfContentType(undefined), false);
});

test('detectResponseBlocker catches WAF headers and authwall redirects', () => {
  assert.equal(
    detectResponseBlocker(403, { server: 'cloudflare', 'cf-mitigated': 'challenge' }, 'https://www.science.org/doi/10.1126/science.abc'),
    'bot_wall'
  );
  assert.equal(
    detectResponseBlocker(202, { 'x-amzn-waf-action': 'captcha' }, 'https://example.com/article'),
    'bot_wall'
  );
  assert.equal(
    detectResponseBlocker(403, { 'x-datadome': 'protected' }, 'https://example.com/article'),
    'bot_wall'
  );
  assert.equal(
    detectResponseBlocker(200, { 'content-type': 'text/html' }, 'https://x.com/i/flow/login?redirect_after_login=%2Fuser'),
    'auth_required'
  );
  assert.equal(
    detectResponseBlocker(200, { 'content-type': 'text/html' }, 'https://www.linkedin.com/authwall?trk=bf'),
    'auth_required'
  );
  assert.equal(
    detectResponseBlocker(200, { 'content-type': 'text/html' }, 'https://www.linkedin.com/uas/login'),
    'auth_required'
  );
  assert.equal(
    detectResponseBlocker(200, { server: 'cloudflare', 'content-type': 'text/html' }, 'https://blog.cloudflare.com/post'),
    undefined
  );
});

test('classifyDocument catches Cloudflare/science.org, PerimeterX, Anubis, X.com, and LinkedIn blockers', () => {
  assert.equal(
    classifyDocument({
      url: 'https://www.science.org/doi/10.1126/science.123',
      title: 'science.org',
      heading: 'science.org',
      text: 'science.org\nPerforming security verification\nVerifying you are human. This may take a few seconds.\nRay ID: 92a3b4c5d6e7f890',
      challenge: true,
      password: false,
      visual: false,
    }),
    'bot_wall'
  );

  assert.equal(
    classifyDocument({
      title: 'Access to this page has been denied',
      heading: 'Before we continue...',
      text: 'Press & Hold to confirm you are a human (and not a bot).',
      challenge: true,
      password: false,
      visual: true,
    }),
    'bot_wall'
  );

  assert.equal(
    classifyDocument({
      title: 'Checking...',
      heading: 'Making sure you’re not a bot',
      text: 'Making sure you’re not a bot! Why am I seeing this?',
      challenge: false,
      password: false,
      visual: true,
    }),
    'bot_wall'
  );

  assert.equal(
    classifyDocument({
      url: 'https://x.com/user/status/12345',
      title: 'X',
      heading: '',
      text: 'Something went wrong, but don’t fret — let’s give it another shot.',
      challenge: false,
      password: false,
      visual: true,
    }),
    'bot_wall'
  );

  assert.equal(
    classifyDocument({
      url: 'https://x.com/user/status/12345',
      title: 'X',
      heading: '',
      text: 'Sign in to X',
      challenge: false,
      password: false,
      visual: true,
    }),
    'auth_required'
  );

  assert.equal(
    classifyDocument({
      url: 'https://x.com/user/status/12345',
      title: 'X',
      heading: '',
      text: 'X',
      challenge: false,
      password: false,
      visual: true, // Giant X SVG logo should NOT prevent blocker classification.
    }),
    'auth_required'
  );

  assert.equal(
    classifyDocument({
      url: 'https://x.com/user/status/12345',
      title: 'Post on X',
      heading: '',
      text: 'A real public post on X with plenty of visible article text so that a genuine rendered thread is never misclassified as an auth wall. '.repeat(3),
      challenge: false,
      password: false,
      visual: true,
    }),
    undefined
  );

  assert.equal(
    classifyDocument({
      url: 'https://www.linkedin.com/authwall',
      title: 'Sign Up | LinkedIn',
      heading: 'Join LinkedIn',
      text: 'Join LinkedIn to view this profile.',
      challenge: false,
      password: false,
      visual: true,
    }),
    'auth_required'
  );
});

test('fallback share card and PDF viewer HTML escape all user content cleanly', () => {
  assert.equal(RENDERER_VERSION, 5);

  const blockedData = buildFallbackCardData(
    {
      url: 'https://www.science.org/doi/10.1126/science.123',
      title: 'New <Quantum> Results & "Analysis"',
      points: 342,
      user: 'alice<script>',
      comments: 91,
    },
    {
      kind: 'blocked',
      og: { description: 'Breakthrough measurements in condensed matter.' },
    }
  );
  const blockedHtml = renderFallbackCardHtml(blockedData);
  assert.match(blockedHtml, /LINK PREVIEW · SITE BLOCKS CAPTURE/);
  assert.match(blockedHtml, /New &lt;Quantum&gt; Results &amp; &quot;Analysis&quot;/);
  assert.match(blockedHtml, /342 points · by alice&lt;script&gt; · 91 comments/);
  assert.match(blockedHtml, /Breakthrough measurements in condensed matter\./);
  assert.doesNotMatch(blockedHtml, /<script>/);

  const tweetData = buildFallbackCardData(
    { url: 'https://x.com/karpathy/status/123', title: 'Karpathy on LLM training', points: 512, user: 'bob', comments: 180 },
    {
      kind: 'twitter',
      tweet: { authorName: 'Andrej Karpathy', authorHandle: '@karpathy', text: 'Training notes:\nLine two.' },
    }
  );
  const tweetHtml = renderFallbackCardHtml(tweetData);
  assert.match(tweetHtml, /X \/ TWITTER POST/);
  assert.match(tweetHtml, /Andrej Karpathy/);
  assert.match(tweetHtml, /@karpathy/);
  assert.match(tweetHtml, /Training notes:<br>Line two\./);

  const pdfCardHtml = renderFallbackCardHtml(
    buildFallbackCardData({ url: 'https://arxiv.org/pdf/2401.12345', title: 'Attention Is All You Need' }, { kind: 'pdf' })
  );
  assert.match(pdfCardHtml, /PDF DOCUMENT/);
  assert.match(pdfCardHtml, /arxiv\.org/);

  const pdfViewerHtml = renderPdfViewerHtml('iVBORw0KGgo=', {
    url: 'https://arxiv.org/pdf/2401.12345',
    title: 'Paper <Title>',
  });
  assert.match(pdfViewerHtml, /data:image\/png;base64,iVBORw0KGgo=/);
  assert.match(pdfViewerHtml, /Paper &lt;Title&gt;/);
  assert.match(pdfViewerHtml, /arxiv\.org/);
});
