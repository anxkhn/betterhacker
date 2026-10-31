"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import styles from "./page.module.css";
import { HNItem, getTopStoryIds, getItem, getStoriesFromIds } from "@/hn-api";
import { R2_STORIES_JSON_URL } from "@/config";
import { usePrefetchImages } from "@/hooks/usePrefetchImages";
import StoryList from "@/components/StoryList";

const FALLBACK_COUNT = 100;
const BATCH_SIZE = 30;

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

export default function Home() {
  const [r2Stories, setR2Stories] = useState<HNItem[]>([]);
  const [apiStories, setApiStories] = useState<HNItem[]>([]);
  // Ids from the live topstories ranking that we have not requested yet.
  // stories.json is an older, capped snapshot rather than a prefix of this
  // ranking, so ids already covered by it are removed up front instead of
  // being skipped by offset.
  const [remainingIds, setRemainingIds] = useState<number[]>([]);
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

  // Prefetch the first 50 screenshots. Images are content-addressed by URL
  // hash, so we prefetch the keys the Worker published rather than deriving
  // paths from story ids. Memoized to keep the array reference stable,
  // otherwise the prefetch effect restarts on every render.
  const shotKeys = useMemo(
    () => r2Stories.map(s => s.shot).filter((k): k is string => !!k),
    [r2Stories]
  );
  usePrefetchImages(shotKeys, 50);

  // Initial load from R2 (with fallback to HN API)
  useEffect(() => {
    let cancelled = false;

    async function loadInitial() {
      setLoading(true);
      setError(null);

      // stories.json and the topstories ranking are independent, so request
      // them concurrently rather than one after the other.
      const [r2Result, idsResult] = await Promise.allSettled([
        fetch(R2_STORIES_JSON_URL, { cache: 'no-store' }).then(res => {
          if (!res.ok) throw new Error(`stories.json responded ${res.status}`);
          return res.json();
        }),
        getTopStoryIds(),
      ]);
      if (cancelled) return;

      let stories: HNItem[] = [];
      let r2Failed = true;
      if (r2Result.status === 'fulfilled' && Array.isArray(r2Result.value)) {
        stories = r2Result.value;
        r2Failed = false;
      } else {
        console.log('R2 JSON not available, will use HN API');
      }

      let ids: number[] = [];
      let apiFailed = false;
      if (idsResult.status === 'fulfilled') {
        ids = idsResult.value;
      } else {
        apiFailed = true;
        console.error('Failed to load story IDs:', idsResult.reason);
      }

      // Fallback to the HN API if R2 failed or returned empty. The ranking was
      // already fetched above, so hydrate straight from it instead of calling
      // getTopStories, which would request topstories.json a second time.
      if (stories.length === 0 && ids.length > 0) {
        try {
          stories = await getStoriesFromIds(ids.slice(0, FALLBACK_COUNT));
        } catch (err) {
          apiFailed = true;
          console.error('Failed to load stories from HN API:', err);
        }
        if (cancelled) return;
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
      if (uniqueStories.length === 0 && r2Failed && apiFailed) {
        setError('Could not reach the story feed or the Hacker News API.');
      }
      setLoading(false);
    }

    loadInitial();

    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  // Load more stories from the HN API. Referentially stable by design; all
  // mutable inputs are read from refs.
  const loadMoreFromApi = useCallback(async () => {
    if (loadingMoreRef.current) return;

    const nextIds = remainingIdsRef.current.slice(0, BATCH_SIZE);
    if (nextIds.length === 0) return;

    // Consume the batch up front. Ids that resolve to a dead, deleted or
    // non-story item never come back, and must not be retried forever.
    const rest = remainingIdsRef.current.slice(nextIds.length);
    remainingIdsRef.current = rest;
    loadingMoreRef.current = true;
    setRemainingIds(rest);
    setLoadingMore(true);

    try {
      const results = await Promise.all(nextIds.map(id => getItem(id)));
      const validItems = results.filter((item): item is HNItem => item !== null);
      const fresh = validItems.filter(item => !loadedIdsRef.current.has(item.id));
      for (const item of fresh) loadedIdsRef.current.add(item.id);

      if (fresh.length > 0) {
        const next = [...apiStoriesRef.current, ...fresh];
        apiStoriesRef.current = next;
        setApiStories(next);
      }
    } catch (err) {
      console.error('Failed to load more stories:', err);
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, []);

  const handleRetry = useCallback(() => {
    setReloadKey(key => key + 1);
  }, []);

  // stories.json is republished whenever a capture completes, so re-read it
  // periodically. Without this, screenshots finished after page load never
  // appear until a manual reload. Cheap: the object is edge-cached for 60s.
  useEffect(() => {
    if (loading) return;
    let cancelled = false;

    const id = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(R2_STORIES_JSON_URL, { cache: 'no-store' });
        if (!res.ok) return;
        const fresh = await res.json();
        if (cancelled || !Array.isArray(fresh) || fresh.length === 0) return;

        setR2Stories(prev => {
          let changed = prev.length !== fresh.length;
          for (const [index, story] of (fresh as HNItem[]).entries()) {
            const old = prev[index];
            if (!old || old.id !== story.id || old.shot !== story.shot ||
                old.points !== story.points || old.comments_count !== story.comments_count ||
                old.title !== story.title || old.time_ago !== story.time_ago) changed = true;
          }
          return changed ? dedupeById(fresh as HNItem[]) : prev;
        });
      } catch {
        // Transient; the next tick will retry.
      }
    }, 300_000);

    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [loading]);

  if (loading) {
    return (
      <div className={styles.container}>
        <div className={styles.loading} role="status" aria-live="polite">
          Loading top stories...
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
      />
    </div>
  );
}
