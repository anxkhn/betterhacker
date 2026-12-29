"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DiscussionNav from '@/components/DiscussionNav';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowDown, ArrowUpRight, MessageSquare, Triangle } from 'lucide-react';
import {
  type HNComment,
  type HNItemDetail,
  formatDate,
  getItemDetail,
  timeAgo,
} from '@/hn-api';
import { R2_BUCKET_URL } from '@/config';
import { shotKeyForUrl } from '@/shot-key';
import { useSettings } from '@/lib/settings';
import { clarityEvent, clarityTag, initClarity } from '@/lib/clarity';
import HNHtml from '@/components/HNHtml';
import styles from './page.module.css';

type CommentSort = 'default' | 'newest';

function countDescendants(comment: HNComment): number {
  let total = 0;
  for (const child of comment.children) {
    total += 1 + countDescendants(child);
  }
  return total;
}

function collectAllIds(comments: HNComment[], out: Set<number>): void {
  for (const c of comments) {
    out.add(c.id);
    collectAllIds(c.children, out);
  }
}

function sortComments(comments: HNComment[], mode: CommentSort): HNComment[] {
  if (mode === 'default') return comments;
  return [...comments]
    .sort((a, b) => b.time - a.time)
    .map((c) => ({ ...c, children: sortComments(c.children, mode) }));
}

interface CommentNodeProps {
  comment: HNComment;
  depth: number;
  rootId: number;
  parentId: number | null;
  prevSiblingId: number | null;
  nextSiblingId: number | null;
  opAuthor: string | null;
  collapsedIds: Set<number>;
  highlightedId: number | null;
  onToggleCollapse: (id: number) => void;
  onJumpToComment: (id: number) => void;
}

function CommentNode({
  comment,
  depth,
  rootId,
  parentId,
  prevSiblingId,
  nextSiblingId,
  opAuthor,
  collapsedIds,
  highlightedId,
  onToggleCollapse,
  onJumpToComment,
}: CommentNodeProps) {
  const collapsed = collapsedIds.has(comment.id);
  const descendants = useMemo(() => countDescendants(comment), [comment]);
  const isHighlighted = highlightedId === comment.id;

  return (
    <article
      id={`comment-${comment.id}`}
      tabIndex={-1}
      className={styles.comment}
      data-depth={Math.min(depth, 6)}
      data-top-level={depth === 0 ? 'true' : undefined}
      data-collapsed={collapsed ? 'true' : undefined}
      data-highlighted={isHighlighted ? 'true' : undefined}
    >
      <div className={styles.commentMeta}>
        <button
          type="button"
          className={styles.collapseBtn}
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand comment thread' : 'Collapse comment thread'}
          onClick={() => onToggleCollapse(comment.id)}
        >
          {collapsed ? `+${descendants + 1}` : '–'}
        </button>

        <CommentByline comment={comment} opAuthor={opAuthor} />

        <CommentNavigation
          root={depth >= 2 ? rootId : null}
          parent={parentId}
          previous={prevSiblingId}
          next={nextSiblingId}
          onJump={onJumpToComment}
        />

        {collapsed && (
          <span className={styles.collapsedHint}>
            ({descendants === 0 ? 'collapsed' : `${descendants + 1} hidden`})
          </span>
        )}
      </div>

      {!collapsed && (
        <div className={styles.commentBodyWrap}>
          <button
            type="button"
            className={styles.threadRail}
            aria-hidden="true"
            tabIndex={-1}
            onClick={() => onToggleCollapse(comment.id)}
          />
          <div className={styles.commentContent}>
            {comment.text ? (
              <HNHtml html={comment.text} className={styles.commentText} />
            ) : (
              <p className={styles.deletedText}>[deleted]</p>
            )}

            {comment.children.length > 0 && (
              <div className={styles.commentChildren}>
                {comment.children.map((child, idx) => (
                  <CommentNode
                    key={child.id}
                    comment={child}
                    depth={depth + 1}
                    rootId={rootId}
                    parentId={comment.id}
                    prevSiblingId={idx > 0 ? comment.children[idx - 1].id : null}
                    nextSiblingId={
                      idx + 1 < comment.children.length
                        ? comment.children[idx + 1].id
                        : null
                    }
                    opAuthor={opAuthor}
                    collapsedIds={collapsedIds}
                    highlightedId={highlightedId}
                    onToggleCollapse={onToggleCollapse}
                    onJumpToComment={onJumpToComment}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

export default function ItemView() {
  const searchParams = useSearchParams();
  const rawId = searchParams.get('id') ?? '';
  const parsedId = /^\d+$/.test(rawId) ? Number(rawId) : null;
  const itemId =
    parsedId !== null && Number.isSafeInteger(parsedId) && parsedId > 0
      ? parsedId
      : null;

  const [reloadKey, setReloadKey] = useState(0);
  const [sort, setSort] = useState<CommentSort>('default');

  useEffect(() => {
    initClarity();
    if (itemId) {
      clarityTag('page_type', 'item');
      clarityEvent('item_page_view');
    }
  }, [itemId]);

  return (
    <Discussion
      key={`${itemId}:${reloadKey}`}
      itemId={itemId}
      retry={() => setReloadKey((k) => k + 1)}
      sort={sort}
      setSort={setSort}
    />
  );
}

function Discussion({ itemId, retry, sort, setSort }: {
  itemId: number | null;
  retry: () => void;
  sort: CommentSort;
  setSort: (sort: CommentSort) => void;
}) {
  const [item, setItem] = useState<HNItemDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!itemId) return;
    const controller = new AbortController();
    getItemDetail(itemId, controller.signal).then((detail) => {
      if (controller.signal.aborted) return;
      if (!detail) {
        setError(`Item #${itemId} was not found.`);
        return;
      }
      setItem(detail);
      if (detail.title) {
        document.title = `${detail.title} · BetterHacker`;
      } else if (detail.author) {
        document.title = `Comment by ${detail.author} · BetterHacker`;
      } else {
        document.title = `Item #${detail.id} · BetterHacker`;
      }
    }).catch((err) => {
      if (controller.signal.aborted) return;
      console.error('Failed to load item detail:', err);
      setError('Could not load this discussion from Hacker News.');
    });
    return () => controller.abort();
  }, [itemId]);

  const hnUrl = itemId
    ? `https://news.ycombinator.com/item?id=${itemId}`
    : 'https://news.ycombinator.com';

  const isLoading = itemId && !item && !error;
  const effectiveError = !itemId
    ? 'Missing or invalid Hacker News item ID.'
    : error;

  if (isLoading) {
    return (
      <div className={styles.page} data-clarity-unmask="true">
        <DiscussionNav styles={styles} />
        <div className={styles.status} role="status" aria-live="polite">
          Loading discussion...
        </div>
      </div>
    );
  }

  if (effectiveError || !item) {
    return (
      <div className={styles.page} data-clarity-unmask="true">
        <DiscussionNav styles={styles} href={itemId ? hnUrl : undefined} />
        <div className={styles.errorBox} role="alert">
          <p className={styles.errorText}>{effectiveError ?? 'Discussion unavailable.'}</p>
          {itemId && (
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
      <DiscussionNav styles={styles} href={hnUrl} onOpen={() => clarityEvent('item_open_hn')} />

      <ItemHeader item={item} />

      <Comments item={item} sort={sort} setSort={setSort} />
    </div>
  );
}

function CommentNavigation({ root, parent, previous, next, onJump }: {
  root: number | null;
  parent: number | null;
  previous: number | null;
  next: number | null;
  onJump: (id: number) => void;
}) {
  const links = [
    [root, 'root', 'root'],
    [parent, 'parent', 'parent'],
    [previous, 'prev', 'previous sibling'],
    [next, 'next', 'next sibling'],
  ] as const;
  return links.map(([id, label, description]) => id === null ? null : (
    <Fragment key={label}>
      <span className={styles.metaSep} aria-hidden="true">·</span>
      <button
        type="button"
        className={styles.commentNavBtn}
        aria-label={`Jump to ${description} comment`}
        onClick={() => onJump(id)}
      >
        {label}
      </button>
    </Fragment>
  ));
}

function ItemHeader({ item }: { item: HNItemDetail }) {
  const settings = useSettings();
  const extTarget = settings.openInNewTab ? '_blank' : undefined;
  const extRel = settings.openInNewTab ? 'noopener noreferrer' : undefined;
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!item.url) return;
    let cancelled = false;
    const currentId = item.id;
    const currentUrl = item.url;

    async function resolvePreview() {
      if (R2_BUCKET_URL.startsWith('/')) {
        setPreviewSrc(`${R2_BUCKET_URL}/screenshots/${currentId}.webp`);
        return;
      }
      const key = await shotKeyForUrl(currentUrl);
      if (!cancelled) {
        setPreviewSrc(key ? `${R2_BUCKET_URL}/${key}` : null);
      }
    }

    void resolvePreview();

    return () => {
      cancelled = true;
    };
  }, [item.id, item.url]);
  const maxPollPoints = item.options.reduce(
    (max, opt) => Math.max(max, opt.points),
    1
  );

  return (
    <section className={styles.heroCard}>
      <ItemContext item={item} />

      <div
        className={
          previewSrc
            ? styles.heroTopWithPreview
            : styles.heroTop
        }
      >
        <ItemSummary item={item} />

        {item.url && previewSrc && (
          <a
            href={item.url}
            target={extTarget}
            rel={extRel}
            className={styles.previewCard}
            aria-label={`Open ${item.domain ?? 'article'}`}
            onClick={() => clarityEvent('item_preview_click')}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={previewSrc}
              alt={`Preview of ${item.domain ?? item.title ?? 'linked page'}`}
              className={styles.previewImg}
              loading="eager"
              onError={() => setPreviewSrc(null)}
            />
            <span className={styles.previewBadge}>
              {item.domain} <ArrowUpRight size={12} aria-hidden="true" />
            </span>
          </a>
        )}
      </div>

      {item.text && (
        <div className={styles.storyBody}>
          <HNHtml html={item.text} />
        </div>
      )}

      {item.options.length > 0 && (
        <ul className={styles.pollList}>
          {item.options.map((opt) => {
            const pct = Math.round((opt.points / maxPollPoints) * 100);
            return (
              <li key={opt.id} className={styles.pollOption}>
                <div className={styles.pollHeader}>
                  <HNHtml html={opt.text} className={styles.pollText} />
                  <span className={styles.pollPoints}>
                    {opt.points} {opt.points === 1 ? 'pt' : 'pts'}
                  </span>
                </div>
                <div className={styles.pollBarTrack}>
                  <div
                    className={styles.pollBarFill}
                    style={{ width: `${Math.max(2, pct)}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Comments({ item, sort, setSort }: {
  item: HNItemDetail;
  sort: CommentSort;
  setSort: (sort: CommentSort) => void;
}) {
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(new Set());
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const lastJumpedTopIdRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const handleJumpToComment = useCallback((targetId: number) => {
    const el = document.getElementById(`comment-${targetId}`);
    if (!el) return;
    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;
    el.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'start',
    });
    el.focus({ preventScroll: true });
    setHighlightedId(targetId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedId(null);
    }, 1200);
    clarityEvent('comment_nav_jump');
  }, []);

  const handleJumpNextTopLevel = useCallback(() => {
    const topNodes = Array.from(
      document.querySelectorAll<HTMLElement>('article[data-top-level="true"]')
    );
    if (topNodes.length === 0) return;
    const headerHeight =
      document.querySelector('header')?.getBoundingClientRect().height ?? 76;
    const threshold = headerHeight + 16;
    let nextIdx = topNodes.findIndex(
      (node) => node.getBoundingClientRect().top > threshold
    );
    if (nextIdx === -1) {
      nextIdx = 0;
    } else if (
      Number(topNodes[nextIdx].id.replace(/^comment-/, '')) ===
      lastJumpedTopIdRef.current
    ) {
      // Near the bottom of the document, scroll clamping can keep the previous
      // target below the header threshold; advance explicitly so the FAB never stalls.
      nextIdx = (nextIdx + 1) % topNodes.length;
    }
    const target = topNodes[nextIdx];
    const targetId = Number(target.id.replace(/^comment-/, ''));
    if (Number.isSafeInteger(targetId) && targetId > 0) {
      lastJumpedTopIdRef.current = targetId;
      handleJumpToComment(targetId);
    }
  }, [handleJumpToComment]);

  const handleToggleCollapse = useCallback((id: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const sortedChildren = useMemo(
    () => sortComments(item.children, sort),
    [item, sort]
  );

  const allCollapsed = useMemo(() => {
    if (item.children.length === 0) return false;
    return item.children.every((c) => collapsedIds.has(c.id));
  }, [item, collapsedIds]);

  const handleToggleAll = useCallback(() => {
    if (allCollapsed) {
      setCollapsedIds(new Set());
    } else {
      const ids = new Set<number>();
      collectAllIds(item.children, ids);
      setCollapsedIds(ids);
    }
  }, [allCollapsed, item]);

  return (
    <>
      <section className={styles.commentsSection} aria-label="Comments">
        <div className={styles.commentsHeader}>
          <h2 className={styles.commentsHeading}>
            COMMENTS ({item.commentsCount})
          </h2>
          {item.children.length > 0 && (
            <div className={styles.commentsControls}>
              <div className={styles.segmented} role="group" aria-label="Sort comments">
                <button
                  type="button"
                  className={styles.segmentBtn}
                  data-active={sort === 'default' ? 'true' : undefined}
                  aria-pressed={sort === 'default'}
                  onClick={() => setSort('default')}
                >
                  Default
                </button>
                <button
                  type="button"
                  className={styles.segmentBtn}
                  data-active={sort === 'newest' ? 'true' : undefined}
                  aria-pressed={sort === 'newest'}
                  onClick={() => setSort('newest')}
                >
                  Newest
                </button>
              </div>
              <button
                type="button"
                className={styles.actionBtn}
                onClick={handleToggleAll}
              >
                {allCollapsed ? 'EXPAND ALL' : 'COLLAPSE ALL'}
              </button>
            </div>
          )}
        </div>

        {sortedChildren.length === 0 ? (
          <div className={styles.emptyComments}>No comments yet.</div>
        ) : (
          <div className={styles.commentList}>
            {sortedChildren.map((comment, idx) => (
              <CommentNode
                key={comment.id}
                comment={comment}
                depth={0}
                rootId={comment.id}
                parentId={null}
                prevSiblingId={idx > 0 ? sortedChildren[idx - 1].id : null}
                nextSiblingId={
                  idx + 1 < sortedChildren.length
                    ? sortedChildren[idx + 1].id
                    : null
                }
                opAuthor={item.author}
                collapsedIds={collapsedIds}
                highlightedId={highlightedId}
                onToggleCollapse={handleToggleCollapse}
                onJumpToComment={handleJumpToComment}
              />
            ))}
          </div>
        )}
      </section>

      {sortedChildren.length >= 3 && (
        <button
          type="button"
          className={styles.nextThreadFab}
          aria-label="Jump to next top-level comment"
          title="Next top-level comment"
          onClick={handleJumpNextTopLevel}
        >
          <ArrowDown size={16} aria-hidden="true" />
        </button>
      )}
    </>
  );
}

function CommentByline({ comment, opAuthor }: Pick<CommentNodeProps, 'comment' | 'opAuthor'>) {
  const isOp = !!opAuthor && comment.author === opAuthor;
  return (
    <>
      {comment.author ? (
        <Link
          href={`/user?id=${encodeURIComponent(comment.author)}`}
          className={styles.commentAuthor}
        >
          {comment.author}
        </Link>
      ) : (
        <span className={styles.commentAuthorMuted}>[deleted]</span>
      )}

      {isOp && <span className={styles.opBadge}>OP</span>}

      {comment.time > 0 && (
        <>
          <span className={styles.metaSep} aria-hidden="true">·</span>
          <Link
            href={`/item?id=${comment.id}`}
            className={styles.commentTime}
            title={formatDate(comment.time)}
          >
            {timeAgo(comment.time)}
          </Link>
        </>
      )}
    </>
  );
}

function ItemSummary({ item }: { item: HNItemDetail }) {
  const settings = useSettings();
  const extTarget = settings.openInNewTab ? '_blank' : undefined;
  const extRel = settings.openInNewTab ? 'noopener noreferrer' : undefined;
  return (
    <div className={styles.heroMain}>
      {item.title && (
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>
            {item.url ? (
              <a
                href={item.url}
                target={extTarget}
                rel={extRel}
                className={styles.titleLink}
                onClick={() => clarityEvent('item_open_article')}
              >
                {item.title}
              </a>
            ) : (
              item.title
            )}
          </h1>
          {item.domain && (
            <Link
              href={`/from?site=${encodeURIComponent(item.domain)}`}
              className={styles.domainLink}
            >
              ({item.domain})
            </Link>
          )}
        </div>
      )}

      <div className={styles.meta}>
        {typeof item.points === 'number' && (
          <span className={styles.metaPoints}>
            <Triangle size={10} fill="currentColor" aria-hidden="true" />
            {item.points} {item.points === 1 ? 'point' : 'points'}
          </span>
        )}
        {item.author && (
          <span className={styles.metaItem}>
            by{' '}
            <Link
              href={`/user?id=${encodeURIComponent(item.author)}`}
              className={styles.metaLink}
            >
              {item.author}
            </Link>
          </span>
        )}
        {item.time > 0 && (
          <span className={styles.metaItem} title={formatDate(item.time)}>
            {timeAgo(item.time)}
          </span>
        )}
        {item.type !== 'comment' && (
          <span className={styles.metaCount}>
            <MessageSquare size={12} aria-hidden="true" />
            {item.commentsCount}{' '}
            {item.commentsCount === 1 ? 'comment' : 'comments'}
          </span>
        )}
      </div>
    </div>
  );
}

function ItemContext({ item }: { item: HNItemDetail }) {
  return (
    <>
      {item.type === 'comment' && (
        <div className={styles.contextBar}>
          <span className={styles.kicker}>COMMENT THREAD</span>
          {item.parentId && (
            <Link href={`/item?id=${item.parentId}`} className={styles.contextLink}>
              PARENT #{item.parentId}
            </Link>
          )}
          {item.storyId && item.storyId !== item.parentId && (
            <Link href={`/item?id=${item.storyId}`} className={styles.contextLink}>
              ROOT STORY #{item.storyId}
            </Link>
          )}
        </div>
      )}

      {(item.deleted || item.dead) && (
        <div className={styles.deletedBanner}>
          {item.deleted
            ? 'This item has been deleted on Hacker News.'
            : 'This item is flagged as dead on Hacker News.'}
        </div>
      )}
    </>
  );
}
