type ClarityFn = ((...args: unknown[]) => void) & {
  q?: unknown[][];
};

declare global {
  interface Window {
    clarity?: ClarityFn;
  }
}

export const CLARITY_PROJECT_ID =
  process.env.NEXT_PUBLIC_CLARITY_ID ?? 'zl7ga2kg2h';

let initialized = false;

export function initClarity(): void {
  if (typeof window === 'undefined') return;
  if (!CLARITY_PROJECT_ID) return;

  const { hostname } = window.location;
  if (hostname === 'localhost' || hostname === '127.0.0.1') return;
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
  script.src = `https://www.clarity.ms/tag/${CLARITY_PROJECT_ID}`;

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
