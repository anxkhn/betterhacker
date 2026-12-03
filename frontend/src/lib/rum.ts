"use client";

import { WORKER_API_URL } from '@/config';

export type RumSource = 'agent' | 'backstop' | 'derived';
type RumViewport = 'mobile' | 'tablet' | 'desktop';

// [b0 (<32ms), b1 (32-149ms), b2 (150-399ms), b3 (>=400ms), err, sumMs]
type BucketTuple = [number, number, number, number, number, number];

const buckets: Record<RumSource, BucketTuple> = {
  agent: [0, 0, 0, 0, 0, 0],
  backstop: [0, 0, 0, 0, 0, 0],
  derived: [0, 0, 0, 0, 0, 0],
};

let pendingEvents = 0;
let sessionReported = false;
let listenersAttached = false;

function currentViewport(): RumViewport {
  if (typeof window === 'undefined') return 'desktop';
  const w = window.innerWidth;
  if (w < 768) return 'mobile';
  if (w < 1024) return 'tablet';
  return 'desktop';
}

function flushRum(): void {
  if (pendingEvents === 0) return;

  let isNewSession = 0;
  if (!sessionReported) {
    sessionReported = true;
    try {
      if (!sessionStorage.getItem('bh:rum:s')) {
        sessionStorage.setItem('bh:rum:s', '1');
        isNewSession = 1;
      }
    } catch {
      isNewSession = 1;
    }
  }

  const snapshot: Partial<Record<RumSource, BucketTuple>> = {};
  for (const src of ['agent', 'backstop', 'derived'] as const) {
    const t = buckets[src];
    if (t[0] + t[1] + t[2] + t[3] + t[4] > 0) {
      snapshot[src] = [t[0], t[1], t[2], t[3], t[4], t[5]];
      buckets[src] = [0, 0, 0, 0, 0, 0];
    }
  }
  pendingEvents = 0;

  if (Object.keys(snapshot).length === 0) return;

  const payload = JSON.stringify({
    v: currentViewport(),
    s: isNewSession,
    b: snapshot,
  });

  try {
    const queued =
      typeof navigator !== 'undefined' &&
      typeof navigator.sendBeacon === 'function' &&
      navigator.sendBeacon(
        `${WORKER_API_URL}/telemetry`,
        new Blob([payload], { type: 'text/plain' })
      );
    if (!queued) {
      void fetch(`${WORKER_API_URL}/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: payload,
        keepalive: true,
      }).catch(() => undefined);
    }
  } catch {
    // Best-effort RUM flush.
  }
}

function ensureListeners(): void {
  if (listenersAttached || typeof window === 'undefined') return;
  listenersAttached = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushRum();
  });
  window.addEventListener('pagehide', flushRum);
}

export function recordPreviewLoad(source: RumSource, elapsedMs: number): void {
  ensureListeners();
  const ms = Math.max(0, Math.min(10_000, Math.round(elapsedMs)));
  const t = buckets[source];
  if (ms < 32) t[0]++;
  else if (ms < 150) t[1]++;
  else if (ms < 400) t[2]++;
  else t[3]++;
  t[5] += ms;
  pendingEvents++;
  if (pendingEvents >= 40) flushRum();
}

export function recordPreviewError(source: RumSource): void {
  ensureListeners();
  buckets[source][4]++;
  pendingEvents++;
  if (pendingEvents >= 40) flushRum();
}
