type ClarityFn = ((...args: unknown[]) => void) & {
  q?: unknown[][];
};

declare global {
  interface Window {
    clarity?: ClarityFn;
  }
}

let initialized = false;

export function initClarity(): void {
  if (typeof window === 'undefined') return;

  const { hostname, pathname } = window.location;
  if (hostname === 'localhost' || hostname === '127.0.0.1') return;
  // The search query is in the URL and the title, which masks do not cover.
  // A loaded script cannot be removed, so start this page again without it.
  if (/\/search\/?$/.test(pathname)) {
    if (window.clarity) window.location.reload();
    return;
  }
  // A copy of the site on another domain must not send its visitors to our project.
  const projectId = process.env.NEXT_PUBLIC_CLARITY_ID ??
    (/(^|\.)anaskhan\.me$/.test(hostname) ? 'zl7ga2kg2h' : '');
  if (!projectId) return;
  if (initialized) return;
  initialized = true;

  if (typeof window.clarity === 'function') return;
  if (document.querySelector('script[src^="https://www.clarity.ms/tag/"]')) {
    return;
  }

  const stub: ClarityFn = (...args: unknown[]) => {
    (stub.q = stub.q || []).push(args);
  };
  window.clarity = stub;

  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.clarity.ms/tag/${projectId}`;

  const firstScript = document.getElementsByTagName('script')[0];
  if (firstScript?.parentNode) {
    firstScript.parentNode.insertBefore(script, firstScript);
  } else {
    document.head.appendChild(script);
  }
}

export function clarityEvent(name: string): void {
  if (typeof window === 'undefined') return;
  window.clarity?.('event', name);
}

export function clarityTag(key: string, value: string | string[]): void {
  if (typeof window === 'undefined') return;
  window.clarity?.('set', key, value);
}

export function clarityUpgrade(reason: string): void {
  if (typeof window === 'undefined') return;
  window.clarity?.('upgrade', reason);
}
