"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowDown, ArrowUpRight, MessageSquare, Triangle } from 'lucide-react';
import {
  type HNComment,
  type HNItemDetail,
  formatDate,
  getCommentPage,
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

type AppendReplies = (parent: number, page: Awaited<ReturnType<typeof getCommentPage>>) => void;

function MoreReplies({ parent, ids, append }: { parent: number; ids: number[]; append: AppendReplies }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function load() {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const page = await getCommentPage(ids, controller.signal);
      if (controller.signal.aborted) return;
      setFailed(page.remaining.length === ids.length);
      append(parent, page);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <button type="button" className={styles.commentNavBtn} onClick={load} disabled={busy}>
      {busy ? 'Loading...' : failed ? 'Retry replies' : `Load replies (${ids.length})`}
    </button>
  );
}

interface CommentNodeProps {
  append: AppendReplies;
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
  append,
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
  const isOp = !!opAuthor && comment.author === opAuthor;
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

        {depth >= 2 && (
          <>
            <span className={styles.metaSep} aria-hidden="true">·</span>
            <button
              type="button"
              className={styles.commentNavBtn}
              aria-label="Jump to root comment"
              onClick={() => onJumpToComment(rootId)}
            >
              root
            </button>
          </>
        )}

        {parentId !== null && (
          <>
            <span className={styles.metaSep} aria-hidden="true">·</span>
            <button
              type="button"
              className={styles.commentNavBtn}
              aria-label="Jump to parent comment"
              onClick={() => onJumpToComment(parentId)}
            >
              parent
            </button>
          </>
        )}

        {prevSiblingId !== null && (
          <>
            <span className={styles.metaSep} aria-hidden="true">·</span>
            <button
              type="button"
              className={styles.commentNavBtn}
              aria-label="Jump to previous sibling comment"
              onClick={() => onJumpToComment(prevSiblingId)}
            >
              prev
            </button>
          </>
        )}

        {nextSiblingId !== null && (
          <>
            <span className={styles.metaSep} aria-hidden="true">·</span>
            <button
              type="button"
              className={styles.commentNavBtn}
              aria-label="Jump to next sibling comment"
              onClick={() => onJumpToComment(nextSiblingId)}
            >
              next
            </button>
          </>
        )}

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
                    append={append}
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
            {!!comment.replyIds?.length && <MoreReplies parent={comment.id} ids={comment.replyIds} append={append} />}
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

  const settings = useSettings();
  const [item, setItem] = useState<HNItemDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [sort, setSort] = useState<CommentSort>('default');
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(new Set());
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const lastJumpedTopIdRef = useRef<number | null>(null);
  const [previewState, setPreviewState] = useState<{
    itemId: number;
    src: string | null;
    failed: boolean;
  } | null>(null);

  useEffect(() => {
    initClarity();
    if (itemId) {
      clarityTag('page_type', 'item');
      clarityEvent('item_page_view');
    }
  }, [itemId]);

  useEffect(() => {
    if (!itemId) return;

    let cancelled = false;
    const controller = new AbortController();

    async function load() {
      setLoading(true);
      setError(null);
      setCollapsedIds(new Set());
      try {
        const detail = await getItemDetail(itemId!, controller.signal);
        if (cancelled) return;
        if (!detail) {
          setItem(null);
          setError(`Item #${itemId} was not found.`);
        } else {
          setItem(detail);
          if (detail.title) {
            document.title = `${detail.title} · BetterHacker`;
          } else if (detail.author) {
            document.title = `Comment by ${detail.author} · BetterHacker`;
          } else {
            document.title = `Item #${detail.id} · BetterHacker`;
          }
        }
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        console.error('Failed to load item detail:', err);
        setError('Could not load this discussion from Hacker News.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [itemId, reloadKey]);

  useEffect(() => {
    if (!item?.url) return;
    let cancelled = false;
    const currentId = item.id;
    const currentUrl = item.url;

    async function resolvePreview() {
      if (R2_BUCKET_URL.startsWith('/')) {
        setPreviewState({
          itemId: currentId,
          // The file name has only the story id. The server compares the URL.
          src: `${R2_BUCKET_URL}/screenshots/${currentId}.webp?url=${encodeURIComponent(currentUrl)}`,
          failed: false,
        });
        return;
      }
      const key = await shotKeyForUrl(currentUrl);
      if (!cancelled) {
        setPreviewState({
          itemId: currentId,
          src: key ? `${R2_BUCKET_URL}/${key}` : null,
          failed: false,
        });
      }
    }

    void resolvePreview();

    return () => {
      cancelled = true;
    };
  }, [item?.id, item?.url]);

  const previewSrc =
    item && previewState?.itemId === item.id ? previewState.src : null;
  const previewFailed =
    item && previewState?.itemId === item.id ? previewState.failed : false;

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

  const appendReplies = useCallback<AppendReplies>((parent, page) => {
    function append<T extends HNItemDetail | HNComment>(node: T): T {
      if (node.id === parent) {
        return { ...node, children: [...node.children, ...page.comments], replyIds: page.remaining };
      }
      if (!node.children.length) return node;
      return { ...node, children: node.children.map(append) };
    }
    setItem(current => current && append(current));
  }, []);

  const sortedChildren = useMemo(
    () => (item ? sortComments(item.children, sort) : []),
    [item, sort]
  );

  const allCollapsed = useMemo(() => {
    if (!item || item.children.length === 0) return false;
    return item.children.every((c) => collapsedIds.has(c.id));
  }, [item, collapsedIds]);

  const handleToggleAll = useCallback(() => {
    if (!item) return;
    if (allCollapsed) {
      setCollapsedIds(new Set());
    } else {
      const ids = new Set<number>();
      collectAllIds(item.children, ids);
      setCollapsedIds(ids);
    }
  }, [allCollapsed, item]);

  const hnUrl = itemId
    ? `https://news.ycombinator.com/item?id=${itemId}`
    : 'https://news.ycombinator.com';
  const extTarget = settings.openInNewTab ? '_blank' : undefined;
  const extRel = settings.openInNewTab ? 'noopener noreferrer' : undefined;

  const isLoading = itemId !== null && loading;
  const effectiveError = !itemId
    ? 'Missing or invalid Hacker News item ID.'
    : error;

  if (isLoading) {
    return (
      <div className={styles.page} data-clarity-unmask="true">
        <div className={styles.topBar}>
          <Link href="/" className={styles.backLink}>
            <span aria-hidden="true">←</span>
            <span>BACK TO FEED</span>
          </Link>
        </div>
        <div className={styles.status} role="status" aria-live="polite">
          Loading discussion...
        </div>
      </div>
    );
  }

  if (effectiveError || !item) {
    return (
      <div className={styles.page} data-clarity-unmask="true">
        <div className={styles.topBar}>
          <Link href="/" className={styles.backLink}>
            <span aria-hidden="true">←</span>
            <span>BACK TO FEED</span>
          </Link>
          {itemId && (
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
          <p className={styles.errorText}>{effectiveError ?? 'Discussion unavailable.'}</p>
          {itemId && (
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

  const maxPollPoints = item.options.reduce(
    (max, opt) => Math.max(max, opt.points),
    1
  );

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
          onClick={() => clarityEvent('item_open_hn')}
        >
          VIEW ON HN <ArrowUpRight size={13} aria-hidden="true" />
        </a>
      </div>

      <section className={styles.heroCard}>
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

        <div
          className={
            item.url && previewSrc && !previewFailed
              ? styles.heroTopWithPreview
              : styles.heroTop
          }
        >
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

          {item.url && previewSrc && !previewFailed && (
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
                onError={() =>
                  setPreviewState((prev) =>
                    prev ? { ...prev, failed: true } : null
                  )
                }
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
          <div className={styles.emptyComments}>{item.commentsCount ? 'Comments unavailable right now.' : 'No comments yet.'}</div>
        ) : (
          <div className={styles.commentList}>
            {sortedChildren.map((comment, idx) => (
              <CommentNode
                key={comment.id}
                append={appendReplies}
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
        {!!item.replyIds?.length && <MoreReplies parent={item.id} ids={item.replyIds} append={appendReplies} />}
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
    </div>
  );
}
