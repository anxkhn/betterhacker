"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import styles from "../app/page.module.css";
import {
  HNFeedType,
  HNItem,
  getFeedStoryIds,
  getItem,
  getStoriesFromIds,
} from "@/hn-api";
import { R2_STORIES_JSON_URL, feedJsonUrl } from "@/config";
import { shotKeyForUrl } from "@/shot-key";
import StoryList from "@/components/StoryList";
import { clarityTag, initClarity } from "@/lib/clarity";

const BATCH_SIZE = 30;
const WAVE_SIZE = 25;
const PRELOAD_DELAY_MS = 120;

const LOADING_LABELS: Record<HNFeedType, string> = {
  top: "Loading top stories...",
  new: "Loading new stories...",
  best: "Loading best stories...",
  ask: "Loading Ask HN...",
  show: "Loading Show HN...",
  jobs: "Loading jobs...",
};

function dedupeById(stories: HNItem[]): HNItem[] {
  const seen = new Set<number>();
  const unique: HNItem[] = [];
  for (const story of stories) {
    if (!story || typeof story.id !== 'number' || seen.has(story.id)) continue;
    seen.add(story.id);
    unique.push(story);
  }
  return unique;
}

function buildShotMap(items: unknown): Map<number, string> {
  const map = new Map<number, string>();
  if (!Array.isArray(items)) return map;
  for (const item of items) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as HNItem).id === 'number' &&
      typeof (item as HNItem).shot === 'string' &&
      (item as HNItem).shot
    ) {
      map.set((item as HNItem).id, (item as HNItem).shot as string);
    }
  }
  return map;
}

async function attachShotAsync(item: HNItem, shotById: Map<number, string>): Promise<HNItem> {
  const existing = shotById.get(item.id);
  if (existing) return { ...item, shot: existing };
  if (item.shot || !item.url) return item;
  const derived = await shotKeyForUrl(item.url);
  return derived ? { ...item, shot: derived } : item;
}

interface CachedFeed {
  r2Stories: HNItem[];
  remainingIds: number[];
  preloadTotal: number;
  shotById: Map<number, string>;
}

const feedCache = new Map<HNFeedType, CachedFeed>();

function sameStoryList(prev: HNItem[], next: HNItem[]): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < next.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      !a ||
      a.id !== b.id ||
      a.shot !== b.shot ||
      a.url !== b.url ||
      a.points !== b.points ||
      a.comments_count !== b.comments_count ||
      a.title !== b.title ||
      a.time_ago !== b.time_ago
    ) {
      return false;
    }
  }
  return true;
}

export default function FeedView({ feed = 'top' }: { feed?: HNFeedType }) {
  const initialCached = feedCache.get(feed);
  const [r2Stories, setR2Stories] = useState<HNItem[]>(
    () => initialCached?.r2Stories ?? []
  );
  const [apiStories, setApiStories] = useState<HNItem[]>([]);
  // Ids from the live feed ranking that we have not requested yet.
  // For the top feed, stories.json is an older, capped snapshot rather than a
  // prefix of this ranking, so ids already covered by it are removed up front
  // instead of being skipped by offset.
  const [remainingIds, setRemainingIds] = useState<number[]>(
    () => initialCached?.remainingIds ?? []
  );
  const [preloadTotal, setPreloadTotal] = useState(
    () => initialCached?.preloadTotal ?? 0
  );
  const [preloading, setPreloading] = useState(false);
  const [loading, setLoading] = useState(() => !initialCached);
  const [initialReady, setInitialReady] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Mirrors of the values loadMoreFromApi needs. Kept in refs so the callback
  // keeps a stable identity: it is a dependency of an effect in StoryList that
  // calls it, and a fresh identity per batch would make that effect re-fire and
  // walk the whole ranking without any user scrolling.
  const loadingMoreRef = useRef(false);
  const apiStoriesRef = useRef<HNItem[]>([]);
  const loadedIdsRef = useRef<Set<number>>(
    new Set(initialCached?.r2Stories.map((s) => s.id) ?? [])
  );
  const remainingIdsRef = useRef<number[]>(initialCached?.remainingIds ?? []);
  const shotByIdRef = useRef<Map<number, string>>(
    initialCached?.shotById ?? new Map()
  );
  const generationRef = useRef(0);
  const initialReadyRef = useRef(false);

  // Initial load from R2 / HN API
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const gen = generationRef.current + 1;
    generationRef.current = gen;
    loadingMoreRef.current = false;
    initialReadyRef.current = false;

    const cached = reloadKey === 0 ? feedCache.get(feed) : undefined;

    async function loadInitial() {
      setInitialReady(false);
      setLoadingMore(false);
      if (!cached) {
        setLoading(true);
      }
      setError(null);

      // The pre-cached feed JSON and the live feed ranking are independent, so
      // request them concurrently rather than one after the other.
      const jsonUrl = feedJsonUrl(feed);
      const [r2Result, idsResult] = await Promise.allSettled([
        fetch(jsonUrl, {
          cache: 'no-cache',
          signal: controller.signal,
        }).then(res => {
          if (!res.ok) throw new Error(`${jsonUrl} responded ${res.status}`);
          return res.json();
        }),
        getFeedStoryIds(feed, controller.signal),
      ]);
      if (cancelled) return;

      let ids: number[] = [];
      let apiFailed = false;
      if (idsResult.status === 'fulfilled') {
        ids = idsResult.value;
      } else {
        apiFailed = true;
        console.error('Failed to load story IDs:', idsResult.reason);
      }

      let stories: HNItem[] = [];
      let r2Failed = true;
      if (r2Result.status === 'fulfilled' && Array.isArray(r2Result.value)) {
        stories = r2Result.value;
        r2Failed = false;
      } else {
        console.log(`Feed JSON (${jsonUrl}) not available, will use HN API`);
      }

      // Fallback to the HN API if the feed JSON failed or returned empty. Only
      // await the first batch so initial paint stays fast; the background
      // preloader hydrates the remaining ranking afterwards. For secondary
      // feeds, cross-match any screenshots already captured in stories.json.
      let shotById = new Map<number, string>();
      let usedHnFallback = false;
      if (stories.length === 0 && ids.length > 0) {
        const [fallbackItemsResult, topJsonResult] = await Promise.allSettled([
          getStoriesFromIds(ids.slice(0, BATCH_SIZE), controller.signal),
          feed !== 'top'
            ? fetch(R2_STORIES_JSON_URL, {
                cache: 'no-cache',
                signal: controller.signal,
              }).then(res => {
                if (!res.ok) throw new Error(`stories.json responded ${res.status}`);
                return res.json();
              })
            : Promise.resolve(null),
        ]);
        if (cancelled) return;

        if (topJsonResult.status === 'fulfilled' && topJsonResult.value) {
          shotById = buildShotMap(topJsonResult.value);
        }

        if (fallbackItemsResult.status === 'fulfilled') {
          stories = await Promise.all(
            fallbackItemsResult.value.map(item => attachShotAsync(item, shotById))
          );
          if (cancelled || generationRef.current !== gen) return;
          usedHnFallback = stories.length > 0;
        } else if (!controller.signal.aborted) {
          apiFailed = true;
          console.error('Failed to load stories from HN API:', fallbackItemsResult.reason);
        }
      }

      if (!r2Failed && stories.length > 0) {
        initClarity();
        const isAzure =
          jsonUrl.startsWith('/') ||
          jsonUrl.includes('blob.core.windows.net') ||
          jsonUrl.includes('azure');
        clarityTag('feed_source', isAzure ? 'azure' : 'r2');
        clarityTag('feed_type', feed);
      } else if (usedHnFallback) {
        initClarity();
        clarityTag('feed_source', 'hn_api_fallback');
        clarityTag('feed_type', feed);
      }

      const uniqueStories = dedupeById(stories);
      // Keep the cached full snapshot on refresh failure (or if an R2 outage
      // falls back to a smaller first batch than what is already on screen).
      if (
        cached &&
        r2Failed &&
        (uniqueStories.length === 0 ||
          (usedHnFallback && uniqueStories.length < cached.r2Stories.length))
      ) {
        initialReadyRef.current = true;
        setLoading(false);
        setInitialReady(true);
        return;
      }

      shotByIdRef.current = shotById;

      const loadedIds = new Set(uniqueStories.map(s => s.id));
      const pending = (usedHnFallback ? ids.slice(BATCH_SIZE) : ids).filter(
        id => !loadedIds.has(id)
      );
      const nextTotal = ids.length > 0 ? ids.length : uniqueStories.length;

      loadedIdsRef.current = loadedIds;
      apiStoriesRef.current = [];
      remainingIdsRef.current = pending;

      if (uniqueStories.length > 0) {
        feedCache.set(feed, {
          r2Stories: uniqueStories,
          remainingIds: pending,
          preloadTotal: nextTotal,
          shotById,
        });
      } else if (!r2Failed && !apiFailed) {
        feedCache.delete(feed);
      }

      setR2Stories(prev => (sameStoryList(prev, uniqueStories) ? prev : uniqueStories));
      setApiStories(prev => (prev.length === 0 ? prev : []));
      setRemainingIds(pending);
      setPreloadTotal(nextTotal);
      setPreloading(pending.length > 0);
      if (uniqueStories.length === 0 && r2Failed && apiFailed) {
        setError('Could not reach the story feed or the Hacker News API.');
      }
      initialReadyRef.current = true;
      setLoading(false);
      setInitialReady(true);
    }

    loadInitial();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [feed, reloadKey]);

  // Background preloader: after initial paint settles, drain all remaining IDs
  // from the feed into memory in bounded waves so infinite scrolling reveals
  // stories instantaneously.
  useEffect(() => {
    if (!initialReady || remainingIdsRef.current.length === 0) return;

    let cancelled = false;
    const controller = new AbortController();
    const gen = generationRef.current;

    async function preloadRemaining() {
      const retryIds: number[] = [];

      try {
        while (
          !cancelled &&
          generationRef.current === gen &&
          remainingIdsRef.current.length > 0
        ) {
          const waveIds = remainingIdsRef.current.slice(0, WAVE_SIZE);
          const rest = remainingIdsRef.current.slice(waveIds.length);
          remainingIdsRef.current = rest;
          setRemainingIds(rest);

          const results = await Promise.allSettled(
            waveIds.map(id => getItem(id, controller.signal))
          );
          if (cancelled || generationRef.current !== gen) return;

          const rawFresh: HNItem[] = [];
          for (let i = 0; i < results.length; i++) {
            const result = results[i];
            if (result.status === 'fulfilled') {
              const item = result.value;
              if (item !== null && !loadedIdsRef.current.has(item.id)) {
                loadedIdsRef.current.add(item.id);
                rawFresh.push(item);
              }
            } else if (!controller.signal.aborted) {
              const failedId = waveIds[i];
              if (!loadedIdsRef.current.has(failedId)) {
                retryIds.push(failedId);
              }
            }
          }

          if (rawFresh.length > 0) {
            const fresh = await Promise.all(
              rawFresh.map(item => attachShotAsync(item, shotByIdRef.current))
            );
            if (cancelled || generationRef.current !== gen) return;
            const next = [...apiStoriesRef.current, ...fresh];
            apiStoriesRef.current = next;
            setApiStories(next);
          }
        }

        // Single retry pass for transient failures (no infinite retry loop).
        const pendingRetries = retryIds.filter(
          id => !loadedIdsRef.current.has(id)
        );
        for (let offset = 0; offset < pendingRetries.length; offset += WAVE_SIZE) {
          if (cancelled || generationRef.current !== gen) return;
          const waveIds = pendingRetries
            .slice(offset, offset + WAVE_SIZE)
            .filter(id => !loadedIdsRef.current.has(id));
          if (waveIds.length === 0) continue;

          const results = await Promise.allSettled(
            waveIds.map(id => getItem(id, controller.signal))
          );
          if (cancelled || generationRef.current !== gen) return;

          const fresh: HNItem[] = [];
          for (const result of results) {
            if (result.status === 'fulfilled') {
              const item = result.value;
              if (item !== null && !loadedIdsRef.current.has(item.id)) {
                loadedIdsRef.current.add(item.id);
                fresh.push(await attachShotAsync(item, shotByIdRef.current));
              }
            }
          }

          if (fresh.length > 0) {
            const next = [...apiStoriesRef.current, ...fresh];
            apiStoriesRef.current = next;
            setApiStories(next);
          }
        }
      } finally {
        if (!cancelled && generationRef.current === gen) {
          setPreloading(false);
        }
      }
    }

    const timerId = window.setTimeout(() => {
      if (!cancelled && generationRef.current === gen) {
        void preloadRemaining();
      }
    }, PRELOAD_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      controller.abort();
    };
  }, [feed, initialReady, reloadKey]);

  // Load more stories from the HN API. Referentially stable by design; all
  // mutable inputs are read from refs.
  const loadMoreFromApi = useCallback(async () => {
    if (!initialReadyRef.current || loadingMoreRef.current) return;

    const nextIds = remainingIdsRef.current.slice(0, BATCH_SIZE);
    if (nextIds.length === 0) return;

    const gen = generationRef.current;

    // Remove the batch up front so concurrent triggers cannot re-request it.
    // Transient fetch errors are put back so they remain recoverable, while
    // deleted, dead or non-story items stay consumed.
    const rest = remainingIdsRef.current.slice(nextIds.length);
    remainingIdsRef.current = rest;
    loadingMoreRef.current = true;
    setRemainingIds(rest);
    setLoadingMore(true);

    try {
      const results = await Promise.allSettled(nextIds.map(id => getItem(id)));
      if (generationRef.current !== gen) return;

      const validItems: HNItem[] = [];
      const failedIds: number[] = [];

      for (let i = 0; i < results.length; i++) {
        const result = results[i];
        if (result.status === 'fulfilled') {
          if (result.value !== null) {
            validItems.push(await attachShotAsync(result.value, shotByIdRef.current));
          }
        } else {
          console.error(`Error fetching item ${nextIds[i]}:`, result.reason);
          failedIds.push(nextIds[i]);
        }
      }

      if (failedIds.length > 0) {
        const recoverable = failedIds.filter(id => !loadedIdsRef.current.has(id));
        if (recoverable.length > 0) {
          const restored = [...recoverable, ...remainingIdsRef.current];
          remainingIdsRef.current = restored;
          setRemainingIds(restored);
        }
      }

      const fresh = validItems.filter(item => !loadedIdsRef.current.has(item.id));
      for (const item of fresh) loadedIdsRef.current.add(item.id);

      if (fresh.length > 0) {
        const next = [...apiStoriesRef.current, ...fresh];
        apiStoriesRef.current = next;
        setApiStories(next);
      }
    } catch (err) {
      if (generationRef.current !== gen) return;
      console.error('Failed to load more stories:', err);
      const recoverable = nextIds.filter(id => !loadedIdsRef.current.has(id));
      if (recoverable.length > 0) {
        const restored = [...recoverable, ...remainingIdsRef.current];
        remainingIdsRef.current = restored;
        setRemainingIds(restored);
      }
    } finally {
      if (generationRef.current === gen) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, []);

  const handleRetry = useCallback(() => {
    feedCache.delete(feed);
    generationRef.current += 1;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setPreloading(false);
    setReloadKey(key => key + 1);
  }, [feed]);

  // Feed JSON snapshots are republished whenever a capture completes, so
  // re-read the active feed periodically. Without this, screenshots finished
  // after page load never appear until a manual reload. Cheap: edge-cached for 60s.
  useEffect(() => {
    if (loading) return;
    let cancelled = false;
    const jsonUrl = feedJsonUrl(feed);

    const id = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(jsonUrl, { cache: 'no-cache' });
        if (!res.ok) return;
        const fresh = await res.json();
        if (cancelled || !Array.isArray(fresh) || fresh.length === 0) return;

        const uniqueFresh = dedupeById(fresh as HNItem[]);
        if (uniqueFresh.length === 0) return;

        let hasNewIds = false;
        for (const story of uniqueFresh) {
          if (!loadedIdsRef.current.has(story.id)) {
            loadedIdsRef.current.add(story.id);
            hasNewIds = true;
          }
        }
        if (hasNewIds) {
          const filteredRemaining = remainingIdsRef.current.filter(
            storyId => !loadedIdsRef.current.has(storyId)
          );
          if (filteredRemaining.length !== remainingIdsRef.current.length) {
            remainingIdsRef.current = filteredRemaining;
            setRemainingIds(filteredRemaining);
          }
        }

        const freshIds = new Set(uniqueFresh.map(story => story.id));
        const filteredApi = apiStoriesRef.current.filter(story => !freshIds.has(story.id));
        if (filteredApi.length !== apiStoriesRef.current.length) {
          apiStoriesRef.current = filteredApi;
          setApiStories(filteredApi);
        }

        const prevCached = feedCache.get(feed);
        feedCache.set(feed, {
          r2Stories: uniqueFresh,
          remainingIds: remainingIdsRef.current,
          preloadTotal: prevCached?.preloadTotal ?? uniqueFresh.length,
          shotById: shotByIdRef.current,
        });

        setR2Stories(prev => (sameStoryList(prev, uniqueFresh) ? prev : uniqueFresh));
      } catch {
        // Transient; the next tick will retry.
      }
    }, 300_000);

    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [feed, loading]);

  if (loading) {
    return (
      <div className={styles.container}>
        <div className={styles.loading} role="status" aria-live="polite">
          {LOADING_LABELS[feed]}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={styles.container}>
        <div className={styles.message} role="alert">
          <p className={styles.messageText}>{error}</p>
          <button type="button" className={styles.retryBtn} onClick={handleRetry}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (r2Stories.length === 0 && apiStories.length === 0) {
    return (
      <div className={styles.container}>
        <div className={styles.message}>
          <p className={styles.messageText}>No stories right now. Check back shortly.</p>
          <button type="button" className={styles.retryBtn} onClick={handleRetry}>
            Reload
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <StoryList
        r2Stories={r2Stories}
        apiStories={apiStories}
        onLoadMore={loadMoreFromApi}
        loadingMore={loadingMore}
        hasMore={initialReady && remainingIds.length > 0}
        totalAvailable={preloadTotal}
        preloading={preloading}
      />
    </div>
  );
}
