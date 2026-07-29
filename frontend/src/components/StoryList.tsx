"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { useIntersectionObserver } from "../hooks/useIntersectionObserver";
import NewsItem from "./NewsItem";
import { HNItem } from "../hn-api";
import styles from "../app/page.module.css";

interface StoryListProps {
  r2Stories: HNItem[];
  apiStories: HNItem[];
  onLoadMore: () => void;
  loadingMore: boolean;
  hasMore: boolean;
}

const BATCH_SIZE = 30;
const PREFETCH_MARGIN = 10; // Ask for more once this close to the end

export default function StoryList({
  r2Stories,
  apiStories,
  onLoadMore,
  loadingMore,
  hasMore
}: StoryListProps) {
  // stories.json is a snapshot and the live ranking shifts under it, so the two
  // sources can describe the same story. Merge on id.
  const allItems = useMemo(() => {
    const seen = new Set<number>();
    const merged: HNItem[] = [];
    for (const item of [...r2Stories, ...apiStories]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
    return merged;
  }, [r2Stories, apiStories]);
  const itemCount = allItems.length;

  const [visibleCount, setVisibleCount] = useState(BATCH_SIZE);

  const loadTriggerRef = useRef<HTMLDivElement>(null);
  const inView = useIntersectionObserver(loadTriggerRef, {
    rootMargin: "600px",
  });

  // Reveal another batch whenever the sentinel enters view, or whenever new
  // items arrive while it is already in view. Neither dependency is written by
  // this effect, so it cannot re-trigger itself.
  //
  // useIntersectionObserver exposes the observer as a plain boolean, so an
  // effect is the only place this transition can be observed. The bail-out
  // above plus Math.min keep it to a single settling render.
  useEffect(() => {
    if (!inView) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- bridging an external observer subscription
    setVisibleCount(prev => Math.min(prev + BATCH_SIZE, itemCount));
  }, [inView, itemCount]);

  // Fetch more from the API as the revealed window approaches the end of what
  // we hold.
  useEffect(() => {
    if (!inView || !hasMore || loadingMore) return;
    if (visibleCount < itemCount - PREFETCH_MARGIN) return;
    onLoadMore();
  }, [inView, visibleCount, itemCount, hasMore, loadingMore, onLoadMore]);

  const visibleItems = allItems.slice(0, visibleCount);
  const moreToCome = loadingMore || hasMore || visibleCount < itemCount;

  return (
    <>
      <div className={styles.list}>
        {visibleItems.map((item, index) => (
          <NewsItem
            key={item.id}
            id={item.id.toString()}
            rank={index + 1}
            title={item.title}
            url={item.url || `https://news.ycombinator.com/item?id=${item.id}`}
            domain={item.domain || 'news.ycombinator.com'}
            points={item.points || 0}
            user={item.user || 'unknown'}
            time={item.time_ago}
            comments={item.comments_count}
            shot={item.shot}
            shouldPreloadImage={index < 100} // Preload for R2 items
          />
        ))}
      </div>

      <div ref={loadTriggerRef} className={styles.loadMore}>
        <div className={styles.loadingSpinner} role="status" aria-live="polite">
          {moreToCome ? 'Loading more stories...' : "You've reached the end."}
        </div>
      </div>
    </>
  );
}
