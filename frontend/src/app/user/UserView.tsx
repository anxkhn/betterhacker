"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowUpRight, Calendar, FileText, Triangle } from 'lucide-react';
import {
  type HNSubmission,
  type HNUser,
  formatDate,
  getRawSubmissions,
  getUser,
  searchHN,
  timeAgo,
} from '@/hn-api';
import { useSettings } from '@/lib/settings';
import { clarityEvent, clarityTag, initClarity } from '@/lib/clarity';
import HNHtml from '@/components/HNHtml';
import styles from './page.module.css';

type ActivityTab = 'all' | 'stories' | 'comments';

const PAGE_SIZE = 20;

function mergeUniqueSubmissions(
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

export default function UserView() {
  const searchParams = useSearchParams();
  const userId = (searchParams.get('id') ?? '').trim();

  const settings = useSettings();
  const [user, setUser] = useState<HNUser | null>(null);
  const [loadingUser, setLoadingUser] = useState(true);
  const [userError, setUserError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [tab, setTab] = useState<ActivityTab>('all');
  const [items, setItems] = useState<HNSubmission[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<number[]>([]);
  const [algoliaPage, setAlgoliaPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    initClarity();
    if (userId) {
      clarityTag('page_type', 'user');
      clarityEvent('user_page_view');
    }
  }, [userId]);

  useEffect(() => {
    if (!userId) return;

    let cancelled = false;
    const controller = new AbortController();
    loadMoreAbortRef.current?.abort();

    async function loadUser() {
      setUser(null);
      setLoadingUser(true);
      setUserError(null);
      setTab('all');
      setItems([]);
      setHasMore(false);
      try {
        const profile = await getUser(userId, controller.signal);
        if (cancelled) return;
        if (!profile) {
          setUser(null);
          setUserError(`User "${userId}" was not found.`);
        } else {
          setUser(profile);
          document.title = `${profile.id} · BetterHacker`;
        }
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        console.error('Failed to load user:', err);
        setUserError('Could not load this user profile from Hacker News.');
      } finally {
        if (!cancelled) setLoadingUser(false);
      }
    }

    void loadUser();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [userId, reloadKey]);

  // Load initial page of items when user or tab changes
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const controller = new AbortController();
    loadMoreAbortRef.current?.abort();

    async function loadFirstPage() {
      setLoadingItems(true);
      setItemsError(null);
      setItems([]);
      setHasMore(false);

      try {
        if (tab === 'all') {
          setPendingIds(user!.submitted);
          const { items: fetched, failedIds } = await getRawSubmissions(
            user!.submitted.slice(0, PAGE_SIZE),
            controller.signal
          );
          if (cancelled) return;
          const rest = [...user!.submitted.slice(PAGE_SIZE), ...failedIds];
          setItems(fetched);
          setPendingIds(rest);
          setHasMore(rest.length > 0);
        } else {
          const tags =
            tab === 'stories'
              ? `story,author_${user!.id}`
              : `comment,author_${user!.id}`;
          const res = await searchHN({
            tags,
            sort: 'date',
            page: 0,
            hitsPerPage: PAGE_SIZE,
            signal: controller.signal,
          });
          if (cancelled) return;
          setItems(res.hits);
          setAlgoliaPage(1);
          setHasMore(res.page + 1 < res.nbPages);
        }
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        console.error('Failed to load user submissions:', err);
        setItemsError('Could not load recent activity.');
        // Load more tries the first page again.
        if (tab === 'all') setHasMore(true);
      } finally {
        if (!cancelled) setLoadingItems(false);
      }
    }

    loadFirstPage();

    return () => {
      cancelled = true;
      controller.abort();
      loadMoreAbortRef.current?.abort();
    };
  }, [user, tab]);

  const handleLoadMore = useCallback(async () => {
    if (!user || loadingItems || !hasMore) return;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setLoadingItems(true);
    setItemsError(null);

    try {
      if (tab === 'all') {
        const { items: fetched, failedIds } = await getRawSubmissions(
          pendingIds.slice(0, PAGE_SIZE),
          controller.signal
        );
        if (controller.signal.aborted) return;
        const rest = [...pendingIds.slice(PAGE_SIZE), ...failedIds];
        setItems((prev) => mergeUniqueSubmissions(prev, fetched));
        setPendingIds(rest);
        setHasMore(rest.length > 0);
      } else {
        const tags =
          tab === 'stories'
            ? `story,author_${user.id}`
            : `comment,author_${user.id}`;
        const res = await searchHN({
          tags,
          sort: 'date',
          page: algoliaPage,
          hitsPerPage: PAGE_SIZE,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setItems((prev) => mergeUniqueSubmissions(prev, res.hits));
        setAlgoliaPage((p) => p + 1);
        setHasMore(res.page + 1 < res.nbPages);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error('Failed to load more user submissions:', err);
      setItemsError('Could not load more items.');
    } finally {
      if (!controller.signal.aborted) setLoadingItems(false);
    }
  }, [algoliaPage, hasMore, loadingItems, pendingIds, tab, user]);

  const hnUrl = userId
    ? `https://news.ycombinator.com/user?id=${encodeURIComponent(userId)}`
    : 'https://news.ycombinator.com';
  const extTarget = settings.openInNewTab ? '_blank' : undefined;
  const extRel = settings.openInNewTab ? 'noopener noreferrer' : undefined;

  const isLoadingProfile = Boolean(userId) && loadingUser;
  const effectiveUserError = !userId ? 'Missing Hacker News username.' : userError;

  if (isLoadingProfile) {
    return (
      <div className={styles.page} data-clarity-unmask="true">
        <div className={styles.topBar}>
          <Link href="/" className={styles.backLink}>
            <span aria-hidden="true">←</span>
            <span>BACK TO FEED</span>
          </Link>
        </div>
        <div className={styles.status} role="status" aria-live="polite">
          Loading user profile...
        </div>
      </div>
    );
  }

  if (effectiveUserError || !user) {
    return (
      <div className={styles.page} data-clarity-unmask="true">
        <div className={styles.topBar}>
          <Link href="/" className={styles.backLink}>
            <span aria-hidden="true">←</span>
            <span>BACK TO FEED</span>
          </Link>
          {userId && (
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
        <div className={styles.errorBox} role="alert">
          <p className={styles.errorText}>{effectiveUserError ?? 'Profile unavailable.'}</p>
          {userId && (
            <button
              type="button"
              className={styles.retryBtn}
              onClick={() => setReloadKey((k) => k + 1)}
            >
              RETRY
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page} data-clarity-unmask="true">
      <div className={styles.topBar}>
        <Link href="/" className={styles.backLink}>
          <span aria-hidden="true">←</span>
          <span>BACK TO FEED</span>
        </Link>
        <a
          href={hnUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.hnLink}
          onClick={() => clarityEvent('user_open_hn')}
        >
          VIEW ON HN <ArrowUpRight size={13} aria-hidden="true" />
        </a>
      </div>

      <section className={styles.profileCard}>
        <div className={styles.profileHead}>
          <div className={styles.avatar} aria-hidden="true">
            {user.id.slice(0, 2).toUpperCase()}
          </div>
          <div className={styles.identity}>
            <h1 className={styles.username}>{user.id}</h1>
            <div className={styles.stats}>
              <span className={styles.statAccent}>
                <Triangle size={10} fill="currentColor" aria-hidden="true" />
                {user.karma.toLocaleString()} karma
              </span>
              <span className={styles.sep} aria-hidden="true">·</span>
              <span className={styles.stat} title={formatDate(user.created)}>
                <Calendar size={12} aria-hidden="true" />
                Joined {formatDate(user.created)} ({timeAgo(user.created)})
              </span>
              <span className={styles.sep} aria-hidden="true">·</span>
              <span className={styles.stat}>
                <FileText size={12} aria-hidden="true" />
                {user.submitted.length.toLocaleString()} submissions
              </span>
            </div>
          </div>
        </div>

        {user.about && (
          <div className={styles.about}>
            <div className={styles.aboutLabel}>ABOUT</div>
            <HNHtml html={user.about} />
          </div>
        )}
      </section>

      <section className={styles.activitySection} aria-label="User activity">
        <div className={styles.activityHeader}>
          <div className={styles.tabs} role="group" aria-label="Activity filter">
            {(
              [
                ['all', 'All'],
                ['stories', 'Stories'],
                ['comments', 'Comments'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={tab === key}
                className={styles.tabBtn}
                data-active={tab === key ? 'true' : undefined}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {itemsError && (
          <div className={styles.inlineError} role="alert">
            {itemsError}
          </div>
        )}

        {items.length === 0 && loadingItems ? (
          <div className={styles.status} role="status" aria-live="polite">
            Loading activity...
          </div>
        ) : itemsError && items.length === 0 ? null : items.length === 0 ? (
          <div className={styles.empty}>No public {tab === 'all' ? 'activity' : tab} found.</div>
        ) : (
          <ol className={styles.list}>
            {items.map((entry) => {
              const isComment = entry.type === 'comment';
              return (
                <li key={entry.id} className={styles.row}>
                  {isComment ? (
                    <div className={styles.commentItem}>
                      <div className={styles.rowMeta}>
                        <span className={styles.typeBadge}>COMMENT</span>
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
                          context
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

        {hasMore && (
          <div className={styles.loadMoreWrap}>
            <button
              type="button"
              className={styles.loadMoreBtn}
              disabled={loadingItems}
              onClick={handleLoadMore}
            >
              {loadingItems ? 'LOADING...' : 'LOAD MORE'}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
