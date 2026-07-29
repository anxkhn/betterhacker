"use client";

import { useState, useEffect, useCallback, useRef } from "react";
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
const LOAD_MORE_THRESHOLD = 75; // Load more when past this many items

export default function StoryList({
  r2Stories,
  apiStories,
  onLoadMore,
  loadingMore,
  hasMore
}: StoryListProps) {
  const allItems = [...r2Stories, ...apiStories];
  const [visibleCount, setVisibleCount] = useState(BATCH_SIZE);

  const loadTriggerRef = useRef<HTMLDivElement>(null);
  const inView = useIntersectionObserver(loadTriggerRef, {
    rootMargin: "600px",
  });

  // Show more items when scroll trigger is visible
  useEffect(() => {
    if (inView && visibleCount < allItems.length) {
      setVisibleCount(prev => Math.min(prev + BATCH_SIZE, allItems.length));
    }
  }, [inView, visibleCount, allItems.length]);

  // Load from API when approaching end of R2 stories
  useEffect(() => {
    if (inView && visibleCount >= r2Stories.length - 10 && hasMore && !loadingMore) {
      onLoadMore();
    }
  }, [inView, visibleCount, r2Stories.length, hasMore, loadingMore, onLoadMore]);

  // Update visible count when new items arrive
  useEffect(() => {
    if (allItems.length > visibleCount && inView) {
      setVisibleCount(prev => Math.min(prev + BATCH_SIZE, allItems.length));
    }
  }, [allItems.length, visibleCount, inView]);

  const visibleItems = allItems.slice(0, visibleCount);

  return (
    <>
      <div className={styles.list}>
        {visibleItems.map((item, index) => (
          <NewsItem
            key={`${item.id}-${index}`}
            id={item.id.toString()}
            rank={index + 1}
            title={item.title}
            url={item.url || `#`}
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
        {loadingMore && (
          <div className={styles.loadingSpinner}>Loading more stories...</div>
        )}
        {!loadingMore && hasMore && visibleCount >= allItems.length && (
          <div className={styles.loadingSpinner}>Loading...</div>
        )}
      </div>
    </>
  );
}
