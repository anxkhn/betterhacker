"use client";

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { HNItem } from '@/hn-api';
import { isHnItemUrl } from '@/hn-api';
import { clarityEvent } from '@/lib/clarity';

export const OPEN_SHORTCUTS_EVENT = 'betterhacker:open-shortcuts';

interface UseFeedKeyboardNavOptions {
  items: readonly HNItem[];
  openInNewTab: boolean;
  onOpenPreview: (item: HNItem, triggerEl: HTMLButtonElement | null) => void;
  disabled?: boolean;
}

const FEED_CHORD_ROUTES: Record<string, string> = {
  t: '/',
  n: '/new',
  b: '/best',
  a: '/ask',
  s: '/show',
  j: '/jobs',
};

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

function hasOpenDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return document.querySelectorAll('dialog[open]').length > 0;
}

function focusVisibleSearch(): boolean {
  const headerInputs = Array.from(
    document.querySelectorAll<HTMLInputElement>('header input[type="search"]')
  );
  const visibleHeaderInput = headerInputs.find((el) => el.offsetParent !== null);
  if (visibleHeaderInput) {
    visibleHeaderInput.focus();
    visibleHeaderInput.select();
    return true;
  }

  const mobileToggle = document.querySelector<HTMLButtonElement>(
    'button[aria-controls="mobile-search-bar"]'
  );
  if (mobileToggle && mobileToggle.offsetParent !== null) {
    mobileToggle.click();
    return true;
  }

  const footerInput = document.getElementById('footer-search');
  if (footerInput instanceof HTMLInputElement && footerInput.offsetParent !== null) {
    footerInput.focus();
    footerInput.select();
    return true;
  }

  return false;
}

/**
 * Global keyboard shortcuts active on every route:
 * - `?`: toggle keyboard shortcuts help dialog
 * - `/`: focus visible search input (or open mobile search drawer)
 * - `g` then `t`/`n`/`b`/`a`/`s`/`j`: jump to feed section
 */
export function useGlobalKeyboardShortcuts() {
  const router = useRouter();
  const [helpOpen, setHelpOpen] = useState(false);
  const helpOpenRef = useRef(helpOpen);
  const chordRef = useRef<{ key: string; at: number } | null>(null);

  useEffect(() => {
    helpOpenRef.current = helpOpen;
  }, [helpOpen]);

  useEffect(() => {
    const onOpenShortcuts = () => setHelpOpen(true);
    window.addEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
    return () => {
      window.removeEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      const openDialogs = document.querySelectorAll('dialog[open]').length;
      const otherDialogOpen = helpOpenRef.current ? openDialogs > 1 : openDialogs > 0;
      if (otherDialogOpen) return;

      const key = e.key;

      if (key === '?') {
        chordRef.current = null;
        e.preventDefault();
        setHelpOpen((prev) => {
          const next = !prev;
          if (next) clarityEvent('keyboard_help_open');
          return next;
        });
        return;
      }

      if (key === 'Escape') {
        chordRef.current = null;
        if (helpOpenRef.current) {
          e.preventDefault();
          setHelpOpen(false);
        }
        return;
      }

      if (helpOpenRef.current) return;

      const chord = chordRef.current;
      if (chord && chord.key === 'g' && performance.now() - chord.at < 900) {
        chordRef.current = null;
        const route = FEED_CHORD_ROUTES[key.toLowerCase()];
        if (route) {
          e.preventDefault();
          clarityEvent('keyboard_nav_feed');
          router.push(route);
          return;
        }
      } else {
        chordRef.current = null;
      }

      if (key === 'g') {
        chordRef.current = { key: 'g', at: performance.now() };
        return;
      }

      if (key === '/') {
        if (focusVisibleSearch()) {
          e.preventDefault();
          clarityEvent('keyboard_focus_search');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [router]);

  return { helpOpen, setHelpOpen };
}

/**
 * Feed-level vim story navigation (`j`/`k`, `o`/`Enter`, `c`, `p`, `Escape`).
 */
export function useFeedKeyboardNav({
  items,
  openInNewTab,
  onOpenPreview,
  disabled = false,
}: UseFeedKeyboardNavOptions) {
  const router = useRouter();
  const [selectedIndex, setSelectedIndex] = useState(-1);

  const itemsRef = useRef(items);
  const selectedRef = useRef(selectedIndex);
  const openInNewTabRef = useRef(openInNewTab);
  const onOpenPreviewRef = useRef(onOpenPreview);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const effectiveSelectedIndex =
    selectedIndex >= items.length ? items.length - 1 : selectedIndex;

  useEffect(() => {
    selectedRef.current = effectiveSelectedIndex;
  }, [effectiveSelectedIndex]);

  useEffect(() => {
    openInNewTabRef.current = openInNewTab;
  }, [openInNewTab]);

  useEffect(() => {
    onOpenPreviewRef.current = onOpenPreview;
  }, [onOpenPreview]);

  useEffect(() => {
    if (effectiveSelectedIndex < 0) return;
    const el = document.querySelector<HTMLElement>(
      `[data-story-index="${effectiveSelectedIndex}"]`
    );
    if (!el) return;
    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;
    el.scrollIntoView({
      block: 'nearest',
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
    });
    el.focus({ preventScroll: true });
  }, [effectiveSelectedIndex]);

  useEffect(() => {
    if (disabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      if (hasOpenDialog()) return;

      const key = e.key;

      if (key === 'Escape') {
        if (selectedRef.current >= 0) {
          e.preventDefault();
          setSelectedIndex(-1);
        }
        return;
      }

      const list = itemsRef.current;
      if (list.length === 0) return;

      if (key === 'j') {
        e.preventDefault();
        setSelectedIndex((prev) => {
          const clamped = prev >= list.length ? list.length - 1 : prev;
          return clamped < 0 ? 0 : Math.min(list.length - 1, clamped + 1);
        });
        return;
      }

      if (key === 'k') {
        e.preventDefault();
        setSelectedIndex((prev) => {
          const clamped = prev >= list.length ? list.length - 1 : prev;
          return clamped <= 0 ? 0 : clamped - 1;
        });
        return;
      }

      const activeIdx = selectedRef.current;
      if (activeIdx < 0 || activeIdx >= list.length) return;
      const item = list[activeIdx];
      if (!item) return;

      const targetIsSelectedRow =
        e.target instanceof HTMLElement &&
        e.target.getAttribute('data-story-index') === String(activeIdx);

      if (key === 'o' || (key === 'Enter' && (e.target === document.body || targetIsSelectedRow))) {
        e.preventDefault();
        clarityEvent('keyboard_open_story');
        if (!item.url || isHnItemUrl(item.url)) {
          router.push(`/item?id=${item.id}`);
        } else if (openInNewTabRef.current) {
          window.open(item.url, '_blank', 'noopener,noreferrer');
        } else {
          window.location.assign(item.url);
        }
        return;
      }

      if (key === 'c') {
        e.preventDefault();
        clarityEvent('keyboard_open_comments');
        router.push(`/item?id=${item.id}`);
        return;
      }

      if (key === 'p' && item.shot) {
        e.preventDefault();
        clarityEvent('keyboard_open_preview');
        const rowEl = document.querySelector<HTMLElement>(
          `[data-story-index="${activeIdx}"]`
        );
        const previewBtn =
          rowEl?.querySelector<HTMLButtonElement>('button[aria-label^="Open screenshot preview"]') ??
          null;
        onOpenPreviewRef.current(item, previewBtn);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled, router]);

  return {
    selectedIndex: effectiveSelectedIndex,
    setSelectedIndex,
  };
}
