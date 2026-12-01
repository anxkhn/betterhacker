"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import StoryList from '@/components/StoryList';
import { getPastStories, type HNItem } from '@/hn-api';
import { clarityEvent, initClarity } from '@/lib/clarity';
import styles from './page.module.css';

const HN_LAUNCH_DAY = '2007-02-19';
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMPTY_R2: HNItem[] = [];

function formatUtcDay(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftUtcDay(day: string, deltaDays: number): string {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ms)) return day;
  return formatUtcDay(new Date(ms + deltaDays * 86400_000));
}

function shiftUtcYears(day: string, deltaYears: number): string {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ms)) return day;
  const d = new Date(ms);
  const origMonth = d.getUTCMonth();
  d.setUTCFullYear(d.getUTCFullYear() + deltaYears);
  if (d.getUTCMonth() !== origMonth) {
    d.setUTCDate(0);
  }
  return formatUtcDay(d);
}

function clampDay(day: string, today: string): string {
  if (!ISO_DAY_RE.test(day)) {
    return shiftUtcDay(today, -1);
  }
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ms) || formatUtcDay(new Date(ms)) !== day) {
    return shiftUtcDay(today, -1);
  }
  if (day < HN_LAUNCH_DAY) return HN_LAUNCH_DAY;
  if (day > today) return today;
  return day;
}

export default function PastView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const today = formatUtcDay(new Date());
  const yesterday = shiftUtcDay(today, -1);
  const rawDay = searchParams.get('day');
  const day = rawDay ? clampDay(rawDay, today) : yesterday;

  const [stories, setStories] = useState<HNItem[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadingMoreRef = useRef(false);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const activeDayRef = useRef(day);

  useEffect(() => {
    initClarity();
    clarityEvent('past_page_view');
  }, []);

  useEffect(() => {
    activeDayRef.current = day;
    loadMoreAbortRef.current?.abort();
    loadMoreAbortRef.current = null;
    loadingMoreRef.current = false;
    let cancelled = false;
    const controller = new AbortController();

    async function loadInitial() {
      setLoadingMore(false);
      setLoading(true);
      setError(null);
      setStories([]);
      setPage(0);
      setHasMore(false);
      try {
        const res = await getPastStories(day, 0, controller.signal);
        if (cancelled) return;
        setStories(res.items);
        setHasMore(res.hasMore);
        setPage(0);
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        console.error('Failed to load past stories:', err);
        setError('Could not load stories for this date from the HN archive.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadInitial();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [day]);

  const navigateDay = useCallback(
    (nextDay: string) => {
      const clamped = clampDay(nextDay, today);
      if (clamped === day) return;
      clarityEvent('past_day_change');
      router.push(`/past/?day=${clamped}`);
    },
    [day, router, today]
  );

  const handleLoadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    const targetDay = activeDayRef.current;
    const nextPage = page + 1;
    try {
      const res = await getPastStories(targetDay, nextPage, controller.signal);
      if (activeDayRef.current !== targetDay || controller.signal.aborted) return;
      setStories((prev) => {
        const seen = new Set(prev.map((s) => s.id));
        const additions = res.items.filter((s) => !seen.has(s.id));
        return [...prev, ...additions];
      });
      setPage(nextPage);
      setHasMore(res.hasMore);
    } catch (err) {
      if (!controller.signal.aborted) {
        console.error('Failed to load more past stories:', err);
        setHasMore(false);
      }
    } finally {
      if (activeDayRef.current === targetDay) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [hasMore, page]);

  const prevDay = shiftUtcDay(day, -1);
  const nextDay = shiftUtcDay(day, 1);
  const canGoPrev = day > HN_LAUNCH_DAY;
  const canGoNext = day < today;

  return (
    <div className={styles.page} data-clarity-unmask="true">
      <div className={styles.toolbar}>
        <div className={styles.titleBlock}>
          <Calendar size={16} className={styles.icon} aria-hidden="true" />
          <h1 className={styles.heading}>PAST · {day}</h1>
        </div>

        <div className={styles.controls}>
          <button
            type="button"
            className={styles.navBtn}
            disabled={!canGoPrev}
            onClick={() => navigateDay(prevDay)}
            aria-label={`Previous day (${prevDay})`}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>PREV</span>
          </button>

          <input
            type="date"
            value={day}
            min={HN_LAUNCH_DAY}
            max={today}
            aria-label="Choose archive date"
            className={styles.dateInput}
            onChange={(e) => {
              if (e.target.value) navigateDay(e.target.value);
            }}
          />

          <button
            type="button"
            className={styles.navBtn}
            disabled={!canGoNext}
            onClick={() => navigateDay(nextDay)}
            aria-label={`Next day (${nextDay})`}
          >
            <span>NEXT</span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>

        <div className={styles.presets}>
          {(
            [
              { label: 'Yesterday', target: yesterday },
              { label: '7d ago', target: shiftUtcDay(today, -7) },
              { label: '1y ago', target: shiftUtcYears(today, -1) },
              { label: '5y ago', target: shiftUtcYears(today, -5) },
            ] as const
          ).map(({ label, target }) => {
            const active = day === target;
            return (
              <button
                key={label}
                type="button"
                className={styles.presetBtn}
                data-active={active ? 'true' : undefined}
                aria-pressed={active}
                onClick={() => navigateDay(target)}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <div className={styles.status} role="status" aria-live="polite">
          Loading top stories from {day}...
        </div>
      ) : error ? (
        <div className={styles.status} role="alert">
          {error}
        </div>
      ) : stories.length === 0 ? (
        <div className={styles.status}>
          No stories found for {day}. Try another date.
        </div>
      ) : (
        <StoryList
          r2Stories={EMPTY_R2}
          apiStories={stories}
          onLoadMore={handleLoadMore}
          loadingMore={loadingMore}
          hasMore={hasMore}
        />
      )}
    </div>
  );
}
