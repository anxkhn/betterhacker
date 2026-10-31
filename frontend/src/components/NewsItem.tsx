"use client";

import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  motion,
  AnimatePresence,
  useMotionValue,
  useSpring,
  useReducedMotion,
} from 'framer-motion';
import { Triangle } from 'lucide-react';
import styles from './NewsItem.module.css';
import Link from 'next/link';
import Image from 'next/image';
import { R2_BUCKET_URL } from '@/config';
import { preloadImage } from '@/hooks/usePrefetchImages';
import { useIntersectionObserver } from '@/hooks/useIntersectionObserver';
import { shotKeyForUrl } from '@/shot-key';

interface NewsItemProps {
  id: string;
  rank: number;
  title: string;
  url: string;
  domain: string;
  points: number;
  user: string;
  time: string;
  comments: number;
  /** R2 object key for the screenshot, or null if none has been captured. */
  shot?: string | null;
  shouldPreloadImage?: boolean;
}

const PREVIEW_OFFSET_X = 40;
const PREVIEW_OFFSET_Y = 135;
const PREVIEW_W = 400;
const PREVIEW_H = 225;

export default function NewsItem({
  id, rank, title, url, domain, points, user, time, comments,
  shot = null,
  shouldPreloadImage = false
}: NewsItemProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>('loading');
  // stories.json only covers the slice of the front page the Worker tracks.
  // Anything past that arrives from the HN API with no `shot`, so fall back to
  // deriving the key from the URL: reposts and previously captured pages still
  // resolve.
  const [derivedKey, setDerivedKey] = useState<string | null>(null);
  const activeKey = shot ?? derivedKey;
  const thumbnailPath = activeKey ? `${R2_BUCKET_URL}/${activeKey}` : null;

  // Reset during render (the sanctioned React pattern) rather than in an
  // effect, which would commit a wasted render first.
  //
  // The token includes whether `shot` is set, not just the key. A story with no
  // screenshot yet resolves to a derived key that 404s; when the Worker later
  // captures it, stories.json publishes the *same* key, so keying on the key
  // alone would never retry and the box would read "No preview yet" forever.
  const statusToken = `${activeKey ?? ''}|${shot ? 'published' : 'derived'}`;
  const [seenToken, setSeenToken] = useState(statusToken);
  if (seenToken !== statusToken) {
    setSeenToken(statusToken);
    setStatus('loading');
  }
  const itemRef = useRef<HTMLDivElement>(null);
  const hasPreloaded = useRef(false);
  const shouldReduceMotion = useReducedMotion();

  const commentsUrl = `https://news.ycombinator.com/item?id=${id}`;
  const userUrl = `https://news.ycombinator.com/user?id=${encodeURIComponent(user)}`;

  // Preload image when item comes into view
  const isVisible = useIntersectionObserver(itemRef, {
    rootMargin: '200px', // Start loading 200px before visible
    threshold: 0,
  });

  useEffect(() => {
    if (shot) return;
    let cancelled = false;
    shotKeyForUrl(url).then((key) => {
      if (!cancelled) setDerivedKey(key);
    });
    return () => { cancelled = true; };
  }, [shot, url]);

  useEffect(() => {
    if (isVisible && shouldPreloadImage && activeKey && !hasPreloaded.current) {
      hasPreloaded.current = true;
      preloadImage(activeKey);
    }
  }, [isVisible, shouldPreloadImage, activeKey]);

  const [initialY, setInitialY] = useState(0);
  // Pointer tracking runs through motion values so it stays off the React
  // render path and only touches compositor-friendly transforms.
  const pointerX = useMotionValue(0);
  const mouseYDelta = useMotionValue(0);
  const springY = useSpring(mouseYDelta, {
    stiffness: 200,
    damping: 25,
    mass: 0.5
  });

  // Keep the 400x225 preview inside the viewport: flip it to the left of the
  // pointer near the right edge and clamp its top.
  const previewX = (clientX: number) =>
    clientX + PREVIEW_OFFSET_X + PREVIEW_W > window.innerWidth
      ? Math.max(8, clientX - PREVIEW_OFFSET_X - PREVIEW_W)
      : clientX + PREVIEW_OFFSET_X;

  const handleMouseEnter = (e: React.PointerEvent) => {
    // Touch and pen taps synthesize hover; the preview is a pointer-only aid.
    if (e.pointerType !== 'mouse') return;
    const yPos = Math.min(
      Math.max(8, e.clientY - PREVIEW_OFFSET_Y),
      window.innerHeight - PREVIEW_H - 8
    );
    setInitialY(yPos);
    // The spring subscribes to changes on its source, so resetting the source
    // alone leaves the spring sitting at its stale position. Snap both.
    mouseYDelta.jump(0);
    springY.jump(0);
    pointerX.jump(previewX(e.clientX));

    setIsHovered(true);
  };

  const handleMouseMove = (e: React.PointerEvent) => {
    if (shouldReduceMotion || e.pointerType !== 'mouse') return;
    const y = Math.min(
      Math.max(8, e.clientY - PREVIEW_OFFSET_Y),
      window.innerHeight - PREVIEW_H - 8
    );
    mouseYDelta.set(y - initialY);
    pointerX.set(previewX(e.clientX));
  };

  return (
    <>
      <motion.div
        ref={itemRef}
        className={styles.item}
        initial={shouldReduceMotion ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        whileHover={shouldReduceMotion ? undefined : { scale: 1.01 }}
        transition={{ duration: 0.2 }}
        onPointerEnter={handleMouseEnter}
        onPointerLeave={() => setIsHovered(false)}
        onPointerMove={handleMouseMove}
      >
        <span className={styles.rank}>{rank}.</span>

        <div className={styles.voteContainer}>
          <button
            type="button"
            className={styles.voteBtn}
            aria-label={`Upvote: ${title}`}
          >
            <Triangle size={12} fill="currentColor" />
          </button>
          <span className={styles.points}>{points}</span>
        </div>

        <div className={styles.content}>
          <div className={styles.titleRow}>
            <h2 className={styles.titleHeading}>
              <Link
                href={url}
                className={styles.title}
                target="_blank"
                rel="noopener noreferrer"
              >
                {title}
              </Link>
            </h2>
            <span className={styles.domain}>({domain})</span>
          </div>

          <div className={styles.meta}>
            <span>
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
            <span>{time}</span>
            <span>|</span>
            <Link
              href={commentsUrl}
              className={styles.metaLink}
              target="_blank"
              rel="noopener noreferrer"
            >
              {comments} comments
            </Link>
          </div>
        </div>
      </motion.div>

      {createPortal(
        <AnimatePresence>
          {isHovered && (
            <motion.div
              className={styles.previewAnchor}
              style={{
                top: initialY,
                x: pointerX,
                y: shouldReduceMotion ? 0 : springY,
              }}
            >
              <motion.div
                className={styles.preview}
                initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, x: 20 }}
                animate={shouldReduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1, x: 0 }}
                exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, x: 20 }}
                transition={
                  shouldReduceMotion
                    ? { duration: 0.15 }
                    : { type: 'spring', stiffness: 400, damping: 25, mass: 0.8 }
                }
              >
                <div className={styles.previewFrame}>
                  {thumbnailPath && status !== 'missing' && (
                    <Image
                      src={thumbnailPath}
                      alt=""
                      aria-hidden="true"
                      width={400}
                      height={225}
                      loading="eager"
                      onLoad={() => setStatus('ready')}
                      onError={() => setStatus('missing')}
                      data-state={status}
                      className={styles.previewImg}
                    />
                  )}

                  {status !== 'ready' && (
                    <div className={styles.previewOverlay}>
                      {status === 'loading' ? (
                        <>
                          <span className={styles.shimmer} aria-hidden="true" />
                          <span className={styles.previewLabel}>Loading preview</span>
                        </>
                      ) : (
                        <span className={styles.previewLabel}>
                          No preview yet
                          <span className={styles.previewSub}>{domain}</span>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
}
