"use client";

import { usePages } from '@/hooks/usePages';
import { useCallback, useEffect, useState } from 'react';
import DiscussionNav from '@/components/DiscussionNav';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Calendar, FileText, Triangle } from 'lucide-react';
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

export default function UserView() {
  const searchParams = useSearchParams();
  const userId = (searchParams.get('id') ?? '').trim();

  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    initClarity();
    if (userId) {
      clarityTag('page_type', 'user');
      clarityEvent('user_page_view');
    }
  }, [userId]);

  return <Profile key={`${userId}:${reloadKey}`} userId={userId} retry={() => setReloadKey((k) => k + 1)} />;
}

function Profile({ userId, retry }: { userId: string; retry: () => void }) {
  const [user, setUser] = useState<HNUser | null>(null);
  const [userError, setUserError] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    getUser(userId, controller.signal).then((profile) => {
      if (controller.signal.aborted) return;
      if (!profile) {
        setUserError(`User "${userId}" was not found.`);
        return;
      }
      setUser(profile);
      document.title = `${profile.id} · BetterHacker`;
    }).catch((err) => {
      if (controller.signal.aborted) return;
      console.error('Failed to load user:', err);
      setUserError('Could not load this user profile from Hacker News.');
    });
    return () => controller.abort();
  }, [userId]);

  const hnUrl = userId
    ? `https://news.ycombinator.com/user?id=${encodeURIComponent(userId)}`
    : 'https://news.ycombinator.com';

  const isLoadingProfile = userId && !user && !userError;
  const effectiveUserError = !userId ? 'Missing Hacker News username.' : userError;

  if (isLoadingProfile) {
    return (
      <div className={styles.page} data-clarity-unmask="true">
        <DiscussionNav styles={styles} />
        <div className={styles.status} role="status" aria-live="polite">
          Loading user profile...
        </div>
      </div>
    );
  }

  if (effectiveUserError || !user) {
    return (
      <div className={styles.page} data-clarity-unmask="true">
        <DiscussionNav styles={styles} href={userId ? hnUrl : undefined} />
        <div className={styles.errorBox} role="alert">
          <p className={styles.errorText}>{effectiveUserError ?? 'Profile unavailable.'}</p>
          {userId && (
            <button
              type="button"
              className={styles.retryBtn}
              onClick={retry}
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
      <DiscussionNav styles={styles} href={hnUrl} onOpen={() => clarityEvent('user_open_hn')} />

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

      <Activity user={user} />
    </div>
  );
}

function UserResults({ items }: { items: HNSubmission[] }) {
  const settings = useSettings();
  const extTarget = settings.openInNewTab ? '_blank' : undefined;
  const extRel = settings.openInNewTab ? 'noopener noreferrer' : undefined;

  return (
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
  );
}

function Activity({ user }: { user: HNUser }) {
  const [tab, setTab] = useState<ActivityTab>('all');
  const load = useCallback(async (cursor: number, signal: AbortSignal) => {
    if (tab === 'all') {
      const ids = user.submitted.slice(cursor, cursor + PAGE_SIZE);
      const items = await getRawSubmissions(ids, signal);
      const offset = cursor + ids.length;
      return { items, next: offset < user.submitted.length ? offset : null };
    }
    const res = await searchHN({
      tags: `${tab === 'stories' ? 'story' : 'comment'},author_${user.id}`,
      sort: 'date', page: cursor, hitsPerPage: PAGE_SIZE, signal,
    });
    return { items: res.hits, next: res.page + 1 < res.nbPages ? cursor + 1 : null };
  }, [user, tab]);
  const { items, loading: loadingItems, error: itemsError, hasMore, loadMore: handleLoadMore } =
    usePages(load, 'Could not load recent activity.', 'Could not load more items.');

  return (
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
      ) : items.length === 0 ? (
        <div className={styles.empty}>No public {tab === 'all' ? 'activity' : tab} found.</div>
      ) : (
        <UserResults items={items} />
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
  );
}
