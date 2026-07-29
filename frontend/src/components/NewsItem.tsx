"use client";

import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, useMotionValue, useSpring } from 'framer-motion';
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

export default function NewsItem({
  id, rank, title, url, domain, points, user, time, comments,
  shot = null,
  shouldPreloadImage = false
}: NewsItemProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [mounted, setMounted] = useState(false);
  const thumbnailPath = shot ? `${R2_BUCKET_URL}/${shot}` : null;
  const itemRef = useRef<HTMLDivElement>(null);
  const hasPreloaded = useRef(false);

  // Preload image when item comes into view
  const isVisible = useIntersectionObserver(itemRef, {
    rootMargin: '200px', // Start loading 200px before visible
    threshold: 0,
  });

  useEffect(() => {
    setMounted(true);
  }, []);

  // Preload image when visible (only for stories that actually have one)
  useEffect(() => {
    if (isVisible && shouldPreloadImage && shot && !hasPreloaded.current) {
      hasPreloaded.current = true;
      preloadImage(shot);
    }
  }, [isVisible, shouldPreloadImage, shot]);

  const [initialY, setInitialY] = useState(0);
  const mouseYDelta = useMotionValue(0);
  const springY = useSpring(mouseYDelta, {
    stiffness: 200,
    damping: 25,
    mass: 0.5
  });

  const handleMouseEnter = (e: React.MouseEvent) => {
    const yPos = e.clientY - 135;
    setInitialY(yPos);
    mouseYDelta.jump(0);

    setMousePos({ x: e.clientX, y: e.clientY });
    setIsHovered(true);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const currentTargetY = e.clientY - 135;
    mouseYDelta.set(currentTargetY - initialY);
    setMousePos({ x: e.clientX, y: e.clientY });
  };

  return (
    <>
      <motion.div
        ref={itemRef}
        className={styles.item}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        whileHover={{ scale: 1.01, backgroundColor: '#0f0f0f' }}
        transition={{ duration: 0.2 }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={() => setIsHovered(false)}
        onMouseMove={handleMouseMove}
      >
        <span className={styles.rank}>{rank}.</span>

        <div className={styles.voteContainer}>
          <button className={styles.voteBtn}>
            <Triangle size={12} fill="currentColor" />
          </button>
          <span className={styles.points}>{points}</span>
        </div>

        <div className={styles.content}>
          <div className={styles.titleRow}>
            <Link href={url} className={styles.title}>
              {title}
            </Link>
            <span className={styles.domain}>({domain})</span>
          </div>

          <div className={styles.meta}>
            <span>by <Link href="#" className={styles.metaLink}>{user}</Link></span>
            <span>{time}</span>
            <span>|</span>
            <Link href="#" className={styles.metaLink}>hide</Link>
            <span>|</span>
            <Link href="#" className={styles.metaLink}>{comments} comments</Link>
          </div>
        </div>
      </motion.div>

      {mounted && createPortal(
        <AnimatePresence>
          {isHovered && thumbnailPath && !imageError && (
            <motion.div
              className={styles.potalPreview}
              style={{
                left: mousePos.x + 40,
                top: initialY,
                y: springY,
              }}
              initial={{ opacity: 0, scale: 0.9, x: 20 }}
              animate={{ opacity: 1, scale: 1, x: 0 }}
              exit={{ opacity: 0, scale: 0.9, x: 20 }}
              transition={{
                type: 'spring',
                stiffness: 400,
                damping: 25,
                mass: 0.8
              }}
            >
              <Image
                src={thumbnailPath}
                alt={`Preview of ${title}`}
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
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
}
