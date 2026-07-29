"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import styles from "./page.module.css";
import { HNItem, getTopStoryIds, getItem } from "@/hn-api";
import { R2_STORIES_JSON_URL } from "@/config";
import { usePrefetchImages } from "@/hooks/usePrefetchImages";
import StoryList from "@/components/StoryList";

export default function Home() {
  const [r2Stories, setR2Stories] = useState<HNItem[]>([]);
  const [apiStories, setApiStories] = useState<HNItem[]>([]);
  const [allStoryIds, setAllStoryIds] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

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
    async function loadInitial() {
      let stories: HNItem[] = [];

      try {
        // Try R2 JSON first (fast CDN)
        const res = await fetch(R2_STORIES_JSON_URL, {
          cache: 'no-store'
        });
        if (res.ok) {
          stories = await res.json();
        }
      } catch (error) {
        console.log('R2 JSON not available, will use HN API');
      }

      // Fallback to HN API if R2 failed or returned empty
      if (stories.length === 0) {
        const { getTopStories } = await import('@/hn-api');
        stories = await getTopStories(100);
      }

      setR2Stories(stories);

      // Get all story IDs for infinite scroll
      try {
        const ids = await getTopStoryIds();
        setAllStoryIds(ids);
      } catch (error) {
        console.error('Failed to load story IDs:', error);
      }

      setLoading(false);
    }

    loadInitial();
  }, []);

  // Load more stories from HN API (after R2's 100)
  const loadMoreFromApi = useCallback(async () => {
    if (loadingMore) return;

    const totalLoaded = r2Stories.length + apiStories.length;
    if (totalLoaded >= allStoryIds.length) return;

    setLoadingMore(true);

    try {
      // Get next batch of 30 IDs
      const nextIds = allStoryIds.slice(totalLoaded, totalLoaded + 30);
      const promises = nextIds.map(id => getItem(id));
      const results = await Promise.all(promises);
      const validItems = results.filter((item): item is HNItem => item !== null);

      setApiStories(prev => [...prev, ...validItems]);
    } catch (error) {
      console.error('Failed to load more stories:', error);
    } finally {
      setLoadingMore(false);
    }
  }, [allStoryIds, r2Stories.length, apiStories.length, loadingMore]);

  if (loading) {
    return (
      <div className={styles.container}>
        <div className={styles.loading}>Loading top stories...</div>
      </div>
    );
  }

  const allItems = [...r2Stories, ...apiStories];

  return (
    <div className={styles.container}>
      <StoryList
        r2Stories={r2Stories}
        apiStories={apiStories}
        onLoadMore={loadMoreFromApi}
        loadingMore={loadingMore}
        hasMore={r2Stories.length + apiStories.length < allStoryIds.length}
      />
    </div>
  );
}
