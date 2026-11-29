"use client";

import { memo, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { Triangle } from 'lucide-react';
import { R2_BUCKET_URL } from '@/config';
import type { HNItem } from '@/hn-api';
import type { MobileViewMode } from './Header';
import styles from './NewsItem.module.css';

export interface NewsItemProps {
  item: HNItem;
  rank: number;
  mobileView: MobileViewMode;
  onHoverEnter: (item: HNItem, e: React.PointerEvent<HTMLLIElement>) => void;
  onHoverMove: (id: number, e: React.PointerEvent<HTMLLIElement>) => void;
  onHoverLeave: (id: number) => void;
  onOpenLightbox: (
    id: number,
    triggerEl: HTMLButtonElement | null,
    instant: boolean
  ) => void;
}

function NewsItemComponent({
  item,
  rank,
  mobileView,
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
  const isAboveFold = rank <= 3;

  const url = item.url || `https://news.ycombinator.com/item?id=${item.id}`;
  const domain = item.domain || 'news.ycombinator.com';
  const points = item.points || 0;
  const user = item.user || 'unknown';
  const comments = item.comments_count;

  const commentsUrl = `https://news.ycombinator.com/item?id=${item.id}`;
  const userUrl = `https://news.ycombinator.com/user?id=${encodeURIComponent(user)}`;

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

  const handleOpenPreview = (e: React.MouseEvent<HTMLButtonElement>) => {
    onOpenLightbox(item.id, e.currentTarget, e.detail === 0);
  };

  return (
    <li
      className={styles.item}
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
              target="_blank"
              rel="noopener noreferrer"
            >
              {item.title}
            </Link>
          </h2>
          <span className={styles.domain}>({domain})</span>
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
              target="_blank"
              rel="noopener noreferrer"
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
            target="_blank"
            rel="noopener noreferrer"
          >
            {comments} {comments === 1 ? 'comment' : 'comments'}
          </Link>
          {shotUrl && !thumbFailed && (
            <button
              type="button"
              className={styles.desktopPreviewBtn}
              aria-label={`Open screenshot preview for ${item.title}`}
              onClick={handleOpenPreview}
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
            onClick={handleOpenPreview}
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
          onClick={handleOpenPreview}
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
