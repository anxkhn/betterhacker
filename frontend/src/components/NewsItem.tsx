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

export default function NewsItem({
  id, rank, title, url, domain, points, user, time, comments,
  shot = null,
  shouldPreloadImage = false
}: NewsItemProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const thumbnailPath = shot ? `${R2_BUCKET_URL}/${shot}` : null;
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

  // Preload image when visible (only for stories that actually have one)
  useEffect(() => {
    if (isVisible && shouldPreloadImage && shot && !hasPreloaded.current) {
      hasPreloaded.current = true;
      preloadImage(shot);
    }
  }, [isVisible, shouldPreloadImage, shot]);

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

  const handleMouseEnter = (e: React.MouseEvent) => {
    const yPos = e.clientY - PREVIEW_OFFSET_Y;
    setInitialY(yPos);
    // The spring subscribes to changes on its source, so resetting the source
    // alone leaves the spring sitting at its stale position. Snap both.
    mouseYDelta.jump(0);
    springY.jump(0);
    pointerX.jump(e.clientX + PREVIEW_OFFSET_X);

    setIsHovered(true);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (shouldReduceMotion) return;
    mouseYDelta.set(e.clientY - PREVIEW_OFFSET_Y - initialY);
    pointerX.set(e.clientX + PREVIEW_OFFSET_X);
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
        onMouseEnter={handleMouseEnter}
        onMouseLeave={() => setIsHovered(false)}
        onMouseMove={handleMouseMove}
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
          {isHovered && thumbnailPath && !imageError && (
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
                <Image
                  src={thumbnailPath}
                  alt=""
                  aria-hidden="true"
                  width={400}
                  height={225}
                  loading="eager"
                  onLoad={() => setImageLoaded(true)}
                  onError={() => setImageError(true)}
                  style={{
                    opacity: imageLoaded ? 1 : 0,
                    transition: 'opacity 0.2s ease-in-out'
                  }}
                />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
}
