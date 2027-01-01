export const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

export const FALLBACK_HTTP_STATUSES = new Set([403, 429, 503]);

export const REJECT_RESOURCE_TYPES = ['media', 'websocket', 'eventsource', 'manifest'];

export const KNOWN_CMP_SELECTOR = [
  '#onetrust-consent-sdk',
  '#onetrust-banner-sdk',
  '.onetrust-pc-dark-filter',
  '#CybotCookiebotDialog',
  '#CybotCookiebotDialogBodyUnderlay',
  '#didomi-host',
  '#didomi-notice',
  '#didomi-popup',
  '.didomi-popup-container',
  '.qc-cmp2-container',
  '#truste-consent-track',
  '.truste_overlay',
  '.truste_box_overlay',
  '#usercentrics-root',
  '.cky-consent-container',
  '.cky-overlay',
  '.osano-cm-window',
  '.osano-cm-dialog',
  '.klaro',
  '.cmplz-cookiebanner',
  '#sp_message_container_',
  '[id^="sp_message_container"]',
  '#cookie-law-info-bar',
  '.fc-consent-root',
  '.fc-dialog-overlay',
  '.evidon-banner',
  '#consent_blackbar',
  '[data-testid="cookie-policy-dialog"]',
  '.cc-window',
  '#cookie-banner',
  '#cookie-consent-banner',
].join(', ');

export const KNOWN_ARIA_CONSENT_SELECTOR = [
  '[aria-label*="cookie" i]',
  '[aria-label*="consent" i]',
].join(', ');

export const cleanupSelectors = { knownCmp: KNOWN_CMP_SELECTOR, knownAria: KNOWN_ARIA_CONSENT_SELECTOR };

// Both renderers serialize this function into the page, so all dependencies must be arguments or locals.
export async function prepareDocument({ knownCmp, knownAria, decodeMs = 2_000 }: typeof cleanupSelectors & { decodeMs?: number }) {
  const win = globalThis as any;
  const doc = win.document;
  if (!doc?.body) return;
  const skipTags = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'BR', 'HR', 'PATH', 'G', 'DEFS', 'SYMBOL', 'USE', 'OPTION']);
  const consentRe = /\b(cookies?|cookie\s+(settings|policy|preferences|notice)|consent|gdpr|ccpa|your\s+privacy|privacy\s+(policy|preferences|settings|choices|notice)|accept\s+all|reject\s+all|manage\s+preferences)\b/i;
  const newsletterRe = /\b(newsletter|sign\s+up\s+for|subscribe\s+to|join\s+our\s+(newsletter|mailing\s+list)|enter\s+your\s+email)\b/i;
  const dialogNewsletterRe = /\b(newsletter|subscribe|sign\s+up)\b/i;
  const rgbaRe = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/i;

  const isProtected = (el: any) =>
    !el || el.matches('html, body, main, article') || Boolean(el.querySelector('body, main, article'));
  const isHidden = (css: any) => css.display === 'none' || css.visibility === 'hidden';

  let anyPopupHidden = false;

  const hideConsent = () => {
    for (const el of doc.querySelectorAll(knownCmp)) {
      if (isProtected(el)) continue;
      if (!isHidden(win.getComputedStyle(el))) {
        el.style.setProperty('display', 'none', 'important');
        anyPopupHidden = true;
      }
    }

    for (const el of doc.querySelectorAll(knownAria)) {
      if (isProtected(el)) continue;
      const css = win.getComputedStyle(el);
      if (isHidden(css)) continue;
      const overlay =
        css.position === 'fixed' ||
        css.position === 'sticky' ||
        el.matches('dialog, [role="dialog"], [role="banner"], [aria-modal="true"]');
      if (overlay) {
        el.style.setProperty('display', 'none', 'important');
        anyPopupHidden = true;
      }
    }

    for (const el of doc.querySelectorAll('body *')) {
      if (skipTags.has(el.tagName) || isProtected(el)) continue;
      const css = win.getComputedStyle(el);
      if (isHidden(css)) continue;
      const isDialog = el.matches('dialog, [role="dialog"], [aria-modal="true"]');
      const isFixedOrSticky = css.position === 'fixed' || css.position === 'sticky';
      const z = Number.parseInt(css.zIndex, 10);
      const hasHighZ = Number.isFinite(z) && z >= 10;
      if (!isDialog && !(isFixedOrSticky && (hasHighZ || el.matches('[role="banner"]')))) continue;

      const box = el.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      const labelledBy = el.getAttribute('aria-labelledby');
      const label = `${el.getAttribute('aria-label') ?? ''} ${labelledBy ? (doc.getElementById(labelledBy)?.textContent ?? '') : ''} ${el.innerText ?? ''}`.trim();
      if (!label || (!isDialog && label.length > 2500)) continue;

      const isNavHeader = !isDialog && el.matches('header, nav');
      const matchesConsent = consentRe.test(label);
      const matchesNewsletter = isDialog
        ? dialogNewsletterRe.test(label)
        : !isNavHeader && newsletterRe.test(label);

      if (matchesConsent || matchesNewsletter) {
        el.style.setProperty('display', 'none', 'important');
        anyPopupHidden = true;
      }
    }

    if (anyPopupHidden) {
      for (const el of doc.querySelectorAll('body *')) {
        if (skipTags.has(el.tagName) || isProtected(el)) continue;
        const css = win.getComputedStyle(el);
        if (isHidden(css) || css.position !== 'fixed') continue;
        const z = Number.parseInt(css.zIndex, 10);
        if (!Number.isFinite(z) || z < 10) continue;
        const box = el.getBoundingClientRect();
        const coversViewport =
          box.width >= win.innerWidth * 0.9 &&
          box.height >= win.innerHeight * 0.9 &&
          box.left <= 10 &&
          box.top <= 10;
        if (!coversViewport) continue;
        const bgMatch = rgbaRe.exec(css.backgroundColor ?? '');
        const bgAlpha = bgMatch ? Number.parseFloat(bgMatch[1]) : 0;
        const opacity = Number.parseFloat(css.opacity ?? '1');
        const isTranslucentBg =
          (bgAlpha > 0 && bgAlpha < 1) ||
          (Boolean(css.backgroundColor) &&
            css.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            css.backgroundColor !== 'transparent' &&
            Number.isFinite(opacity) &&
            opacity > 0 &&
            opacity < 1);
        if (!isTranslucentBg || (el.innerText ?? '').trim().length > 0) continue;
        el.style.setProperty('display', 'none', 'important');
      }

      for (const root of [doc.documentElement, doc.body]) {
        if (!root) continue;
        const rootCss = win.getComputedStyle(root);
        if (rootCss.overflow === 'hidden' || rootCss.overflowY === 'hidden') {
          root.style.setProperty('overflow', 'visible', 'important');
          root.style.setProperty('overflow-y', 'visible', 'important');
        }
      }
    }
  };
  hideConsent();
  win.scrollTo({ top: Math.min(720, win.innerHeight), left: 0, behavior: 'instant' });
  await new Promise((resolve) => win.setTimeout(resolve, 150));
  win.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  hideConsent();
  const bounded = (promise: Promise<unknown>, ms: number) => Promise.race([
    promise.catch(() => undefined), new Promise((resolve) => win.setTimeout(resolve, ms)),
  ]);
  const images = [...doc.images].filter((img: any) => {
    const box = img.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < win.innerHeight && box.right > 0 && box.left < win.innerWidth;
  });
  for (const img of images) img.loading = 'eager';
  await Promise.all([
    bounded(doc.fonts?.ready ?? Promise.resolve(), Math.min(decodeMs, 1_500)),
    bounded(Promise.all(images.map((img: any) => img.decode().catch(() => undefined))), decodeMs),
  ]);
  hideConsent();
  win.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  await new Promise((resolve) => win.requestAnimationFrame(() => resolve(undefined)));
}
