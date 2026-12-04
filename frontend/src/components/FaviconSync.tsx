"use client";

import { useEffect } from 'react';

const ACTIVE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<style>.ink{fill:#141414}.box{fill:#ff6600;stroke:#141414;stroke-width:4}@media(prefers-color-scheme:dark){.ink{fill:#ededed}.box{stroke:#ededed}}</style>' +
  '<rect class="ink" x="8" y="8" width="56" height="56"/>' +
  '<rect class="box" x="2" y="2" width="52" height="52"/>' +
  '<path d="M13 12h9.5L28 24.5 33.5 12H43L32 32.5V44h-8V32.5L13 12Z" fill="#050505"/>' +
  '</svg>';

const INACTIVE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<style>.box{fill:#ff6600;stroke:#141414;stroke-width:4}@media(prefers-color-scheme:dark){.box{stroke:#ededed}}</style>' +
  '<g transform="translate(8 8)">' +
  '<rect class="box" x="2" y="2" width="52" height="52"/>' +
  '<path d="M13 12h9.5L28 24.5 33.5 12H43L32 32.5V44h-8V32.5L13 12Z" fill="#050505"/>' +
  '</g>' +
  '</svg>';

const ACTIVE_HREF = `data:image/svg+xml,${encodeURIComponent(ACTIVE_SVG)}`;
const INACTIVE_HREF = `data:image/svg+xml,${encodeURIComponent(INACTIVE_SVG)}`;

export default function FaviconSync() {
  useEffect(() => {
    let createdLink: HTMLLinkElement | null = null;
    let isHiddenApplied = false;

    const applyHidden = () => {
      const icons = document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]');
      if (icons.length > 0) {
        icons.forEach((el) => {
          if (!el.dataset.activeHref && el.href !== INACTIVE_HREF) {
            el.dataset.activeHref = el.href;
          }
          if (el.href !== INACTIVE_HREF) {
            el.type = 'image/svg+xml';
            el.href = INACTIVE_HREF;
          }
        });
      } else {
        createdLink = document.createElement('link');
        createdLink.rel = 'icon';
        createdLink.type = 'image/svg+xml';
        createdLink.sizes = 'any';
        createdLink.dataset.activeHref = ACTIVE_HREF;
        createdLink.href = INACTIVE_HREF;
        document.head.appendChild(createdLink);
      }
      isHiddenApplied = true;
    };

    const restoreVisible = () => {
      if (!isHiddenApplied) return;
      const icons = document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]');
      icons.forEach((el) => {
        const original = el.dataset.activeHref || ACTIVE_HREF;
        if (el.href !== original) {
          el.type = 'image/svg+xml';
          el.href = original;
        }
      });
      isHiddenApplied = false;
    };

    const sync = () => {
      if (document.visibilityState === 'hidden') {
        applyHidden();
      } else {
        restoreVisible();
      }
    };

    // Only touch the DOM when hidden; while visible, leave Next.js's static
    // active icon untouched so client-side route transitions never flicker.
    const observer = new MutationObserver((mutations) => {
      if (document.visibilityState !== 'hidden') return;
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node instanceof HTMLLinkElement && /\bicon\b/i.test(node.rel)) {
            applyHidden();
            return;
          }
        }
      }
    });
    observer.observe(document.head, { childList: true });

    sync();
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', sync);

    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', sync);
      restoreVisible();
      createdLink?.remove();
    };
  }, []);

  return null;
}
