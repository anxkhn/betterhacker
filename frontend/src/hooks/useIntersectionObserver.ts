"use client";

import { useEffect, useState, RefObject } from 'react';

interface UseIntersectionObserverArgs {
  root?: Element | null;
  rootMargin?: string;
  threshold?: number | number[];
}

export function useIntersectionObserver(
  ref: RefObject<Element | null>,
  { root = null, rootMargin = '0px', threshold = 0 }: UseIntersectionObserverArgs = {}
): boolean {
  const [isIntersecting, setIntersecting] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        setIntersecting(entry.isIntersecting);
      },
      { root, rootMargin, threshold }
    );

    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, [ref, root, rootMargin, threshold]);

  return isIntersecting;
}
