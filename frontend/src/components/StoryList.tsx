"use client";

import {
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useCallback,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { useDialogBackdrop } from "@/hooks/useDialogBackdrop";
import Link from "next/link";
import Image from "next/image";
import { X } from "lucide-react";
import { useIntersectionObserver } from "../hooks/useIntersectionObserver";
import { usePrefetchImages } from "../hooks/usePrefetchImages";
import NewsItem, { type LightboxTrigger } from "./NewsItem";
import { useFeedKeyboardNav } from "../hooks/useFeedKeyboardNav";
import { PREVIEW_DIMENSIONS, useSettings } from "@/lib/settings";
import {
  clearHiddenStories,
  hideStory,
  isStoryFilteredOut,
  unhideStory,
  useFilters,
} from "@/lib/filters";
import { toggleBookmark, useBookmarks } from "@/lib/bookmarks";
import {
  clearReadHistory,
  markAsRead,
  setHideRead,
  toggleRead,
  useReadState,
} from "@/lib/read-state";
import { isHnItemUrl, HNItem } from "../hn-api";
import { R2_BUCKET_URL } from "@/config";
import { recordPreviewError, recordPreviewLoad } from "@/lib/rum";
import { shotKeyForUrl } from "@/shot-key";
import { clarityEvent, clarityTag, clarityUpgrade } from "@/lib/clarity";
import pageStyles from "../app/page.module.css";
import styles from "./StoryList.module.css";

interface StoryListProps {
  r2Stories: HNItem[];
  apiStories: HNItem[];
  onLoadMore?: () => void;
  loadingMore: boolean;
  hasMore: boolean;
  totalAvailable?: number;
  preloading?: boolean;
  disableReadFilter?: boolean;
}

const BATCH_SIZE = 30;
const PREFETCH_MARGIN = 10; // Ask for more once this close to the end
const SCROLL_MILESTONES = [25, 50, 100, 250] as const;

type FeedSortMode = "default" | "points" | "comments" | "newest";

const SORT_OPTIONS: readonly { value: FeedSortMode; label: string }[] = [
  { value: "default", label: "Rank" },
  { value: "points", label: "Points" },
  { value: "comments", label: "Comments" },
  { value: "newest", label: "Newest" },
];

const VIEWPORT_INSET = 12;
const HEADER_CLEARANCE = 72;
const CORRIDOR_WIDTH = 180;
const ROW_RIGHT_INSET = 12;
const CLOSE_GRACE_MS = 120;
const FADE_OUT_MS = 140;
const SHIMMER_DELAY_MS = 120;
const ROW_SWITCH_MS = 200;
const SWIPE_THRESHOLD = 48;

const MOBILE_MEDIA_QUERY = "(max-width: 768px)";

function subscribeIsMobile(callback: () => void) {
  const mq = window.matchMedia(MOBILE_MEDIA_QUERY);
  mq.addEventListener("change", callback);
  return () => mq.removeEventListener("change", callback);
}

function getIsMobileSnapshot(): boolean {
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

function getIsMobileServerSnapshot(): boolean {
  return false;
}

interface RowPreviewMetrics {
  itemId: number;
  y: number;
  rowLeft: number;
  rowWidth: number;
  corridorMinX: number;
  corridorMaxX: number;
}

function computeRowMetrics(
  itemId: number,
  rect: DOMRect,
  previewW: number,
  previewH: number
): RowPreviewMetrics {
  const maxY = Math.max(
    VIEWPORT_INSET,
    window.innerHeight - previewH - VIEWPORT_INSET
  );
  const minY = Math.min(HEADER_CLEARANCE, maxY);
  const y = Math.min(
    Math.max(minY, rect.top + rect.height / 2 - previewH / 2),
    maxY
  );
  const maxX = Math.max(
    VIEWPORT_INSET,
    window.innerWidth - previewW - VIEWPORT_INSET
  );
  const corridorMaxX = Math.max(
    VIEWPORT_INSET,
    Math.min(rect.right - previewW - ROW_RIGHT_INSET, maxX)
  );
  const corridorMinX = Math.max(VIEWPORT_INSET, corridorMaxX - CORRIDOR_WIDTH);
  return {
    itemId,
    y,
    rowLeft: rect.left,
    rowWidth: Math.max(rect.width, 1),
    corridorMinX,
    corridorMaxX,
  };
}

function computeCorridorX(metrics: RowPreviewMetrics, clientX: number): number {
  const t = Math.min(
    1,
    Math.max(0, (clientX - metrics.rowLeft) / metrics.rowWidth)
  );
  return metrics.corridorMinX + t * (metrics.corridorMaxX - metrics.corridorMinX);
}

export default function StoryList({
  r2Stories,
  apiStories,
  onLoadMore,
  loadingMore,
  hasMore,
  totalAvailable,
  preloading = false,
  disableReadFilter = false,
}: StoryListProps) {
  const bookmarks = useBookmarks();
  const bookmarkedIds = useMemo(
    () => new Set(bookmarks.map((b) => b.id)),
    [bookmarks]
  );
  const { readIds, hideRead } = useReadState();

  const handleToggleBookmark = useCallback((item: HNItem) => {
    toggleBookmark(item);
  }, []);

  const handleMarkRead = useCallback((id: number) => {
    markAsRead(id);
  }, []);

  const handleToggleRead = useCallback((id: number) => {
    toggleRead(id);
  }, []);
  // stories.json is a snapshot and the live ranking shifts under it, so the two
  // sources can describe the same story. Merge on id.
  const allItems = useMemo(() => {
    const seen = new Set<number>();
    const merged: HNItem[] = [];
    for (const item of [...r2Stories, ...apiStories]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
    return merged;
  }, [r2Stories, apiStories]);
  const filters = useFilters();
  const [sortMode, setSortMode] = useState<FeedSortMode>("default");
  const [filterQuery, setFilterQuery] = useState("");
  const [showFiltered, setShowFiltered] = useState(false);
  const { undoHidden, handleHideStory, handleUnhideStory, clearUndoToast, handleUndoHide } = useHiddenStories();

  const readInFeedCount = useMemo(() => {
    let count = 0;
    for (const item of allItems) {
      if (readIds.has(item.id)) count += 1;
    }
    return count;
  }, [allItems, readIds]);

  const trimmedQuery = filterQuery.trim().toLowerCase();

  const { displayedEntries, filteredOutCount } = useMemo(() => {
    let hiddenOrMuted = 0;
    const entries: Array<{ item: HNItem; rank: number; filtered: boolean }> = [];

    for (let i = 0; i < allItems.length; i += 1) {
      const item = allItems[i];
      if (!disableReadFilter && hideRead && readIds.has(item.id)) {
        continue;
      }
      const muted = isStoryFilteredOut(item, filters);
      if (muted) {
        hiddenOrMuted += 1;
        if (!showFiltered) continue;
      }
      if (trimmedQuery) {
        const matchesTitle = item.title.toLowerCase().includes(trimmedQuery);
        const matchesDomain = (item.domain ?? "").toLowerCase().includes(trimmedQuery);
        const matchesUser = (item.user ?? "").toLowerCase().includes(trimmedQuery);
        if (!matchesTitle && !matchesDomain && !matchesUser) continue;
      }
      entries.push({ item, rank: i + 1, filtered: muted });
    }

    if (sortMode === "points") {
      entries.sort((a, b) => (b.item.points ?? 0) - (a.item.points ?? 0));
    } else if (sortMode === "comments") {
      entries.sort(
        (a, b) => (b.item.comments_count ?? 0) - (a.item.comments_count ?? 0)
      );
    } else if (sortMode === "newest") {
      entries.sort((a, b) => (b.item.time ?? 0) - (a.item.time ?? 0));
    }

    return { displayedEntries: entries, filteredOutCount: hiddenOrMuted };
  }, [allItems, disableReadFilter, hideRead, readIds, filters, trimmedQuery, showFiltered, sortMode]);

  const itemCount = displayedEntries.length;

  const settings = useSettings();
  const isMobile = useSyncExternalStore(
    subscribeIsMobile,
    getIsMobileSnapshot,
    getIsMobileServerSnapshot
  );

  const loadTriggerRef = useRef<HTMLDivElement>(null);
  const inView = useIntersectionObserver(loadTriggerRef, {
    rootMargin: "800px",
  });

  const visibleCount = useVisibleCount(inView, itemCount);

  // Fetch more from the API as the revealed window approaches the end of what
  // we hold. Skip while a live text filter is active so a 0-match query does
  // not trigger runaway pagination across the entire feed.
  useEffect(() => {
    if (!inView || !hasMore || loadingMore || !onLoadMore || trimmedQuery) return;
    if (visibleCount < itemCount - PREFETCH_MARGIN) return;
    onLoadMore();
  }, [inView, visibleCount, itemCount, hasMore, loadingMore, onLoadMore, trimmedQuery]);

  const visibleEntries = useMemo(
    () => displayedEntries.slice(0, visibleCount),
    [displayedEntries, visibleCount]
  );
  const visibleItems = useMemo(
    () => visibleEntries.map((entry) => entry.item),
    [visibleEntries]
  );

  const firedMilestonesRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    const rendered = visibleItems.length;
    for (const milestone of SCROLL_MILESTONES) {
      if (rendered >= milestone && !firedMilestonesRef.current.has(milestone)) {
        firedMilestonesRef.current.add(milestone);
        clarityEvent(`scroll_milestone_${milestone}`);
        if (milestone === 50) {
          clarityUpgrade("deep_scroll_session");
        }
      }
    }
  }, [visibleItems.length]);
  const shotKeys = useMemo(
    () => allItems.map((s) => s.shot).filter((k): k is string => !!k),
    [allItems]
  );
  // Sequentially waterfall-load screenshots ahead of the current viewport:
  // +75 on desktop (starting at 105) and +30 on mobile (starting at 60).
  const prefetchCount = visibleCount + (isMobile ? 30 : 75);
  const prefetchEnabled =
    settings.prefetchPreviews &&
    (isMobile ? settings.mobileView !== "none" : settings.hoverPreviews);
  usePrefetchImages(shotKeys, prefetchCount, prefetchEnabled);

  const moreToCome =
    loadingMore || preloading || hasMore || visibleCount < itemCount;
  const waitingOnNetwork =
    (loadingMore || preloading) && visibleCount >= itemCount;

  const statusText = feedStatus(itemCount, allItems.length, waitingOnNetwork, moreToCome,
    trimmedQuery, disableReadFilter, hideRead);
  void totalAvailable;

  const { handleHoverEnter, handleHoverMove, handleHoverLeave, preview } = useHoverPreview(visibleItems);
  const { dialog, handleOpenLightbox, activeLightbox } = useLightbox(visibleEntries);

  const handleOpenLightboxFromKeyboard = useCallback(
    (item: HNItem, triggerEl: HTMLButtonElement | null) => {
      handleOpenLightbox(item.id, triggerEl, true, "desktop_preview_btn");
    },
    [handleOpenLightbox]
  );

  const { selectedIndex } = useFeedKeyboardNav({
    items: visibleItems,
    openInNewTab: settings.openInNewTab,
    onOpenPreview: handleOpenLightboxFromKeyboard,
    disabled: activeLightbox !== null,
  });

  return (
    <>
      <FeedControls
        sortMode={sortMode}
        setSortMode={setSortMode}
        filterQuery={filterQuery}
        setFilterQuery={setFilterQuery}
        disableReadFilter={disableReadFilter}
        readInFeedCount={readInFeedCount}
        filteredOutCount={filteredOutCount}
        showFiltered={showFiltered}
        setShowFiltered={setShowFiltered}
        clearUndoToast={clearUndoToast}
      />

      {displayedEntries.length === 0 && allItems.length > 0 ? (
        <EmptyFilter
          query={trimmedQuery}
          hideRead={!disableReadFilter && hideRead}
          count={allItems.length}
          clearQuery={() => setFilterQuery("")}
          showHidden={() => setShowFiltered(true)}
        />
      ) : (
        <ol
          className={styles.list}
          data-density={settings.density}
          data-dim-visited={String(settings.dimVisited)}
          data-clarity-unmask="true"
        >
          {visibleEntries.map(({ item, rank, filtered }, idx) => (
            <NewsItem
              key={item.id}
              item={item}
              rank={rank}
              visualIndex={idx}
              storyIndex={idx}
              selected={idx === selectedIndex}
              isHidden={filters.hiddenIds.has(item.id)}
              isFiltered={filtered}
              mobileView={settings.mobileView}
              density={settings.density}
              dimVisited={settings.dimVisited}
              openInNewTab={settings.openInNewTab}
              bookmarked={bookmarkedIds.has(item.id)}
              isRead={readIds.has(item.id)}
              onToggleBookmark={handleToggleBookmark}
              onMarkRead={handleMarkRead}
              onToggleRead={handleToggleRead}
              onHide={handleHideStory}
              onUnhide={handleUnhideStory}
              onHoverEnter={handleHoverEnter}
              onHoverMove={handleHoverMove}
              onHoverLeave={handleHoverLeave}
              onOpenLightbox={handleOpenLightbox}
            />
          ))}
        </ol>
      )}

      <div role="status" aria-live="polite">
        {undoHidden && (
          <div className={styles.undoToast}>
            <span className={styles.undoText}>
              Hid &ldquo;{undoHidden.title}&rdquo;
            </span>
            <button
              type="button"
              className={styles.undoBtn}
              onClick={handleUndoHide}
            >
              UNDO
            </button>
          </div>
        )}
      </div>

      <div ref={loadTriggerRef} className={pageStyles.loadMore}>
        <div
          className={pageStyles.loadingSpinner}
          role="status"
          aria-live="polite"
        >
          {statusText}
        </div>
      </div>

      {preview}
      {dialog}
    </>
  );
}

function feedStatus(count: number, total: number, waiting: boolean, more: boolean,
  query: string, saved: boolean, unread: boolean) {
  if (waiting) return "Loading more stories...";
  const noun = count === 1 ? "story" : "stories";
  if (query) return count ? `${count} matching ${noun}` : "";
  if (more) return "";
  if (!count) return total ? "" : "You've reached the end.";
  if (saved) return `${count} saved ${noun}`;
  if (unread) return `${count} unread ${noun}`;
  return `End of top ${count} stories`;
}

function useVisibleCount(inView: boolean, itemCount: number) {
  const [window, setWindow] = useState({ inView: false, itemCount, count: BATCH_SIZE });
  if (window.inView === inView && window.itemCount === itemCount) return window.count;
  const count = inView
    ? Math.max(BATCH_SIZE, Math.min(window.count + BATCH_SIZE, itemCount))
    : window.count;
  setWindow({ inView, itemCount, count });
  return count;
}

function FeedControls({
  sortMode, setSortMode, filterQuery, setFilterQuery, disableReadFilter,
  readInFeedCount, filteredOutCount, showFiltered, setShowFiltered, clearUndoToast,
}: {
  sortMode: FeedSortMode;
  setSortMode: (mode: FeedSortMode) => void;
  filterQuery: string;
  setFilterQuery: (query: string) => void;
  disableReadFilter: boolean;
  readInFeedCount: number;
  filteredOutCount: number;
  showFiltered: boolean;
  setShowFiltered: React.Dispatch<React.SetStateAction<boolean>>;
  clearUndoToast: () => void;
}) {
  const filters = useFilters();
  const { hideRead } = useReadState();
  return (
    <div className={styles.controlBar} data-clarity-unmask="true">
      <div
        className={styles.sortGroup}
        role="group"
        aria-label="Sort loaded stories"
      >
        {SORT_OPTIONS.map((opt) => {
          const active = sortMode === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              className={styles.sortBtn}
              data-active={active ? "true" : undefined}
              onClick={() => {
                setSortMode(opt.value);
                clarityEvent(`feed_sort_${opt.value}`);
              }}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <div className={styles.filterControls}>
        <input
          type="search"
          value={filterQuery}
          onChange={(e) => setFilterQuery(e.target.value)}
          placeholder="Filter feed..."
          aria-label="Filter loaded stories by title, domain, or author"
          className={styles.filterInput}
        />
        {!disableReadFilter && (readInFeedCount > 0 || hideRead) && (
          <button
            type="button"
            className={styles.readBarBtn}
            data-active={hideRead ? "true" : undefined}
            aria-pressed={hideRead}
            onClick={() => setHideRead(!hideRead)}
          >
            {hideRead
              ? `Unread (${readInFeedCount} read hidden)`
              : `Hide read (${readInFeedCount})`}
          </button>
        )}
        {!disableReadFilter && readInFeedCount > 0 && hideRead && (
          <button
            type="button"
            className={styles.readBarLink}
            onClick={() => clearReadHistory()}
          >
            Clear read
          </button>
        )}
        {filteredOutCount > 0 && (
          <button
            type="button"
            className={styles.filteredPill}
            data-active={showFiltered ? "true" : undefined}
            aria-pressed={showFiltered}
            onClick={() => setShowFiltered((prev) => !prev)}
          >
            {showFiltered
              ? `Showing ${filteredOutCount} hidden/muted`
              : `${filteredOutCount} hidden/muted`}
          </button>
        )}
        {filters.hiddenCount > 0 && showFiltered && (
          <button
            type="button"
            className={styles.clearHiddenBtn}
            onClick={() => {
              clearHiddenStories();
              clearUndoToast();
              setShowFiltered(false);
            }}
          >
            Clear hidden
          </button>
        )}
      </div>
    </div>
  );
}

function useHoverPreview(visibleItems: HNItem[]) {
  const settings = useSettings();
  const { width: previewW, height: previewH } =
    PREVIEW_DIMENSIONS[settings.previewSize];

  const [displayItem, setDisplayItem] = useState<HNItem | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewAnchorRef = useRef<HTMLDivElement>(null);
  const pointerPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const activeRowRef = useRef<RowPreviewMetrics | null>(null);
  const hoveredIdRef = useRef<number | null>(null);
  const closeGraceTimerRef = useRef<number | null>(null);
  const unmountTimerRef = useRef<number | null>(null);
  const rowSwitchUntilRef = useRef<number>(0);
  const shownHoverIdsRef = useRef<Set<number>>(new Set());
  const missingHoverIdsRef = useRef<Set<number>>(new Set());

  const clearPreviewTimers = useCallback(() => {
    if (closeGraceTimerRef.current !== null) {
      window.clearTimeout(closeGraceTimerRef.current);
      closeGraceTimerRef.current = null;
    }
    if (unmountTimerRef.current !== null) {
      window.clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearPreviewTimers, [clearPreviewTimers]);

  const { derivedResolvedForHovered, activeHoverKey, hoverThumbnailPath, statusToken } =
    usePreviewSource(displayItem);
  const hoverStartedAtRef = useRef<number>(0);
  const [hoverStatus, setHoverStatus] = useState<"loading" | "ready" | "missing">(
    "loading"
  );
  const [seenToken, setSeenToken] = useState(statusToken);
  const [shimmerToken, setShimmerToken] = useState<string | null>(null);
  const [image, setImage] = useState<{ ready: string | null; backdrop: string | null }>({
    ready: null, backdrop: null,
  });
  const backdropPath = image.backdrop;
  const rowRemoved = displayItem && !visibleItems.some((item) => item.id === displayItem.id);
  if (rowRemoved) {
    setDisplayItem(null);
    setPreviewOpen(false);
    setImage({ ready: null, backdrop: null });
  }
  useLayoutEffect(() => {
    if (displayItem) return;
    clearPreviewTimers();
    hoveredIdRef.current = null;
    activeRowRef.current = null;
  }, [displayItem, clearPreviewTimers]);

  if (seenToken !== statusToken) {
    setSeenToken(statusToken);
    setImage((prev) => ({ ...prev, backdrop: displayItem ? prev.ready : null }));
    setHoverStatus("loading");
  }
  const effectiveHoverStatus =
    derivedResolvedForHovered && !activeHoverKey ? "missing" : hoverStatus;

  useEffect(() => {
    if (!displayItem || effectiveHoverStatus !== "missing") return;
    if (!missingHoverIdsRef.current.has(displayItem.id)) {
      missingHoverIdsRef.current.add(displayItem.id);
      clarityEvent("hover_preview_missing");
    }
  }, [displayItem, effectiveHoverStatus]);

  useEffect(() => {
    if (!displayItem || effectiveHoverStatus !== "loading") return;
    const timer = window.setTimeout(() => {
      setShimmerToken(statusToken);
    }, SHIMMER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [displayItem, effectiveHoverStatus, statusToken]);

  const showLoadingOverlay =
    effectiveHoverStatus === "loading" && shimmerToken === statusToken;

  useLayoutEffect(() => {
    const el = previewAnchorRef.current;
    if (!el || !displayItem) return;
    const { x, y } = pointerPosRef.current;
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }, [displayItem]);

  const handleHoverEnter = useCallback(
    (item: HNItem, e: React.PointerEvent<HTMLLIElement>) => {
      if (!settings.hoverPreviews) return;
      clearPreviewTimers();
      const metrics = computeRowMetrics(
        item.id,
        e.currentTarget.getBoundingClientRect(),
        previewW,
        previewH
      );
      const x = computeCorridorX(metrics, e.clientX);
      const y = metrics.y;
      const switchingRow =
        activeRowRef.current !== null && activeRowRef.current.itemId !== item.id;
      activeRowRef.current = metrics;
      hoveredIdRef.current = item.id;
      pointerPosRef.current = { x, y };
      rowSwitchUntilRef.current = switchingRow
        ? performance.now() + ROW_SWITCH_MS
        : 0;
      if (previewAnchorRef.current) {
        previewAnchorRef.current.dataset.tracking = "false";
        previewAnchorRef.current.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      }
      const nextSource = item.shot ? (item.shot_source ?? "agent") : "derived";
      if (
        displayItem?.id === item.id &&
        displayItem?.shot === item.shot &&
        effectiveHoverStatus === "ready"
      ) {
        recordPreviewLoad(nextSource, 0);
        hoverStartedAtRef.current = 0;
      } else {
        hoverStartedAtRef.current = performance.now();
      }
      setDisplayItem(item);
      setPreviewOpen(true);
    },
    [clearPreviewTimers, displayItem?.id, displayItem?.shot, effectiveHoverStatus, previewH, previewW, settings.hoverPreviews]
  );

  const handleHoverMove = useCallback(
    (id: number, e: React.PointerEvent<HTMLLIElement>) => {
      if (!settings.hoverPreviews) return;
      const metrics = activeRowRef.current;
      if (!metrics || metrics.itemId !== id) return;
      const x = computeCorridorX(metrics, e.clientX);
      const y = metrics.y;
      pointerPosRef.current = { x, y };
      const el = previewAnchorRef.current;
      if (el) {
        if (performance.now() >= rowSwitchUntilRef.current) {
          el.dataset.tracking = "true";
        }
        el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      }
    },
    [settings.hoverPreviews]
  );

  const handleHoverLeave = useCallback(
    (id: number) => {
      if (hoveredIdRef.current !== id) return;
      clearPreviewTimers();
      closeGraceTimerRef.current = window.setTimeout(() => {
        closeGraceTimerRef.current = null;
        hoveredIdRef.current = null;
        setPreviewOpen(false);
        unmountTimerRef.current = window.setTimeout(() => {
          unmountTimerRef.current = null;
          activeRowRef.current = null;
          setDisplayItem(null);
          setImage({ ready: null, backdrop: null });
        }, FADE_OUT_MS);
      }, CLOSE_GRACE_MS);
    },
    [clearPreviewTimers]
  );

  const preview = settings.hoverPreviews && displayItem && typeof document !== "undefined" &&
    createPortal(
      <div ref={previewAnchorRef} className={styles.previewAnchor}>
        <div
          className={styles.preview}
          data-state={previewOpen ? "open" : "closing"}
        >
          <PreviewFrame
            displayItem={displayItem}
            backdropPath={backdropPath}
            hoverThumbnailPath={hoverThumbnailPath}
            effectiveHoverStatus={effectiveHoverStatus}
            showLoadingOverlay={showLoadingOverlay}
            onReady={(path) => {
              setHoverStatus("ready");
              setImage((prev) => ({ ...prev, ready: path }));
              const src = displayItem?.shot
                ? (displayItem.shot_source ?? "agent")
                : "derived";
              if (hoverStartedAtRef.current > 0) {
                recordPreviewLoad(src, performance.now() - hoverStartedAtRef.current);
                hoverStartedAtRef.current = 0;
              }
              if (
                displayItem &&
                !shownHoverIdsRef.current.has(displayItem.id)
              ) {
                shownHoverIdsRef.current.add(displayItem.id);
                clarityEvent("hover_preview_shown");
              }
            }}
            onMissing={() => {
              setHoverStatus("missing");
              const src = displayItem?.shot
                ? (displayItem.shot_source ?? "agent")
                : "derived";
              recordPreviewError(src);
              hoverStartedAtRef.current = 0;
            }}
          />
        </div>
      </div>,
      document.body
    );
  return { handleHoverEnter, handleHoverMove, handleHoverLeave, preview };
}

function useLightbox(visibleEntries: { item: HNItem; rank: number }[]) {
  const shotStories = useMemo(() => {
    const result: Array<{ item: HNItem; rank: number; shotUrl: string }> = [];
    for (const { item, rank } of visibleEntries) {
      if (!item.shot) continue;
      result.push({
        item,
        rank,
        shotUrl: `${R2_BUCKET_URL}/${item.shot}`,
      });
    }
    return result;
  }, [visibleEntries]);

  const [lightboxId, setLightboxId] = useState<number | null>(null);
  const [zoomed, setZoomed] = useState(false);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const shotScrollRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLButtonElement | null>(null);
  const instantOpenRef = useRef(false);
  useDialogBackdrop(dialogRef, true);
  const tapStart = useRef<{ x: number; y: number; multi: boolean } | null>(null);
  const activePointers = useRef(0);
  const swipedRef = useRef(false);
  const zoomAnchor = useRef<{
    rx: number;
    ry: number;
    px: number;
    py: number;
  } | null>(null);

  const activeLightboxIndex = useMemo(() => {
    if (lightboxId === null) return -1;
    return shotStories.findIndex((entry) => entry.item.id === lightboxId);
  }, [shotStories, lightboxId]);

  const activeLightbox =
    activeLightboxIndex >= 0 ? shotStories[activeLightboxIndex] : null;

  const handleOpenLightbox = useCallback(
    (
      id: number,
      triggerEl: HTMLButtonElement | null,
      instant: boolean,
      trigger: LightboxTrigger
    ) => {
      returnFocusRef.current = triggerEl;
      instantOpenRef.current = instant;
      setZoomed(false);
      setLightboxId(id);
      clarityTag("lightbox_trigger", trigger);
      clarityEvent("lightbox_open");
    },
    []
  );

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (activeLightbox && !dialog.open) {
      dialog.toggleAttribute("data-instant", instantOpenRef.current);
      dialog.showModal();
      shotScrollRef.current?.focus({ preventScroll: true });
    } else if (!activeLightbox && dialog.open) {
      dialog.close();
    }
  }, [activeLightbox]);

  useLayoutEffect(() => {
    const el = shotScrollRef.current;
    const a = zoomAnchor.current;
    zoomAnchor.current = null;
    if (!el || !a) return;
    el.scrollLeft = a.rx * el.scrollWidth - a.px;
    el.scrollTop = a.ry * el.scrollHeight - a.py;
  }, [zoomed]);

  const setZoom = (next: boolean, px?: number, py?: number) => {
    const el = shotScrollRef.current;
    if (next === zoomed || !el) return;
    clarityEvent(next ? "lightbox_zoom_in" : "lightbox_zoom_out");
    if (el.scrollWidth <= 0 || el.scrollHeight <= 0) {
      setZoomed(next);
      return;
    }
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

  const navigateLightbox = (delta: -1 | 1) => {
    if (activeLightboxIndex < 0) return;
    const nextIndex = activeLightboxIndex + delta;
    if (nextIndex < 0 || nextIndex >= shotStories.length) return;
    clarityEvent(delta > 0 ? "lightbox_swipe_next" : "lightbox_swipe_prev");
    zoomAnchor.current = null;
    setZoomed(false);
    setLightboxId(shotStories[nextIndex].item.id);
    if (shotScrollRef.current) {
      shotScrollRef.current.scrollLeft = 0;
      shotScrollRef.current.scrollTop = 0;
    }
  };

  const activeDomain =
    activeLightbox?.item.domain || "news.ycombinator.com";
  const dialog = (
    <dialog
      ref={dialogRef}
      className={styles.shotDialog}
      aria-label={
        activeLightbox ? `Preview of ${activeDomain}` : "Page preview"
      }
      aria-describedby="shot-lightbox-hint"
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          navigateLightbox(-1);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          navigateLightbox(1);
        }
      }}
      onClose={() => {
        setLightboxId(null);
        setZoomed(false);
        activePointers.current = 0;
        tapStart.current = null;
        swipedRef.current = false;
        // Safari does not focus buttons on tap, so native focus return is
        // unreliable. Always hand focus back to the trigger button.
        returnFocusRef.current?.focus({ preventScroll: true });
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
        aria-describedby="shot-lightbox-hint"
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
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
            swipedRef.current = false;
          }
        }}
        onPointerUp={(e) => {
          activePointers.current = Math.max(0, activePointers.current - 1);
          const start = tapStart.current;
          if (!zoomed && start && !start.multi) {
            const dx = e.clientX - start.x;
            const dy = e.clientY - start.y;
            if (
              Math.abs(dx) >= SWIPE_THRESHOLD &&
              Math.abs(dx) > Math.abs(dy)
            ) {
              swipedRef.current = true;
              tapStart.current = null;
              navigateLightbox(dx < 0 ? 1 : -1);
            }
          }
        }}
        onPointerCancel={() => {
          activePointers.current = Math.max(0, activePointers.current - 1);
          tapStart.current = null;
          swipedRef.current = false;
        }}
      >
        {activeLightbox && (
          <Image
            key={activeLightbox.shotUrl}
            src={activeLightbox.shotUrl}
            alt={`Screenshot of ${activeDomain}`}
            width={1280}
            height={720}
            loading="eager"
            draggable={false}
            onClick={(e) => {
              if (swipedRef.current) {
                swipedRef.current = false;
                return;
              }
              const start = tapStart.current;
              tapStart.current = null;
              // detail 0 is a synthetic click; pointer clicks need a clean tap.
              if (
                e.detail !== 0 &&
                (!start ||
                  start.multi ||
                  Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8)
              ) {
                return;
              }
              const box = shotScrollRef.current?.getBoundingClientRect();
              if (!box) return;
              setZoom(!zoomed, e.clientX - box.left, e.clientY - box.top);
            }}
          />
        )}
      </div>

      {activeLightbox && (
        <LightboxBar activeLightbox={activeLightbox} close={() => dialogRef.current?.close()} />
      )}
    </dialog>
  );
  return { dialog, handleOpenLightbox, activeLightbox };
}

function useHiddenStories() {
  const [undoHidden, setUndoHidden] = useState<{ id: number; title: string } | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) {
        window.clearTimeout(undoTimerRef.current);
      }
    };
  }, []);

  const handleHideStory = useCallback((item: HNItem) => {
    if (!hideStory(item.id)) return;
    setUndoHidden({ id: item.id, title: item.title });
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
    }
    undoTimerRef.current = window.setTimeout(() => {
      undoTimerRef.current = null;
      setUndoHidden(null);
    }, 6000);
  }, []);

  const handleUnhideStory = useCallback((item: HNItem) => {
    unhideStory(item.id);
    setUndoHidden((prev) => (prev?.id === item.id ? null : prev));
  }, []);

  const clearUndoToast = useCallback(() => {
    setUndoHidden(null);
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  const handleUndoHide = useCallback(() => {
    if (!undoHidden) return;
    unhideStory(undoHidden.id);
    clearUndoToast();
  }, [undoHidden, clearUndoToast]);
  return { undoHidden, handleHideStory, handleUnhideStory, clearUndoToast, handleUndoHide };
}

function EmptyFilter({ query, hideRead, count, clearQuery, showHidden }: {
  query: string;
  hideRead: boolean;
  count: number;
  clearQuery: () => void;
  showHidden: () => void;
}) {
  const allRead = !query && hideRead;
  return (
    <div className={styles.emptyFilter}>
      <p>{allRead ? `You have read all ${count} loaded stories in this feed.` : "No stories match your current filter."}</p>
      <button
        type="button"
        className={styles.resetFilterBtn}
        onClick={query ? clearQuery : allRead ? () => setHideRead(false) : showHidden}
      >
        {query ? "Clear search filter" : allRead ? "Show read stories" : "Show hidden/muted stories"}
      </button>
    </div>
  );
}

function usePreviewSource(displayItem: HNItem | null) {
  const [derivedShot, setDerivedShot] = useState<{
    itemId: number;
    key: string | null;
  } | null>(null);
  useEffect(() => {
    if (!displayItem || displayItem.shot) return;
    let cancelled = false;
    const itemUrl =
      displayItem.url || `https://news.ycombinator.com/item?id=${displayItem.id}`;
    shotKeyForUrl(itemUrl).then((key) => {
      if (!cancelled) {
        setDerivedShot({ itemId: displayItem.id, key });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [displayItem]);

  const derivedResolvedForHovered =
    displayItem !== null &&
    !displayItem.shot &&
    derivedShot?.itemId === displayItem.id;
  const activeHoverKey = displayItem
    ? displayItem.shot ?? (derivedResolvedForHovered ? derivedShot.key : null)
    : null;
  const hoverThumbnailPath = activeHoverKey
    ? `${R2_BUCKET_URL}/${activeHoverKey}`
    : null;

  const statusToken = `${displayItem?.id ?? ""}|${activeHoverKey ?? ""}|${
    displayItem?.shot ? "published" : "derived"
  }`;
  return { derivedResolvedForHovered, activeHoverKey, hoverThumbnailPath, statusToken };
}

function PreviewOverlay({ loading, domain }: { loading: boolean; domain?: string }) {
  return (
    <div className={styles.previewOverlay}>
      {loading ? (
        <>
          <span className={styles.shimmer} aria-hidden="true" />
          <span className={styles.previewLabel}>
            Loading preview
          </span>
        </>
      ) : (
        <span className={styles.previewLabel}>
          No preview yet
          <span className={styles.previewSub}>
            Capture queued ·{" "}
            {domain || "news.ycombinator.com"}
          </span>
        </span>
      )}
    </div>
  );
}

function LightboxBar({ activeLightbox, close }: {
  activeLightbox: { item: HNItem; rank: number };
  close: () => void;
}) {
  const settings = useSettings();
  const activeDomain = activeLightbox.item.domain || "news.ycombinator.com";
  const activeIsSelfPost = isHnItemUrl(activeLightbox.item.url);
  const activeCommentsUrl = `/item?id=${activeLightbox.item.id}`;
  const activeArticleUrl = activeIsSelfPost ? activeCommentsUrl : activeLightbox.item.url!;
  return (
    <div className={styles.shotDialogBar}>
      <div className={styles.shotDialogMeta}>
        <span className={styles.shotDialogTitle}>
          #{activeLightbox.rank} · {activeDomain}
        </span>
        <span id="shot-lightbox-hint" className={styles.shotDialogHint}>
          Tap to zoom · Swipe to browse
        </span>
      </div>
      <div className={styles.shotDialogActions}>
        {activeIsSelfPost ? (
          <Link
            href={activeArticleUrl}
            className={styles.shotDialogLink}
            onClick={() => {
              markAsRead(activeLightbox.item.id);
              clarityEvent("lightbox_open_article");
              close();
            }}
          >
            Post
          </Link>
        ) : (
          <a
            href={activeArticleUrl}
            target={settings.openInNewTab ? "_blank" : undefined}
            rel={settings.openInNewTab ? "noopener noreferrer" : undefined}
            className={styles.shotDialogLink}
            onClick={() => {
              markAsRead(activeLightbox.item.id);
              clarityEvent("lightbox_open_article");
            }}
          >
            Article
          </a>
        )}
        <Link
          href={activeCommentsUrl}
          className={styles.shotDialogLink}
          onClick={() => {
            markAsRead(activeLightbox.item.id);
            clarityEvent("lightbox_open_comments");
            close();
          }}
        >
          Comments
        </Link>
      </div>
    </div>
  );
}

function PreviewFrame({
  displayItem, backdropPath, hoverThumbnailPath, effectiveHoverStatus,
  showLoadingOverlay, onReady, onMissing,
}: {
  displayItem: HNItem;
  backdropPath: string | null;
  hoverThumbnailPath: string | null;
  effectiveHoverStatus: "ready" | "loading" | "missing";
  showLoadingOverlay: boolean;
  onReady: (path: string) => void;
  onMissing: () => void;
}) {
  const { previewSize } = useSettings();
  const { width: previewW, height: previewH } = PREVIEW_DIMENSIONS[previewSize];
  return (
    <div
      className={styles.previewFrame}
      style={
        {
          "--preview-w": `${previewW}px`,
          "--preview-h": `${previewH}px`,
        } as React.CSSProperties
      }
    >
      {backdropPath &&
        backdropPath !== hoverThumbnailPath &&
        effectiveHoverStatus !== "missing" &&
        !showLoadingOverlay && (
          <Image
            src={backdropPath}
            alt=""
            aria-hidden="true"
            width={previewW}
            height={previewH}
            loading="eager"
            className={styles.previewImgPrev}
          />
        )}

      {hoverThumbnailPath && effectiveHoverStatus !== "missing" && (
        <Image
          key={hoverThumbnailPath}
          src={hoverThumbnailPath}
          alt=""
          aria-hidden="true"
          width={previewW}
          height={previewH}
          loading="eager"
          onLoad={() => onReady(hoverThumbnailPath)}
          onError={onMissing}
          data-state={effectiveHoverStatus}
          className={styles.previewImg}
        />
      )}

      {(showLoadingOverlay || effectiveHoverStatus === "missing") && (
        <PreviewOverlay loading={showLoadingOverlay} domain={displayItem.domain} />
      )}
    </div>
  );
}
