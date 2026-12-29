"use client";

import { usePages } from '@/hooks/usePages';
import { useCallback, useEffect, useState } from 'react';
import DiscussionNav from '@/components/DiscussionNav';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Globe, Triangle } from 'lucide-react';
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

  const [sort, setSort] = useState<DomainSort>('date');
  useEffect(() => {
    initClarity();
    if (site) {
      document.title = `${site} · BetterHacker`;
      clarityTag('page_type', 'from');
      clarityEvent('from_page_view');
    }
  }, [site]);

  const load = useCallback(async (page: number, signal: AbortSignal) => {
    const res = await searchHN({
      query: site, tags: 'story', sort, restrictSearchableAttributes: 'url',
      page, hitsPerPage: PAGE_SIZE, signal,
    });
    const filtered = res.hits.filter((hit) => matchesSite(hit.domain, site));
    return {
      items: filtered.length ? filtered : res.hits,
      nbHits: res.nbHits,
      next: res.page + 1 < res.nbPages ? page + 1 : null,
    };
  }, [site, sort]);
  const { items: hits, nbHits, loading, hasMore, error, loadMore: handleLoadMore } = usePages(
    site ? load : null, `Could not load stories from ${site}.`, 'Could not load more stories.'
  );
  const hnUrl = `https://news.ycombinator.com/from?site=${encodeURIComponent(site)}`;
  const message = site ? error : 'Missing site domain.';

  return (
    <div className={styles.page} data-clarity-unmask="true">
      <DiscussionNav styles={styles} href={site ? hnUrl : undefined} />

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

      {message && <div className={styles.inlineError} role="alert">{message}</div>}
      {site && <FromResults hits={hits} loading={loading} site={site} />}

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

function FromResults({ hits, site, loading }: { hits: HNSubmission[]; site: string; loading: boolean }) {
  const settings = useSettings();
  const extTarget = settings.openInNewTab ? '_blank' : undefined;
  const extRel = settings.openInNewTab ? 'noopener noreferrer' : undefined;
  if (!hits.length) {
    return loading ? (
      <div className={styles.status} role="status" aria-live="polite">Loading stories from {site}...</div>
    ) : (
      <div className={styles.empty}>No stories found for {site}.</div>
    );
  }

  return (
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
  );
}
