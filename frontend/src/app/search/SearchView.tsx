"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Search, Triangle } from 'lucide-react';
import {
  type HNSubmission,
  formatDate,
  searchHN,
  timeAgo,
} from '@/hn-api';
import { useSettings } from '@/lib/settings';
import { clarityEvent, clarityTag, initClarity } from '@/lib/clarity';
import HNHtml from '@/components/HNHtml';
import styles from './page.module.css';

type SearchType = 'story' | 'comment' | 'ask_hn' | 'show_hn' | 'job' | 'all';
type SearchSort = 'relevance' | 'date';
type TimeRange = 'all' | '24h' | 'week' | 'month' | 'year';

function mergeUniqueHits(
  prev: HNSubmission[],
  next: HNSubmission[]
): HNSubmission[] {
  const seen = new Set(prev.map((entry) => entry.id));
  const merged = [...prev];
  for (const entry of next) {
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      merged.push(entry);
    }
  }
  return merged;
}

const TYPE_OPTIONS: readonly { value: SearchType; label: string; tags?: string }[] = [
  { value: 'story', label: 'Stories', tags: 'story' },
  { value: 'comment', label: 'Comments', tags: 'comment' },
  { value: 'ask_hn', label: 'Ask HN', tags: 'ask_hn' },
  { value: 'show_hn', label: 'Show HN', tags: 'show_hn' },
  { value: 'job', label: 'Jobs', tags: 'job' },
  { value: 'all', label: 'All' },
];

const RANGE_OPTIONS: readonly { value: TimeRange; label: string; seconds?: number }[] = [
  { value: 'all', label: 'All time' },
  { value: '24h', label: '24h', seconds: 86_400 },
  { value: 'week', label: 'Week', seconds: 86_400 * 7 },
  { value: 'month', label: 'Month', seconds: 86_400 * 30 },
  { value: 'year', label: 'Year', seconds: 86_400 * 365 },
];

const PAGE_SIZE = 25;

export default function SearchView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlQuery = (searchParams.get('q') ?? '').trim();
  const urlType = (searchParams.get('type') as SearchType) || 'story';
  const urlSort = (searchParams.get('sort') as SearchSort) || 'relevance';
  const urlRange = (searchParams.get('range') as TimeRange) || 'all';

  const settings = useSettings();
  const [input, setInput] = useState(urlQuery);
  const [syncedQuery, setSyncedQuery] = useState(urlQuery);
  if (syncedQuery !== urlQuery) {
    setSyncedQuery(urlQuery);
    setInput(urlQuery);
  }
  const [hits, setHits] = useState<HNSubmission[]>([]);
  const [nbHits, setNbHits] = useState(0);
  const [timeMs, setTimeMs] = useState(0);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    initClarity();
    clarityTag('page_type', 'search');
    clarityEvent('search_page_view');
  }, []);

  const updateParams = useCallback(
    (next: {
      q?: string;
      type?: SearchType;
      sort?: SearchSort;
      range?: TimeRange;
    }) => {
      const params = new URLSearchParams();
      const q = (next.q ?? urlQuery).trim();
      const type = next.type ?? urlType;
      const sort = next.sort ?? urlSort;
      const range = next.range ?? urlRange;
      if (q) params.set('q', q);
      if (type !== 'story') params.set('type', type);
      if (sort !== 'relevance') params.set('sort', sort);
      if (range !== 'all') params.set('range', range);
      const qs = params.toString();
      router.push(qs ? `/search?${qs}` : '/search');
    },
    [router, urlQuery, urlRange, urlSort, urlType]
  );

  const buildQueryOptions = useCallback(
    (targetPage: number) => {
      const typeOpt =
        TYPE_OPTIONS.find((t) => t.value === urlType) ?? TYPE_OPTIONS[0];
      const rangeOpt =
        RANGE_OPTIONS.find((r) => r.value === urlRange) ?? RANGE_OPTIONS[0];
      const numericFilters = rangeOpt.seconds
        ? `created_at_i>${Math.floor(Date.now() / 1000) - rangeOpt.seconds}`
        : undefined;
      return {
        query: urlQuery,
        tags: typeOpt.tags,
        sort: urlSort,
        numericFilters,
        page: targetPage,
        hitsPerPage: PAGE_SIZE,
      };
    },
    [urlQuery, urlRange, urlSort, urlType]
  );

  useEffect(() => {
    loadMoreAbortRef.current?.abort();
    if (!urlQuery) {
      document.title = 'Search · BetterHacker';
      return;
    }

    document.title = `${urlQuery} · Search · BetterHacker`;

    let cancelled = false;
    const controller = new AbortController();

    async function runSearch() {
      setLoading(true);
      setError(null);
      setHits([]);
      setHasMore(false);
      try {
        const res = await searchHN({
          ...buildQueryOptions(0),
          signal: controller.signal,
        });
        if (cancelled) return;
        setHits(res.hits);
        setNbHits(res.nbHits);
        setTimeMs(res.processingTimeMS);
        setPage(1);
        setHasMore(res.page + 1 < res.nbPages);
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        console.error('Search failed:', err);
        setError('Could not complete search right now.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void runSearch();

    return () => {
      cancelled = true;
      controller.abort();
      loadMoreAbortRef.current?.abort();
    };
  }, [buildQueryOptions, urlQuery]);

  const handleLoadMore = useCallback(async () => {
    if (loading || !hasMore || !urlQuery) return;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const res = await searchHN({
        ...buildQueryOptions(page),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setHits((prev) => mergeUniqueHits(prev, res.hits));
      setPage((p) => p + 1);
      setHasMore(res.page + 1 < res.nbPages);
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error('Failed to load more search results:', err);
      setError('Could not load more results.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [buildQueryOptions, hasMore, loading, page, urlQuery]);

  const extTarget = settings.openInNewTab ? '_blank' : undefined;
  const extRel = settings.openInNewTab ? 'noopener noreferrer' : undefined;

  return (
    <div className={styles.page} data-clarity-unmask="true">
      <div className={styles.topBar}>
        <Link href="/" className={styles.backLink}>
          <span aria-hidden="true">←</span>
          <span>BACK TO FEED</span>
        </Link>
      </div>

      <form
        className={styles.searchForm}
        onSubmit={(e) => {
          e.preventDefault();
          clarityEvent('search_submit_page');
          updateParams({ q: input });
        }}
      >
        <Search size={18} className={styles.searchIcon} aria-hidden="true" />
        <input
          type="search"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Search Hacker News stories, comments, domains..."
          aria-label="Search Hacker News"
          className={styles.searchInput}
          autoFocus={!urlQuery}
        />
        <button type="submit" className={styles.searchBtn}>
          SEARCH
        </button>
      </form>

      <div className={styles.filterBar}>
        <div className={styles.filterGroup} role="group" aria-label="Filter by type">
          {TYPE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={styles.pill}
              data-active={urlType === opt.value ? 'true' : undefined}
              aria-pressed={urlType === opt.value}
              onClick={() => updateParams({ type: opt.value })}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className={styles.filterMeta}>
          <div className={styles.segmented} role="group" aria-label="Sort results">
            <button
              type="button"
              className={styles.segmentBtn}
              data-active={urlSort === 'relevance' ? 'true' : undefined}
              aria-pressed={urlSort === 'relevance'}
              onClick={() => updateParams({ sort: 'relevance' })}
            >
              Relevance
            </button>
            <button
              type="button"
              className={styles.segmentBtn}
              data-active={urlSort === 'date' ? 'true' : undefined}
              aria-pressed={urlSort === 'date'}
              onClick={() => updateParams({ sort: 'date' })}
            >
              Newest
            </button>
          </div>

          <div className={styles.segmented} role="group" aria-label="Time range">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={styles.segmentBtn}
                data-active={urlRange === opt.value ? 'true' : undefined}
                aria-pressed={urlRange === opt.value}
                onClick={() => updateParams({ range: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {urlQuery && !loading && !error && (
        <div className={styles.resultsBar}>
          <span>
            {nbHits.toLocaleString()} {nbHits === 1 ? 'result' : 'results'} for &ldquo;{urlQuery}&rdquo;
          </span>
          <span className={styles.timing}>{timeMs} ms · Algolia HN</span>
        </div>
      )}

      {urlQuery && error && (
        <div className={styles.inlineError} role="alert">
          {error}
        </div>
      )}

      {!urlQuery ? (
        <div className={styles.empty}>
          Enter a query above to search all Hacker News stories and comments.
        </div>
      ) : loading && hits.length === 0 ? (
        <div className={styles.status} role="status" aria-live="polite">
          Searching Hacker News...
        </div>
      ) : hits.length === 0 ? (
        <div className={styles.empty}>No results matched &ldquo;{urlQuery}&rdquo;.</div>
      ) : (
        <ol className={styles.list}>
          {hits.map((entry) => {
            const isComment = entry.type === 'comment';
            return (
              <li key={entry.id} className={styles.row}>
                {isComment ? (
                  <div className={styles.commentItem}>
                    <div className={styles.rowMeta}>
                      <span className={styles.typeBadge}>COMMENT</span>
                      {entry.author && (
                        <>
                          <span>
                            by{' '}
                            <Link
                              href={`/user?id=${encodeURIComponent(entry.author)}`}
                              className={styles.metaLink}
                            >
                              {entry.author}
                            </Link>
                          </span>
                          <span className={styles.sep} aria-hidden="true">·</span>
                        </>
                      )}
                      {entry.time > 0 && (
                        <span title={formatDate(entry.time)}>
                          {timeAgo(entry.time)}
                        </span>
                      )}
                      {entry.storyId && (
                        <>
                          <span className={styles.sep} aria-hidden="true">·</span>
                          <span>
                            on{' '}
                            <Link
                              href={`/item?id=${entry.storyId}`}
                              className={styles.metaLink}
                            >
                              {entry.storyTitle || `story #${entry.storyId}`}
                            </Link>
                          </span>
                        </>
                      )}
                      <span className={styles.sep} aria-hidden="true">·</span>
                      <Link
                        href={`/item?id=${entry.id}`}
                        className={styles.metaLink}
                      >
                        thread
                      </Link>
                    </div>
                    {entry.text && (
                      <HNHtml html={entry.text} className={styles.commentPreview} />
                    )}
                  </div>
                ) : (
                  <div className={styles.storyItem}>
                    <div className={styles.storyTitleRow}>
                      {entry.url ? (
                        <a
                          href={entry.url}
                          target={extTarget}
                          rel={extRel}
                          className={styles.storyTitle}
                        >
                          {entry.title || `Item #${entry.id}`}
                        </a>
                      ) : (
                        <Link
                          href={`/item?id=${entry.id}`}
                          className={styles.storyTitle}
                        >
                          {entry.title || `Item #${entry.id}`}
                        </Link>
                      )}
                      {entry.domain && (
                        <Link
                          href={`/from?site=${encodeURIComponent(entry.domain)}`}
                          className={styles.domainLink}
                        >
                          ({entry.domain})
                        </Link>
                      )}
                    </div>
                    <div className={styles.rowMeta}>
                      {typeof entry.points === 'number' && (
                        <>
                          <span className={styles.statAccent}>
                            <Triangle size={10} fill="currentColor" aria-hidden="true" />
                            {entry.points} {entry.points === 1 ? 'point' : 'points'}
                          </span>
                          <span className={styles.sep} aria-hidden="true">·</span>
                        </>
                      )}
                      {entry.author && (
                        <>
                          <span>
                            by{' '}
                            <Link
                              href={`/user?id=${encodeURIComponent(entry.author)}`}
                              className={styles.metaLink}
                            >
                              {entry.author}
                            </Link>
                          </span>
                          <span className={styles.sep} aria-hidden="true">·</span>
                        </>
                      )}
                      {entry.time > 0 && (
                        <span title={formatDate(entry.time)}>
                          {timeAgo(entry.time)}
                        </span>
                      )}
                      <span className={styles.sep} aria-hidden="true">·</span>
                      <Link
                        href={`/item?id=${entry.id}`}
                        className={styles.metaLink}
                      >
                        {typeof entry.commentsCount === 'number'
                          ? `${entry.commentsCount} ${entry.commentsCount === 1 ? 'comment' : 'comments'}`
                          : 'discussion'}
                      </Link>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {urlQuery && hasMore && (
        <div className={styles.loadMoreWrap}>
          <button
            type="button"
            className={styles.loadMoreBtn}
            disabled={loading}
            onClick={handleLoadMore}
          >
            {loading ? 'LOADING...' : 'LOAD MORE'}
          </button>
        </div>
      )}
    </div>
  );
}
