"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useIntersectionObserver } from "../hooks/useIntersectionObserver";
import NewsItem from "./NewsItem";
import { HNItem } from "../hn-api";
import styles from "../app/page.module.css";

interface StoryListProps {
  allItems: HNItem[];
}

const BATCH_SIZE = 30;

export default function StoryList({ allItems }: StoryListProps) {
  const [items, setItems] = useState<HNItem[]>(allItems.slice(0, BATCH_SIZE));
  const [loadedCount, setLoadedCount] = useState(BATCH_SIZE);
  const [loading, setLoading] = useState(false);
  
  const ref = useRef<HTMLDivElement>(null);
  const inView = useIntersectionObserver(ref, {
    rootMargin: "400px",
  });

  const loadMore = useCallback(() => {
    if (loading || loadedCount >= allItems.length) return;

    setLoading(true);
    
    const nextBatch = allItems.slice(loadedCount, loadedCount + BATCH_SIZE);
    
    setItems((prev) => [...prev, ...nextBatch]);
    setLoadedCount((prev) => prev + nextBatch.length);
    setLoading(false);
    
  }, [allItems, loadedCount, loading]);

  useEffect(() => {
    if (inView) {
      loadMore();
    }
  }, [inView, loadMore]);

  return (
    <>
      <div className={styles.list}>
        {items.map((item, index) => (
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
          />
        ))}
      </div>

      <div ref={ref} className={styles.loadMore}>
        {loadedCount < allItems.length && (
           <div className={styles.loadingSpinner}>Loading more...</div>
        )}
      </div>
    </>
  );
}
