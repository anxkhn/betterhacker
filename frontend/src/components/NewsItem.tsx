"use client";

import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  motion,
  AnimatePresence,
  useMotionValue,
  useSpring,
  useReducedMotion,
} from 'framer-motion';
import { Triangle, X } from 'lucide-react';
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
const EASE_OUT = [0.23, 1, 0.32, 1] as const;

// The backdrop is the dialog element itself, so a hit on the dialog outside its
// box is a backdrop hit. Padding inside the box never counts.
function isBackdropHit(e: React.PointerEvent<HTMLDialogElement> | React.MouseEvent<HTMLDialogElement>) {
  if (e.target !== e.currentTarget) return false;
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const thumbRef = useRef<HTMLButtonElement>(null);
  const shotScrollRef = useRef<HTMLDivElement>(null);
  const backdropDown = useRef(false);
  // A tap toggles zoom; a pan or pinch (movement past 8px, or a second
  // pointer) must not.
  const tapStart = useRef<{ x: number; y: number; multi: boolean } | null>(null);
  const activePointers = useRef(0);
  // Content-relative point to keep under the same viewport spot across a zoom.
  const zoomAnchor = useRef<{ rx: number; ry: number; px: number; py: number } | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const shotUrl = shot ? `${R2_BUCKET_URL}/${shot}` : null;
  const hasPreloaded = useRef(false);
  const shouldReduceMotion = useReducedMotion();

  const hintId = `shot-hint-${id}`;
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

  useLayoutEffect(() => {
    const el = shotScrollRef.current;
    const a = zoomAnchor.current;
    zoomAnchor.current = null;
    if (!el || !a) return;
    el.scrollLeft = a.rx * el.scrollWidth - a.px;
    el.scrollTop = a.ry * el.scrollHeight - a.py;
  }, [zoomed]);

  // px/py: point inside the scroll viewport that should stay put.
  const setZoom = (next: boolean, px?: number, py?: number) => {
    const el = shotScrollRef.current;
    if (next === zoomed || !el) return;
    const x = px ?? el.clientWidth / 2;
    const y = py ?? el.clientHeight / 2;
    zoomAnchor.current = {
      rx: (el.scrollLeft + x) / el.scrollWidth,
      ry: (el.scrollTop + y) / el.scrollHeight,
      px: x,
      py: y,
    };
    setZoomed(next);
  };

  const openShot = (e: React.MouseEvent) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // detail is 0 for keyboard activation; that open skips the entry animation.
    dialog.toggleAttribute('data-instant', e.detail === 0);
    dialog.showModal();
    shotScrollRef.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <div
        ref={itemRef}
        className={styles.item}
        onPointerEnter={handleMouseEnter}
        onPointerLeave={() => setIsHovered(false)}
        onPointerMove={handleMouseMove}
      >
        <span className={styles.rank}>{rank}.</span>

        <div className={styles.voteContainer}>
          <a
            href={commentsUrl}
            className={styles.voteBtn}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Vote on Hacker News: ${title}`}
          >
            <Triangle size={12} fill="currentColor" />
          </a>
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
            <span className={styles.source}>{domain} · {time}</span>
          </div>

          <div className={styles.meta}>
            <span className={styles.metaPoints}>
              <Triangle size={9} fill="currentColor" aria-hidden="true" />
              {points} points
            </span>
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
            <span className={styles.metaTime}>{time}</span>
            <span className={styles.metaTime}>|</span>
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

        {shotUrl && !thumbFailed && (
          <button
            ref={thumbRef}
            type="button"
            className={styles.thumb}
            data-thumb="ready"
            aria-label={`Show page preview: ${title}`}
            onClick={openShot}
          >
            <Image
              src={shotUrl}
              alt=""
              width={88}
              height={66}
              loading="lazy"
              decoding="async"
              onError={() => setThumbFailed(true)}
            />
          </button>
        )}
      </div>

      {shotUrl && !thumbFailed && (
        <dialog
          ref={dialogRef}
          className={styles.shotDialog}
          aria-label={`Preview of ${domain}`}
          aria-describedby={hintId}
          // Close only when the press both starts and ends on the backdrop, so
          // dragging or panning from inside the frame out to the edge is safe.
          onPointerDown={(e) => {
            backdropDown.current = isBackdropHit(e);
          }}
          onClick={(e) => {
            if (backdropDown.current && isBackdropHit(e)) e.currentTarget.close();
            backdropDown.current = false;
          }}
          onClose={() => {
            setZoomed(false);
            activePointers.current = 0;
            tapStart.current = null;
            // Safari does not focus buttons on tap, so native focus return is
            // unreliable. Always hand focus back to the thumbnail.
            thumbRef.current?.focus({ preventScroll: true });
          }}
        >
          <button
            type="button"
            className={styles.shotDialogClose}
            aria-label="Close preview"
            onClick={() => dialogRef.current?.close()}
          >
            <X size={20} aria-hidden="true" />
          </button>
          <div
            ref={shotScrollRef}
            className={styles.shotDialogScroll}
            data-zoomed={zoomed || undefined}
            tabIndex={0}
            role="region"
            aria-label="Screenshot"
            aria-describedby={hintId}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setZoom(!zoomed);
              }
            }}
            onPointerDown={(e) => {
              activePointers.current += 1;
              if (activePointers.current > 1) {
                if (tapStart.current) tapStart.current.multi = true;
              } else {
                tapStart.current = { x: e.clientX, y: e.clientY, multi: false };
              }
            }}
            onPointerUp={() => { activePointers.current = Math.max(0, activePointers.current - 1); }}
            onPointerCancel={() => {
              activePointers.current = Math.max(0, activePointers.current - 1);
              tapStart.current = null;
            }}
          >
            <Image
              src={shotUrl}
              alt={`Screenshot of ${domain}`}
              width={1280}
              height={720}
              loading="lazy"
              draggable={false}
              onClick={(e) => {
                const start = tapStart.current;
                tapStart.current = null;
                // detail 0 is a synthetic click; pointer clicks need a clean tap.
                if (e.detail !== 0 && (!start || start.multi ||
                  Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8)) return;
                const box = shotScrollRef.current?.getBoundingClientRect();
                if (!box) return;
                setZoom(!zoomed, e.clientX - box.left, e.clientY - box.top);
              }}
            />
          </div>
          <p id={hintId} className={styles.srOnly}>
            Press Enter or Space to zoom, Escape to close.
          </p>
        </dialog>
      )}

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
                initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, transform: 'scale(0.97)' }}
                animate={
                  shouldReduceMotion
                    ? { opacity: 1, transition: { duration: 0 } }
                    : { opacity: 1, transform: 'scale(1)', transition: { duration: 0.18, ease: EASE_OUT } }
                }
                exit={
                  shouldReduceMotion
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { opacity: 0, transform: 'scale(0.97)', transition: { duration: 0.12, ease: EASE_OUT } }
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
