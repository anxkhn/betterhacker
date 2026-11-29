"use client";

import { useEffect, useRef } from 'react';
import { R2_BUCKET_URL } from '@/config';

const requestedUrls = new Set<string>();

function hasHoverPointer(): boolean {
    return (
        typeof window !== 'undefined' &&
        window.matchMedia('(hover: hover) and (pointer: fine)').matches
    );
}

/**
 * Sequentially prefetches screenshots one after another (waterfall order) to
 * warm the browser cache ahead of the user's scroll position.
 *
 * No-ops on devices without a real hover capability.
 */
export function usePrefetchImages(
    shotKeys: string[],
    count: number = 100
): void {
    const prefetchedRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        if (shotKeys.length === 0) return;
        if (!hasHoverPointer()) return;

        const keysToFetch = shotKeys.slice(0, count);
        let cancelled = false;

        function loadOne(url: string): Promise<void> {
            return new Promise<void>((resolve) => {
                const img = new Image();
                img.fetchPriority = 'low';
                img.decoding = 'async';
                img.onload = () => resolve();
                img.onerror = () => resolve();
                img.src = url;
            });
        }

        async function runWaterfall() {
            for (const key of keysToFetch) {
                if (cancelled) return;
                const url = `${R2_BUCKET_URL}/${key}`;
                if (prefetchedRef.current.has(key) || requestedUrls.has(url)) continue;

                requestedUrls.add(url);
                await loadOne(url);
                prefetchedRef.current.add(key);
            }
        }

        const timer = window.setTimeout(() => {
            if (!cancelled) {
                void runWaterfall();
            }
        }, 250);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [shotKeys, count]);
}

/**
 * Preload a single screenshot (for IntersectionObserver triggers).
 */
export function preloadImage(shotKey: string): void {
    if (!shotKey || !hasHoverPointer()) return;
    const url = `${R2_BUCKET_URL}/${shotKey}`;
    if (requestedUrls.has(url)) return;
    requestedUrls.add(url);

    const img = new Image();
    img.decoding = 'async';
    img.fetchPriority = 'low';
    img.src = url;
}
