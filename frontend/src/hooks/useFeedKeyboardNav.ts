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
  onOpenPreview: (item: HNItem) => void;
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

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

function hasOtherOpenDialog(helpDialogOpen: boolean): boolean {
  if (typeof document === 'undefined') return false;
  const openDialogs = document.querySelectorAll('dialog[open]');
  if (helpDialogOpen) return openDialogs.length > 1;
  return openDialogs.length > 0;
}

export function useFeedKeyboardNav({
  items,
  openInNewTab,
  onOpenPreview,
  disabled = false,
}: UseFeedKeyboardNavOptions) {
  const router = useRouter();
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [helpOpen, setHelpOpen] = useState(false);

  const chordRef = useRef<{ key: string; at: number } | null>(null);
  const itemsRef = useRef(items);
  const selectedRef = useRef(selectedIndex);
  const helpOpenRef = useRef(helpOpen);
  const openInNewTabRef = useRef(openInNewTab);
  const onOpenPreviewRef = useRef(onOpenPreview);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    selectedRef.current = selectedIndex;
  }, [selectedIndex]);

  useEffect(() => {
    helpOpenRef.current = helpOpen;
  }, [helpOpen]);

  useEffect(() => {
    openInNewTabRef.current = openInNewTab;
  }, [openInNewTab]);

  useEffect(() => {
    onOpenPreviewRef.current = onOpenPreview;
  }, [onOpenPreview]);

  useEffect(() => {
    const onOpenShortcuts = () => setHelpOpen(true);
    window.addEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
    return () => {
      window.removeEventListener(OPEN_SHORTCUTS_EVENT, onOpenShortcuts);
    };
  }, []);

  // Clamp selection if the list shrinks
  const effectiveSelectedIndex =
    selectedIndex >= items.length ? items.length - 1 : selectedIndex;

  useEffect(() => {
    if (effectiveSelectedIndex < 0) return;
    const el = document.querySelector<HTMLElement>(
      `[data-story-index="${effectiveSelectedIndex}"]`
    );
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [effectiveSelectedIndex]);

  useEffect(() => {
    if (disabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      if (hasOtherOpenDialog(helpOpenRef.current)) return;

      const key = e.key;

      // '?' toggles shortcut help dialog
      if (key === '?') {
        e.preventDefault();
        setHelpOpen((prev) => {
          const next = !prev;
          if (next) clarityEvent('keyboard_help_open');
          return next;
        });
        return;
      }

      if (key === 'Escape') {
        if (helpOpenRef.current) {
          e.preventDefault();
          setHelpOpen(false);
          return;
        }
        if (selectedRef.current >= 0) {
          e.preventDefault();
          setSelectedIndex(-1);
        }
        return;
      }

      if (helpOpenRef.current) return;

      // Handle second key of `g <section>` chord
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
        const input = document.querySelector<HTMLInputElement>(
          'header input[type="search"]'
        );
        if (input) {
          e.preventDefault();
          input.focus();
          input.select();
          clarityEvent('keyboard_focus_search');
        }
        return;
      }

      const list = itemsRef.current;
      if (list.length === 0) return;

      if (key === 'j' || key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => {
          const next = prev < 0 ? 0 : Math.min(list.length - 1, prev + 1);
          return next;
        });
        return;
      }

      if (key === 'k' || key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => {
          if (prev <= 0) return 0;
          return prev - 1;
        });
        return;
      }

      const activeIdx =
        selectedRef.current >= list.length
          ? list.length - 1
          : selectedRef.current;
      if (activeIdx < 0) return;
      const item = list[activeIdx];
      if (!item) return;

      if (key === 'o' || (key === 'Enter' && e.target === document.body)) {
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
        onOpenPreviewRef.current(item);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled, router]);

  return {
    selectedIndex: effectiveSelectedIndex,
    setSelectedIndex,
    helpOpen,
    setHelpOpen,
  };
}
