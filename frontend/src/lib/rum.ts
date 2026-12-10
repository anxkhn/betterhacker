"use client";

import { WORKER_API_URL } from '@/config';

export type RumSource = 'agent' | 'backstop' | 'derived';
type RumViewport = 'mobile' | 'tablet' | 'desktop';

// [b0 (<32ms), b1 (32-149ms), b2 (150-399ms), b3 (>=400ms), err, sumMs]
type BucketTuple = [number, number, number, number, number, number];

const VIEWPORTS: readonly RumViewport[] = ['mobile', 'tablet', 'desktop'];
const SOURCES: readonly RumSource[] = ['agent', 'backstop', 'derived'];
const SAMPLE_RATE = 0.05;
const BOT_UA_RE = /bot|crawl|spider|headless|preview|lighthouse|uptime/i;

function emptyBuckets(): Record<RumViewport, Record<RumSource, BucketTuple>> {
  return {
    mobile: { agent: [0, 0, 0, 0, 0, 0], backstop: [0, 0, 0, 0, 0, 0], derived: [0, 0, 0, 0, 0, 0] },
    tablet: { agent: [0, 0, 0, 0, 0, 0], backstop: [0, 0, 0, 0, 0, 0], derived: [0, 0, 0, 0, 0, 0] },
    desktop: { agent: [0, 0, 0, 0, 0, 0], backstop: [0, 0, 0, 0, 0, 0], derived: [0, 0, 0, 0, 0, 0] },
  };
}

let buckets = emptyBuckets();
let pendingEvents = 0;
let sessionReported = false;
let listenersAttached = false;
let sessionSampled: boolean | null = null;

function isSampledSession(): boolean {
  if (sessionSampled !== null) return sessionSampled;
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    sessionSampled = false;
    return false;
  }
  if (navigator.webdriver || !navigator.userAgent || BOT_UA_RE.test(navigator.userAgent)) {
    sessionSampled = false;
    return false;
  }
  try {
    const stored = sessionStorage.getItem('bh:rum:sample');
    if (stored === '1' || stored === '0') {
      sessionSampled = stored === '1';
      return sessionSampled;
    }
    sessionSampled = Math.random() < SAMPLE_RATE;
    sessionStorage.setItem('bh:rum:sample', sessionSampled ? '1' : '0');
    return sessionSampled;
  } catch {
    sessionSampled = Math.random() < SAMPLE_RATE;
    return sessionSampled;
  }
}

function currentViewport(): RumViewport {
  if (typeof window === 'undefined') return 'desktop';
  const w = window.innerWidth;
  if (w < 768) return 'mobile';
  if (w < 1024) return 'tablet';
  return 'desktop';
}

function sendPayload(payload: string): void {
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

  const current = buckets;
  buckets = emptyBuckets();
  pendingEvents = 0;

  let sessionSent = false;
  for (const vp of VIEWPORTS) {
    const snapshot: Partial<Record<RumSource, BucketTuple>> = {};
    for (const src of SOURCES) {
      const t = current[vp][src];
      if (t[0] + t[1] + t[2] + t[3] + t[4] > 0) {
        snapshot[src] = t;
      }
    }
    if (Object.keys(snapshot).length === 0) continue;
    const payload = JSON.stringify({
      v: vp,
      s: !sessionSent ? isNewSession : 0,
      b: snapshot,
    });
    sessionSent = true;
    sendPayload(payload);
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
  if (!isSampledSession()) return;
  ensureListeners();
  const ms = Math.max(0, Math.min(10_000, Math.round(elapsedMs)));
  const t = buckets[currentViewport()][source];
  if (ms < 32) t[0]++;
  else if (ms < 150) t[1]++;
  else if (ms < 400) t[2]++;
  else t[3]++;
  t[5] += ms;
  pendingEvents++;
  if (pendingEvents >= 40) flushRum();
}

export function recordPreviewError(source: RumSource): void {
  if (!isSampledSession()) return;
  ensureListeners();
  buckets[currentViewport()][source][4]++;
  pendingEvents++;
  if (pendingEvents >= 40) flushRum();
}
