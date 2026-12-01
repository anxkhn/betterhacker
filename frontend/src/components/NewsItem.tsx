"use client";

import { memo, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { Triangle } from 'lucide-react';
import { R2_BUCKET_URL } from '@/config';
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
      data-density={density}
      data-dim-visited={String(dimVisited)}
      data-filtered={isFiltered ? 'true' : undefined}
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
            className={styles.metaLink}
            onClick={() => clarityEvent('comments_open')}
          >
            {comments} {comments === 1 ? 'comment' : 'comments'}
          </Link>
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
              onLoad={() => setLoadedShotUrl(shotUrl)}
              onError={() => setFailedShotUrl(shotUrl)}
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
            onLoad={() => setLoadedShotUrl(shotUrl)}
            onError={() => setFailedShotUrl(shotUrl)}
          />
        </button>
      )}
    </li>
  );
}

const NewsItem = memo(NewsItemComponent);

export default NewsItem;
