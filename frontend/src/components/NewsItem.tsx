"use client";

import { memo, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { Bookmark, Check, Triangle } from 'lucide-react';
import { R2_BUCKET_URL, WORKER_API_URL } from '@/config';
import { recordPreviewError, recordPreviewLoad } from '@/lib/rum';

function resourceLoadMs(url: string): number | null {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByName !== 'function') {
    return null;
  }
  let resolved = url;
  try {
    resolved = new URL(url, document.baseURI).href;
  } catch {
    // Keep original url if baseURI is unavailable.
  }
  const entries = performance.getEntriesByName(resolved, 'resource');
  const last = entries[entries.length - 1] as PerformanceResourceTiming | undefined;
  return last && Number.isFinite(last.duration) ? last.duration : null;
}

function isMobileViewport(): boolean {
  return typeof window !== 'undefined' && window.innerWidth < 1024;
}

const requestedMissingUrls = new Set<string>();
const MAX_MISSING_REQUESTS_PER_SESSION = 15;
function requestMissingScreenshot(rawUrl?: string): void {
  if (
    !rawUrl ||
    requestedMissingUrls.size >= MAX_MISSING_REQUESTS_PER_SESSION ||
    requestedMissingUrls.has(rawUrl) ||
    !/^https?:\/\//i.test(rawUrl)
  ) {
    return;
  }
  requestedMissingUrls.add(rawUrl);
  try {
    const payload = JSON.stringify({ url: rawUrl });
    const queued =
      typeof navigator !== 'undefined' &&
      typeof navigator.sendBeacon === 'function' &&
      navigator.sendBeacon(
        `${WORKER_API_URL}/jobs/request`,
        new Blob([payload], { type: 'text/plain' })
      );
    if (!queued) {
      void fetch(`${WORKER_API_URL}/jobs/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: payload,
        keepalive: true,
      }).catch(() => undefined);
    }
  } catch {
    // Best-effort background enqueue.
  }
}
import { isHnItemUrl, type HNItem } from '@/hn-api';
import { clarityEvent, clarityTag } from '@/lib/clarity';
import type { FeedDensity, MobileViewMode } from '@/lib/settings';
import styles from './NewsItem.module.css';

export type LightboxTrigger =
  | 'desktop_preview_btn'
  | 'mobile_inline_preview'
  | 'mobile_compact_thumb';

export interface NewsItemProps {
  item: HNItem;
  rank: number;
  mobileView: MobileViewMode;
  density: FeedDensity;
  dimVisited: boolean;
  openInNewTab: boolean;
  visualIndex?: number;
  isHidden?: boolean;
  isFiltered?: boolean;
  onHide?: (item: HNItem) => void;
  onUnhide?: (item: HNItem) => void;
  selected?: boolean;
  storyIndex?: number;
  bookmarked?: boolean;
  isRead?: boolean;
  onToggleBookmark?: (item: HNItem) => void;
  onMarkRead?: (id: number) => void;
  onToggleRead?: (id: number) => void;
  onHoverEnter: (item: HNItem, e: React.PointerEvent<HTMLLIElement>) => void;
  onHoverMove: (id: number, e: React.PointerEvent<HTMLLIElement>) => void;
  onHoverLeave: (id: number) => void;
  onOpenLightbox: (
    id: number,
    triggerEl: HTMLButtonElement | null,
    instant: boolean,
    trigger: LightboxTrigger
  ) => void;
}

function NewsItemComponent({
  item,
  rank,
  mobileView,
  density,
  dimVisited,
  openInNewTab,
  visualIndex,
  isHidden = false,
  isFiltered = false,
  onHide,
  onUnhide,
  selected = false,
  storyIndex,
  bookmarked = false,
  isRead = false,
  onToggleBookmark,
  onMarkRead,
  onToggleRead,
  onHoverEnter,
  onHoverMove,
  onHoverLeave,
  onOpenLightbox,
}: NewsItemProps) {
  const shotUrl = item.shot ? `${R2_BUCKET_URL}/${item.shot}` : null;
  const [failedShotUrl, setFailedShotUrl] = useState<string | null>(null);
  const [loadedShotUrl, setLoadedShotUrl] = useState<string | null>(null);
  const thumbFailed = shotUrl !== null && failedShotUrl === shotUrl;
  const thumbLoaded = shotUrl !== null && loadedShotUrl === shotUrl;
  const isAboveFold = (visualIndex !== undefined ? visualIndex + 1 : rank) <= 3;

  const isSelfPost = isHnItemUrl(item.url);
  const url = isSelfPost ? `/item?id=${item.id}` : item.url!;
  const domain = item.domain || 'news.ycombinator.com';
  const points = item.points || 0;
  const user = item.user || 'unknown';
  const comments = item.comments_count;

  const commentsUrl = `/item?id=${item.id}`;
  const userUrl = `/user?id=${encodeURIComponent(user)}`;
  const linkTarget = !isSelfPost && openInNewTab ? '_blank' : undefined;
  const linkRel = !isSelfPost && openInNewTab ? 'noopener noreferrer' : undefined;

  const handlePointerEnter = (e: React.PointerEvent<HTMLLIElement>) => {
    if (e.pointerType !== 'mouse') return;
    onHoverEnter(item, e);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLLIElement>) => {
    if (e.pointerType !== 'mouse') return;
    onHoverMove(item.id, e);
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLLIElement>) => {
    if (e.pointerType !== 'mouse') return;
    onHoverLeave(item.id);
  };

  const handleOpenPreview = (
    e: React.MouseEvent<HTMLButtonElement>,
    trigger: LightboxTrigger
  ) => {
    onOpenLightbox(item.id, e.currentTarget, e.detail === 0, trigger);
  };

  return (
    <li
      className={styles.item}
      tabIndex={storyIndex !== undefined ? -1 : undefined}
      data-density={density}
      data-dim-visited={String(dimVisited)}
      data-filtered={isFiltered ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      data-story-index={storyIndex}
      data-read={isRead ? 'true' : undefined}
      onPointerEnter={handlePointerEnter}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <span className={styles.rank}>{rank}.</span>

      <div className={styles.content}>
        <div className={styles.titleRow}>
          <h2 className={styles.titleHeading}>
            <Link
              href={url}
              className={styles.title}
              target={linkTarget}
              rel={linkRel}
              onClick={() => {
                onMarkRead?.(item.id);
                clarityTag('last_opened_domain', domain);
                clarityEvent('story_open');
              }}
            >
              {item.title}
            </Link>
          </h2>
          {domain !== 'news.ycombinator.com' ? (
            <Link
              href={`/from?site=${encodeURIComponent(domain)}`}
              prefetch={false}
              className={styles.domainLink}
              onClick={() => clarityEvent('domain_filter_open')}
            >
              ({domain})
            </Link>
          ) : (
            <span className={styles.domain}>({domain})</span>
          )}
        </div>

        <div className={styles.meta}>
          <span className={styles.metaPoints}>
            <Triangle size={10} fill="currentColor" aria-hidden="true" />
            {points} {points === 1 ? 'point' : 'points'}
          </span>
          <span className={styles.metaSep} aria-hidden="true">·</span>
          <span className={styles.metaBy}>
            by{' '}
            <Link
              href={userUrl}
              prefetch={false}
              className={styles.metaLink}
              onClick={() => clarityEvent('user_profile_open')}
            >
              {user}
            </Link>
          </span>
          <span className={styles.metaSep} aria-hidden="true">·</span>
          <span className={styles.metaTime}>{item.time_ago}</span>
          <span className={styles.metaSep} aria-hidden="true">·</span>
          <Link
            href={commentsUrl}
            prefetch={false}
            className={styles.metaLink}
            onClick={() => {
              onMarkRead?.(item.id);
              clarityEvent('comments_open');
            }}
          >
            {comments} {comments === 1 ? 'comment' : 'comments'}
          </Link>
          {onToggleBookmark && (
            <>
              <span className={styles.metaSep} aria-hidden="true">·</span>
              <button
                type="button"
                className={styles.metaAction}
                data-active={bookmarked ? 'true' : undefined}
                aria-pressed={bookmarked}
                aria-label={bookmarked ? `Remove ${item.title} from saved` : `Save ${item.title}`}
                onClick={() => onToggleBookmark(item)}
              >
                <Bookmark
                  size={11}
                  fill={bookmarked ? 'currentColor' : 'none'}
                  aria-hidden="true"
                />
                <span>{bookmarked ? 'saved' : 'save'}</span>
              </button>
            </>
          )}
          {onToggleRead && (
            <>
              <span className={styles.metaSep} aria-hidden="true">·</span>
              <button
                type="button"
                className={styles.metaAction}
                data-active={isRead ? 'true' : undefined}
                aria-pressed={isRead}
                aria-label={isRead ? `Mark ${item.title} unread` : `Mark ${item.title} read`}
                onClick={() => onToggleRead(item.id)}
              >
                <Check size={11} aria-hidden="true" />
                <span>{isRead ? 'read' : 'mark read'}</span>
              </button>
            </>
          )}
          {(isHidden ? onUnhide : onHide) && (
            <>
              <span className={styles.metaSep} aria-hidden="true">·</span>
              <button
                type="button"
                className={styles.metaAction}
                aria-label={isHidden ? `Unhide ${item.title}` : `Hide ${item.title}`}
                onClick={() => (isHidden ? onUnhide?.(item) : onHide?.(item))}
              >
                {isHidden ? 'unhide' : 'hide'}
              </button>
            </>
          )}
          {shotUrl && !thumbFailed && (
            <button
              type="button"
              className={styles.desktopPreviewBtn}
              aria-label={`Open screenshot preview for ${item.title}`}
              onClick={(e) => handleOpenPreview(e, 'desktop_preview_btn')}
            >
              Preview
            </button>
          )}
        </div>

        {shotUrl && !thumbFailed && mobileView === 'previews' && (
          <button
            type="button"
            className={styles.inlinePreview}
            data-loaded={thumbLoaded || undefined}
            aria-label={`Show page preview: ${item.title}`}
            onClick={(e) => handleOpenPreview(e, 'mobile_inline_preview')}
          >
            <Image
              src={shotUrl}
              alt=""
              width={640}
              height={360}
              loading={isAboveFold ? 'eager' : 'lazy'}
              fetchPriority={isAboveFold ? 'high' : undefined}
              decoding="async"
              data-loaded={thumbLoaded || undefined}
              className={styles.inlinePreviewImg}
              onLoad={(e) => {
                setLoadedShotUrl(shotUrl);
                if (isMobileViewport()) {
                  const src = item.shot ? (item.shot_source ?? 'agent') : 'derived';
                  const ms = resourceLoadMs(e.currentTarget.currentSrc || shotUrl);
                  if (ms !== null) recordPreviewLoad(src, ms);
                }
              }}
              onError={() => {
                setFailedShotUrl(shotUrl);
                if (isMobileViewport()) {
                  const src = item.shot ? (item.shot_source ?? 'agent') : 'derived';
                  recordPreviewError(src);
                }
                if (!isSelfPost) requestMissingScreenshot(item.url);
              }}
            />
          </button>
        )}
      </div>

      {shotUrl && !thumbFailed && mobileView === 'compact' && (
        <button
          type="button"
          className={styles.compactThumb}
          data-loaded={thumbLoaded || undefined}
          aria-label={`Show page preview: ${item.title}`}
          onClick={(e) => handleOpenPreview(e, 'mobile_compact_thumb')}
        >
          <Image
            src={shotUrl}
            alt=""
            width={96}
            height={54}
            loading={isAboveFold ? 'eager' : 'lazy'}
            fetchPriority={isAboveFold ? 'high' : undefined}
            decoding="async"
            data-loaded={thumbLoaded || undefined}
            className={styles.compactThumbImg}
            onLoad={(e) => {
              setLoadedShotUrl(shotUrl);
              if (isMobileViewport()) {
                const src = item.shot ? (item.shot_source ?? 'agent') : 'derived';
                const ms = resourceLoadMs(e.currentTarget.currentSrc || shotUrl);
                if (ms !== null) recordPreviewLoad(src, ms);
              }
            }}
            onError={() => {
              setFailedShotUrl(shotUrl);
              if (isMobileViewport()) {
                const src = item.shot ? (item.shot_source ?? 'agent') : 'derived';
                recordPreviewError(src);
              }
              if (!isSelfPost) requestMissingScreenshot(item.url);
            }}
          />
        </button>
      )}
    </li>
  );
}

const NewsItem = memo(NewsItemComponent);

export default NewsItem;
