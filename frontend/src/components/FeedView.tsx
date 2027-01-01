"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { getFeedStoryIds, getStoriesFromIds, type HNFeedType, type HNItem } from '@/hn-api';
import { feedJsonUrl } from '@/config';
import { shotKeyForUrl } from '@/shot-key';
import { clarityTag, initClarity } from '@/lib/clarity';
import StoryList from './StoryList';
import styles from '../app/page.module.css';

const BATCH_SIZE = 30;
const LOADING_LABELS = {
  top: 'Loading top stories...', new: 'Loading new stories...', best: 'Loading best stories...',
  ask: 'Loading Ask HN...', show: 'Loading Show HN...', jobs: 'Loading jobs...',
};

interface FeedPage {
  items: HNItem[];
  remaining: number[];
  rankedAt: number;
}

const cache = new Map<HNFeedType, FeedPage>();

function merge(items: HNItem[], extra: HNItem[], ids: number[], rankedAt: number): FeedPage {
  const byId = new Map<number, HNItem>();
  for (const item of [...items, ...extra]) {
    if (Number.isSafeInteger(item?.id) && !byId.has(item.id)) byId.set(item.id, item);
  }
  return { items: [...byId.values()], remaining: ids.filter(id => !byId.has(id)), rankedAt };
}

async function snapshot(feed: HNFeedType, signal: AbortSignal): Promise<HNItem[]> {
  // Ask the browser to revalidate its cached response with the CDN's ETag.
  const res = await fetch(feedJsonUrl(feed), { cache: 'no-cache', signal });
  if (!res.ok) throw new Error(`Feed returned ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('Invalid feed');
  return data.filter(item => Number.isSafeInteger(item?.id));
}

/** Stories from the HN API have no screenshot key. The key depends only on the URL, so derive it. */
async function loadBatch(ids: number[], signal: AbortSignal) {
  const { items, failedIds } = await getStoriesFromIds(ids, signal);
  return {
    items: await Promise.all(items.map(async item => item.url ? { ...item, shot: await shotKeyForUrl(item.url) } : item)),
    failedIds,
  };
}

export default function FeedView({ feed = 'top' }: { feed?: HNFeedType }) {
  const [page, setPage] = useState(() => cache.get(feed));
  const [incoming, setIncoming] = useState<HNItem[]>([]);
  const [ready, setReady] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const more = useRef<AbortController | null>(null);

  const save = useCallback((next: FeedPage) => {
    cache.set(feed, next);
    setPage(next);
  }, [feed]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const cached = cache.get(feed);

    async function initial() {
      const [published, ranking] = await Promise.allSettled([
        snapshot(feed, signal), getFeedStoryIds(feed, signal),
      ]);
      if (signal.aborted) return;
      let ids = ranking.status === 'fulfilled' ? ranking.value : cached?.remaining ?? [];
      let stories = published.status === 'fulfilled' ? published.value : [];
      const fallback = !stories.length;
      if (fallback && !cached?.items.length && ids.length) {
        const first = await loadBatch(ids.slice(0, BATCH_SIZE), signal);
        stories = first.items;
        ids = [...ids.slice(BATCH_SIZE), ...first.failedIds];
        if (signal.aborted) return;
      }
      const ranked = new Set(ids);
      const refreshTail = !fallback && ranking.status === 'fulfilled' && cached && Date.now() - cached.rankedAt > 300_000;
      const retained = refreshTail ? [] : cached?.items.filter(item => fallback || ranking.status === 'rejected' || ranked.has(item.id)) ?? [];
      const next = merge(stories, retained, ids, refreshTail || !cached ? Date.now() : cached.rankedAt);
      if (next.items.length) {
        initClarity();
        const url = feedJsonUrl(feed);
        const azure = url.startsWith('/') || url.includes('blob.core.windows.net') || url.includes('azure');
        clarityTag('feed_source', fallback ? 'hn_api_fallback' : azure ? 'azure' : 'r2');
        clarityTag('feed_type', feed);
        save(next);
      }
      setFailed(!next.items.length && (published.status === 'rejected' || ids.length > 0));
      setReady(true);
    }

    void initial();
    return () => {
      controller.abort();
      more.current?.abort();
      more.current = null;
      setLoadingMore(false);
    };
  }, [feed, reload, save]);

  const loadMore = useCallback(async (all = false) => {
    if (more.current) return;
    const controller = new AbortController();
    more.current = controller;
    setLoadingMore(true);
    setFailed(false);
    try {
      do {
        const ids = cache.get(feed)?.remaining.slice(0, BATCH_SIZE) ?? [];
        if (!ids.length) break;
        const { items, failedIds } = await loadBatch(ids, controller.signal);
        const current = cache.get(feed);
        if (controller.signal.aborted || !current) return;
        const consumed = new Set(ids);
        const remaining = current.remaining.filter(id => !consumed.has(id));
        save(merge(current.items, items, [...remaining, ...failedIds], current.rankedAt));
        if (failedIds.length && (!items.length || !remaining.length)) {
          setFailed(true);
          break;
        }
      } while (all);
    } finally {
      if (more.current === controller) {
        more.current = null;
        setLoadingMore(false);
      }
    }
  }, [feed, save]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    let refreshing = false;
    async function refresh() {
      if (document.hidden || refreshing) return;
      refreshing = true;
      try {
        const fresh = await snapshot(feed, controller.signal);
        if (controller.signal.aborted || !fresh.length) return;
        const current = cache.get(feed);
        if (!current?.items.length) {
          save(merge(fresh, [], [], Date.now()));
          setFailed(false);
          return;
        }
        // Keep the reader's position until they choose to apply a new ranking.
        const byId = new Map(fresh.map(item => [item.id, item]));
        const items = current.items.map(item => byId.get(item.id) ?? item);
        const loaded = new Set(items.map(item => item.id));
        setIncoming(fresh.some(item => !loaded.has(item.id)) ? fresh : []);
        if (JSON.stringify(items) !== JSON.stringify(current.items)) save({ ...current, items });
      } catch {
        // Retain the last usable snapshot during a CDN outage.
      } finally {
        refreshing = false;
      }
    }
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [feed, ready, save]);

  if (!page?.items.length) {
    if (!ready) return <div className={styles.loading} role="status">{LOADING_LABELS[feed]}</div>;
    return (
      <div className={styles.message} role="status">
        <p className={styles.messageText}>{failed ? 'Could not load stories.' : 'No stories right now.'}</p>
        <button type="button" className={styles.retryBtn} onClick={() => {
          setReady(false);
          setReload(value => value + 1);
        }}>Retry</button>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      <StoryList
        allItems={page.items}
        onLoadMore={loadMore}
        onLoadAll={() => void loadMore(true)}
        loadingMore={loadingMore}
        hasMore={ready && !failed && page.remaining.length > 0}
        onShowNew={incoming.length ? () => {
          setReady(false);
          setIncoming([]);
          setReload(value => value + 1);
        } : undefined}
      />
      {failed && <button type="button" className={styles.retryBtn} onClick={() => void loadMore()}>Retry loading more</button>}
    </div>
  );
}
