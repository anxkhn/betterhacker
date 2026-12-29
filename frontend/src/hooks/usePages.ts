import { useCallback, useEffect, useRef, useState } from 'react';

interface Page<T> {
  items: T[];
  next: number | null;
  nbHits?: number;
  timeMs?: number;
}

type Loader<T> = (cursor: number, signal: AbortSignal) => Promise<Page<T>>;

export function usePages<T extends { id: number }>(
  load: Loader<T> | null,
  initialError: string,
  moreError?: string
) {
  const [result, setResult] = useState<{
    source: Loader<T>;
    page: Page<T>;
    error?: string;
    pending?: boolean;
  } | null>(null);
  const more = useRef<AbortController | null>(null);
  const current = result?.source === load ? result : null;
  if (result && !current) setResult(null);

  useEffect(() => {
    if (!load) return;
    const controller = new AbortController();
    const { signal } = controller;
    load(0, signal).then((page) => {
      if (!signal.aborted) setResult({ source: load, page });
    }).catch((error) => {
      if (signal.aborted) return;
      console.error(initialError, error);
      setResult({ source: load, page: { items: [], next: null }, error: initialError });
    });
    return () => {
      controller.abort();
      more.current?.abort();
      more.current = null;
    };
  }, [load, initialError]);

  const loadMore = useCallback(async () => {
    if (!current || more.current || current.page.next === null || current.pending) return;
    const controller = new AbortController();
    more.current = controller;
    const { source, page } = current;
    setResult({ source, page, pending: true });
    try {
      const batch = await source(current.page.next, controller.signal);
      if (controller.signal.aborted) return;
      const seen = new Set(page.items.map((item) => item.id));
      const items = [...page.items];
      for (const item of batch.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
      setResult({ source, page: { ...page, items, next: batch.next } });
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error(moreError ?? 'Failed to load more stories', error);
      // Automatic pagination must stop on error. Manual buttons allow retries.
      setResult({ source, page: moreError ? page : { ...page, next: null }, error: moreError });
    } finally {
      if (more.current === controller) more.current = null;
    }
  }, [current, moreError]);

  return {
    items: current?.page.items ?? [],
    nbHits: current?.page.nbHits ?? 0,
    timeMs: current?.page.timeMs ?? 0,
    hasMore: current?.page.next != null,
    loading: Boolean(load && (!current || current.pending)),
    loadingMore: Boolean(current?.pending),
    error: current?.error,
    loadMore,
  };
}
