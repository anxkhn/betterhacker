"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowUpRight, Globe, Triangle } from 'lucide-react';
import {
  type HNSubmission,
  formatDate,
  searchHN,
  timeAgo,
} from '@/hn-api';
import { useSettings } from '@/lib/settings';
import { clarityEvent, clarityTag, initClarity } from '@/lib/clarity';
import styles from './page.module.css';

type DomainSort = 'date' | 'relevance';
const PAGE_SIZE = 25;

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

function matchesSite(domain: string | undefined, site: string): boolean {
  if (!domain) return false;
  const normalizedDomain = domain.toLowerCase();
  const normalizedSite = site.toLowerCase().replace(/^www\./, '');
  return (
    normalizedDomain === normalizedSite ||
    normalizedDomain.endsWith(`.${normalizedSite}`)
  );
}

export default function FromView() {
  const searchParams = useSearchParams();
  const site = (searchParams.get('site') ?? '').trim().replace(/^www\./i, '');

  const settings = useSettings();
  const [sort, setSort] = useState<DomainSort>('date');
  const [hits, setHits] = useState<HNSubmission[]>([]);
  const [nbHits, setNbHits] = useState(0);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    initClarity();
    if (site) {
      clarityTag('page_type', 'from');
      clarityEvent('from_page_view');
    }
  }, [site]);

  useEffect(() => {
    loadMoreAbortRef.current?.abort();
    if (!site) return;

    document.title = `${site} · BetterHacker`;

    let cancelled = false;
    const controller = new AbortController();

    async function loadDomain() {
      setLoading(true);
      setError(null);
      setHits([]);
      setHasMore(false);
      try {
        const res = await searchHN({
          query: site,
          tags: 'story',
          sort,
          restrictSearchableAttributes: 'url',
          page: 0,
          hitsPerPage: PAGE_SIZE,
          signal: controller.signal,
        });
        if (cancelled) return;
        const filtered = res.hits.filter((h) => matchesSite(h.domain, site));
        setHits(filtered.length > 0 ? filtered : res.hits);
        setNbHits(res.nbHits);
        setPage(1);
        setHasMore(res.page + 1 < res.nbPages);
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        console.error('Failed to load domain feed:', err);
        setError(`Could not load stories from ${site}.`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadDomain();

    return () => {
      cancelled = true;
      controller.abort();
      loadMoreAbortRef.current?.abort();
    };
  }, [site, sort]);

  const handleLoadMore = useCallback(async () => {
    if (!site || loading || !hasMore) return;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const res = await searchHN({
        query: site,
        tags: 'story',
        sort,
        restrictSearchableAttributes: 'url',
        page,
        hitsPerPage: PAGE_SIZE,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const filtered = res.hits.filter((h) => matchesSite(h.domain, site));
      setHits((prev) =>
        mergeUniqueHits(prev, filtered.length > 0 ? filtered : res.hits)
      );
      setPage((p) => p + 1);
      setHasMore(res.page + 1 < res.nbPages);
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error('Failed to load more domain stories:', err);
      setError('Could not load more stories.');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [hasMore, loading, page, site, sort]);

  const hnUrl = site
    ? `https://news.ycombinator.com/from?site=${encodeURIComponent(site)}`
    : 'https://news.ycombinator.com';
  const extTarget = settings.openInNewTab ? '_blank' : undefined;
  const extRel = settings.openInNewTab ? 'noopener noreferrer' : undefined;

  return (
    <div className={styles.page} data-clarity-unmask="true">
      <div className={styles.topBar}>
        <Link href="/" className={styles.backLink}>
          <span aria-hidden="true">←</span>
          <span>BACK TO FEED</span>
        </Link>
        {site && (
          <a
            href={hnUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.hnLink}
          >
            VIEW ON HN <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        )}
      </div>

      {site && (
        <header className={styles.header}>
          <div className={styles.headerLeft}>
            <div className={styles.kicker}>
              <Globe size={13} aria-hidden="true" />
              <span>DOMAIN SUBMISSIONS</span>
            </div>
            <h1 className={styles.heading}>{site}</h1>
            {!loading && nbHits > 0 && (
              <p className={styles.subtitle}>
                {nbHits.toLocaleString()} indexed stories on Hacker News
              </p>
            )}
          </div>
          <div className={styles.segmented} role="group" aria-label="Sort domain stories">
            <button
              type="button"
              className={styles.segmentBtn}
              data-active={sort === 'date' ? 'true' : undefined}
              aria-pressed={sort === 'date'}
              onClick={() => setSort('date')}
            >
              Newest
            </button>
            <button
              type="button"
              className={styles.segmentBtn}
              data-active={sort === 'relevance' ? 'true' : undefined}
              aria-pressed={sort === 'relevance'}
              onClick={() => setSort('relevance')}
            >
              Top
            </button>
          </div>
        </header>
      )}

      {(!site ? 'Missing site domain.' : error) && (
        <div className={styles.inlineError} role="alert">
          {!site ? 'Missing site domain.' : error}
        </div>
      )}

      {site && loading && hits.length === 0 ? (
        <div className={styles.status} role="status" aria-live="polite">
          Loading stories from {site || 'domain'}...
        </div>
      ) : !site ? null : hits.length === 0 ? (
        <div className={styles.empty}>No stories found for {site}.</div>
      ) : (
        <ol className={styles.list}>
          {hits.map((entry, idx) => (
            <li key={entry.id} className={styles.row}>
              <span className={styles.rank}>{idx + 1}.</span>
              <div className={styles.content}>
                <div className={styles.titleRow}>
                  {entry.url ? (
                    <a
                      href={entry.url}
                      target={extTarget}
                      rel={extRel}
                      className={styles.title}
                    >
                      {entry.title || `Item #${entry.id}`}
                    </a>
                  ) : (
                    <Link href={`/item?id=${entry.id}`} prefetch={false} className={styles.title}>
                      {entry.title || `Item #${entry.id}`}
                    </Link>
                  )}
                </div>
                <div className={styles.meta}>
                  {typeof entry.points === 'number' && (
                    <>
                      <span className={styles.points}>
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
                  <Link href={`/item?id=${entry.id}`} prefetch={false} className={styles.metaLink}>
                    {typeof entry.commentsCount === 'number'
                      ? `${entry.commentsCount} ${entry.commentsCount === 1 ? 'comment' : 'comments'}`
                      : 'discussion'}
                  </Link>
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}

      {hasMore && (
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
