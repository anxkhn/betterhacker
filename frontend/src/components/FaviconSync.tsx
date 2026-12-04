"use client";

import { useEffect } from 'react';
import { ACTIVE_FAVICON_HREF, INACTIVE_FAVICON_HREF } from '@/lib/favicon';

export default function FaviconSync() {
  useEffect(() => {
    let createdLink: HTMLLinkElement | null = null;
    let lastHidden: boolean | null = null;

    const sync = () => {
      const hidden = document.visibilityState === 'hidden';
      if (hidden === lastHidden) return;
      lastHidden = hidden;

      const href = hidden ? INACTIVE_FAVICON_HREF : ACTIVE_FAVICON_HREF;
      const link = document.head.querySelector<HTMLLinkElement>('link[rel~="icon"]');
      if (link) {
        if (link.href !== href) {
          link.type = 'image/svg+xml';
          link.href = href;
        }
      } else {
        createdLink = document.createElement('link');
        createdLink.rel = 'icon';
        createdLink.type = 'image/svg+xml';
        createdLink.sizes = 'any';
        createdLink.href = href;
        document.head.appendChild(createdLink);
      }
    };

    sync();
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', sync);

    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', sync);
      createdLink?.remove();
    };
  }, []);

  return null;
}
