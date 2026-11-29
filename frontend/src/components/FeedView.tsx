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
import { R2_STORIES_JSON_URL } from "@/config";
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

function attachShot(item: HNItem, shotById: Map<number, string>): HNItem {
  const shot = shotById.get(item.id);
  return shot ? { ...item, shot } : item;
}

export default function FeedView({ feed = 'top' }: { feed?: HNFeedType }) {
  const [r2Stories, setR2Stories] = useState<HNItem[]>([]);
  const [apiStories, setApiStories] = useState<HNItem[]>([]);
  // Ids from the live feed ranking that we have not requested yet.
  // For the top feed, stories.json is an older, capped snapshot rather than a
  // prefix of this ranking, so ids already covered by it are removed up front
  // instead of being skipped by offset.
  const [remainingIds, setRemainingIds] = useState<number[]>([]);
  const [preloadTotal, setPreloadTotal] = useState(0);
  const [preloading, setPreloading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Mirrors of the values loadMoreFromApi needs. Kept in refs so the callback
  // keeps a stable identity: it is a dependency of an effect in StoryList that
  // calls it, and a fresh identity per batch would make that effect re-fire and
  // walk the whole ranking without any user scrolling.
  const loadingMoreRef = useRef(false);
  const apiStoriesRef = useRef<HNItem[]>([]);
  const loadedIdsRef = useRef<Set<number>>(new Set());
  const remainingIdsRef = useRef<number[]>([]);
  const shotByIdRef = useRef<Map<number, string>>(new Map());
  const generationRef = useRef(0);

  // Initial load from R2 / HN API
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    generationRef.current += 1;
    loadingMoreRef.current = false;

    async function loadInitial() {
      setLoadingMore(false);
      setLoading(true);
      setError(null);

      // stories.json and the feed ranking are independent, so request them
      // concurrently rather than one after the other.
      const [r2Result, idsResult] = await Promise.allSettled([
        fetch(R2_STORIES_JSON_URL, {
          cache: 'no-store',
          signal: controller.signal,
        }).then(res => {
          if (!res.ok) throw new Error(`stories.json responded ${res.status}`);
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

      if (feed === 'top') {
        shotByIdRef.current = new Map();

        let stories: HNItem[] = [];
        let r2Failed = true;
        if (r2Result.status === 'fulfilled' && Array.isArray(r2Result.value)) {
          stories = r2Result.value;
          r2Failed = false;
        } else {
          console.log('R2 JSON not available, will use HN API');
        }

        // Fallback to the HN API if R2 failed or returned empty. Only await the
        // first batch so initial paint stays fast; the background preloader
        // hydrates the remaining ranking afterwards.
        let usedHnFallback = false;
        if (stories.length === 0 && ids.length > 0) {
          try {
            stories = await getStoriesFromIds(
              ids.slice(0, BATCH_SIZE),
              controller.signal
            );
            usedHnFallback = stories.length > 0;
          } catch (err) {
            if (!controller.signal.aborted) {
              apiFailed = true;
              console.error('Failed to load stories from HN API:', err);
            }
          }
          if (cancelled) return;
        }

        if (!r2Failed && stories.length > 0) {
          initClarity();
          const isAzure =
            R2_STORIES_JSON_URL.includes('blob.core.windows.net') ||
            R2_STORIES_JSON_URL.includes('azure');
          clarityTag('feed_source', isAzure ? 'azure' : 'r2');
          clarityTag('feed_type', feed);
        } else if (usedHnFallback) {
          initClarity();
          clarityTag('feed_source', 'hn_api_fallback');
          clarityTag('feed_type', feed);
        }

        const uniqueStories = dedupeById(stories);
        const loadedIds = new Set(uniqueStories.map(s => s.id));
        const pending = ids.filter(id => !loadedIds.has(id));

        loadedIdsRef.current = loadedIds;
        apiStoriesRef.current = [];
        remainingIdsRef.current = pending;

        setR2Stories(uniqueStories);
        setApiStories([]);
        setRemainingIds(pending);
        setPreloadTotal(ids.length > 0 ? ids.length : uniqueStories.length);
        setPreloading(pending.length > 0);
        if (uniqueStories.length === 0 && r2Failed && apiFailed) {
          setError('Could not reach the story feed or the Hacker News API.');
        }
        setLoading(false);
        return;
      }

      // Non-top feeds ('new', 'best', 'ask', 'show', 'jobs'):
      // Reuse any screenshots already captured in stories.json by story ID.
      const shotById =
        r2Result.status === 'fulfilled'
          ? buildShotMap(r2Result.value)
          : new Map<number, string>();
      shotByIdRef.current = shotById;

      let stories: HNItem[] = [];
      if (ids.length > 0) {
        try {
          const initial = await getStoriesFromIds(
            ids.slice(0, BATCH_SIZE),
            controller.signal
          );
          stories = initial.map(item => attachShot(item, shotById));
        } catch (err) {
          if (!controller.signal.aborted) {
            apiFailed = true;
            console.error('Failed to load stories from HN API:', err);
          }
        }
        if (cancelled) return;
      }

      if (stories.length > 0) {
        initClarity();
        clarityTag('feed_type', feed);
      }

      const uniqueStories = dedupeById(stories);
      const loadedIds = new Set(uniqueStories.map(s => s.id));
      const pending = ids.slice(BATCH_SIZE).filter(id => !loadedIds.has(id));

      loadedIdsRef.current = loadedIds;
      apiStoriesRef.current = [];
      remainingIdsRef.current = pending;

      setR2Stories(uniqueStories);
      setApiStories([]);
      setRemainingIds(pending);
      setPreloadTotal(ids.length > 0 ? ids.length : uniqueStories.length);
      setPreloading(pending.length > 0);
      if (uniqueStories.length === 0 && apiFailed) {
        setError('Could not reach the story feed or the Hacker News API.');
      }
      setLoading(false);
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
    if (loading || remainingIdsRef.current.length === 0) return;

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

          const fresh: HNItem[] = [];
          for (let i = 0; i < results.length; i++) {
            const result = results[i];
            if (result.status === 'fulfilled') {
              const item = result.value;
              if (item !== null && !loadedIdsRef.current.has(item.id)) {
                loadedIdsRef.current.add(item.id);
                fresh.push(attachShot(item, shotByIdRef.current));
              }
            } else if (!controller.signal.aborted) {
              const failedId = waveIds[i];
              if (!loadedIdsRef.current.has(failedId)) {
                retryIds.push(failedId);
              }
            }
          }

          if (fresh.length > 0) {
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
                fresh.push(attachShot(item, shotByIdRef.current));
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
  }, [feed, loading, reloadKey]);

  // Load more stories from the HN API. Referentially stable by design; all
  // mutable inputs are read from refs.
  const loadMoreFromApi = useCallback(async () => {
    if (loadingMoreRef.current) return;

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
            validItems.push(attachShot(result.value, shotByIdRef.current));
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
    generationRef.current += 1;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setPreloading(false);
    setReloadKey(key => key + 1);
  }, []);

  // stories.json is republished whenever a capture completes, so re-read it
  // periodically on the top feed. Without this, screenshots finished after
  // page load never appear until a manual reload. Cheap: edge-cached for 60s.
  useEffect(() => {
    if (loading || feed !== 'top') return;
    let cancelled = false;

    const id = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(R2_STORIES_JSON_URL, { cache: 'no-store' });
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

        setR2Stories(prev => {
          let changed = prev.length !== uniqueFresh.length;
          if (!changed) {
            for (const [index, story] of uniqueFresh.entries()) {
              const old = prev[index];
              if (!old || old.id !== story.id || old.shot !== story.shot ||
                  old.points !== story.points || old.comments_count !== story.comments_count ||
                  old.title !== story.title || old.time_ago !== story.time_ago) {
                changed = true;
                break;
              }
            }
          }
          return changed ? uniqueFresh : prev;
        });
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
        hasMore={remainingIds.length > 0}
        totalAvailable={preloadTotal}
        preloading={preloading}
      />
    </div>
  );
}
