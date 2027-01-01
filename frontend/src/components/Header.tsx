"use client";

import { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Search,
  X,
  Image as ImageIcon,
  List,
  Settings,
  ArrowLeft,
  Bookmark,
} from 'lucide-react';
import styles from './Header.module.css';
import { SITE_NAME } from '@/config';
import { clarityEvent, clarityTag } from '@/lib/clarity';
import { useSettings, updateSetting, type MobileViewMode } from '@/lib/settings';
import { useBookmarks } from '@/lib/bookmarks';

export type { MobileViewMode } from '@/lib/settings';

const NAV = [
  { label: 'new', href: '/new' },
  { label: 'past', href: '/past' },
  { label: 'best', href: '/best' },
  { label: 'ask', href: '/ask' },
  { label: 'show', href: '/show' },
  { label: 'jobs', href: '/jobs' },
] as const;

const MOBILE_NAV = [
  { label: 'top', href: '/' },
  ...NAV,
  { label: 'saved', href: '/saved' },
] as const;

export default function Header() {
  const pathname = usePathname();
  const normalizedPath = (pathname ?? '').replace(/\/$/, '') || '/';
  const isSettingsPage = normalizedPath === '/settings';
  const isSavedPage = normalizedPath === '/saved';
  const isFeedPage =
    normalizedPath === '/' ||
    NAV.some((item) => item.href === normalizedPath);

  const [searchOpen, setSearchOpen] = useState(false);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);

  const { mobileView } = useSettings();
  const bookmarks = useBookmarks();

  const handleSearchSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const q = String(formData.get('q') ?? '').trim();
    clarityEvent('search_submit_header');
    setSearchOpen(false);
    // Load the document again: Clarity must not run on the search page, see initClarity.
    window.location.assign(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/search/?q=${encodeURIComponent(q)}`);
  };

  const setMobileView = (next: MobileViewMode) => {
    if (next === mobileView) return;
    updateSetting('mobileView', next);
    clarityEvent(
      next === 'previews' ? 'view_toggle_previews' : 'view_toggle_compact'
    );
  };

  useEffect(() => {
    if (searchOpen) {
      mobileSearchInputRef.current?.focus();
    }
  }, [searchOpen]);

  return (
    <header className={styles.header} data-clarity-unmask="true">
      <div className={styles.container}>
        <Link href="/" className={styles.logoLink}>
          <div className={styles.logoIcon} aria-hidden="true">
            <span className={styles.logoMark}>Y</span>
          </div>
          <div className={styles.logoText}>
            <h1 className={styles.title}>{SITE_NAME}</h1>
          </div>
        </Link>

        <nav className={styles.nav} aria-label="Hacker News sections">
          {NAV.map(({ label, href }) => {
            const isActive = normalizedPath === href;
            return (
              <Link
                key={label}
                href={href}
                className={styles.navLink}
                aria-current={isActive ? 'page' : undefined}
                data-active={isActive ? 'true' : undefined}
                onClick={() => {
                  clarityTag('nav_section', label);
                  clarityEvent('nav_section_click');
                }}
              >
                {label}
              </Link>
            );
          })}
        </nav>

        <div className={styles.actions}>
          {isFeedPage && (
            <div
              className={styles.viewToggle}
              role="group"
              aria-label="Mobile story layout"
            >
              <button
                type="button"
                className={styles.viewToggleBtn}
                data-active={mobileView === 'previews' || undefined}
                aria-label="Previews view"
                title="Previews"
                aria-pressed={mobileView === 'previews'}
                onClick={() => setMobileView('previews')}
              >
                <ImageIcon size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={styles.viewToggleBtn}
                data-active={mobileView === 'compact' || undefined}
                aria-label="Compact view"
                title="Compact"
                aria-pressed={mobileView === 'compact'}
                onClick={() => setMobileView('compact')}
              >
                <List size={16} aria-hidden="true" />
              </button>
            </div>
          )}

          <button
            type="button"
            className={styles.searchToggle}
            aria-label={searchOpen ? 'Close search' : 'Open search'}
            aria-expanded={searchOpen}
            aria-controls="mobile-search-bar"
            onClick={() => {
              clarityEvent('mobile_search_toggle');
              setSearchOpen((prev) => !prev);
            }}
          >
            {searchOpen ? (
              <X size={18} aria-hidden="true" />
            ) : (
              <Search size={18} aria-hidden="true" />
            )}
          </button>

          <form
            className={styles.search}
            role="search"
            data-clarity-mask="true"
            onSubmit={handleSearchSubmit}
          >
            <Search size={14} className={styles.searchIcon} aria-hidden="true" />
            <input
              type="search"
              name="q"
              enterKeyHint="search"
              aria-label="Search Hacker News"
              placeholder="Search..."
              className={styles.searchInput}
            />
          </form>

          <Link
            href="/saved"
            className={styles.savedBtn}
            aria-current={isSavedPage ? 'page' : undefined}
            data-active={isSavedPage ? 'true' : undefined}
            aria-label={
              bookmarks.length > 0
                ? `Saved stories (${bookmarks.length})`
                : 'Saved stories'
            }
            title="Saved stories"
            onClick={() => {
              setSearchOpen(false);
              clarityEvent('saved_open');
            }}
          >
            <Bookmark
              size={16}
              fill={isSavedPage ? 'currentColor' : 'none'}
              aria-hidden="true"
            />
            {bookmarks.length > 0 && (
              <span className={styles.savedBadge} aria-hidden="true">
                {bookmarks.length}
              </span>
            )}
          </Link>

          {isSettingsPage ? (
            <Link
              href="/"
              className={styles.settingsBtn}
              data-active="true"
              aria-label="Back to feed"
              title="Back to feed"
              onClick={() => clarityEvent('settings_back_to_feed')}
            >
              <ArrowLeft size={17} aria-hidden="true" />
            </Link>
          ) : (
            <Link
              href="/settings"
              className={styles.settingsBtn}
              aria-label="Settings"
              title="Settings"
              onClick={() => {
                setSearchOpen(false);
                clarityEvent('settings_open');
              }}
            >
              <Settings size={17} aria-hidden="true" />
            </Link>
          )}
        </div>
      </div>

      {!isSettingsPage && (
        <nav className={styles.mobileNav} aria-label="Hacker News sections">
          {MOBILE_NAV.map(({ label, href }) => {
            const isActive = normalizedPath === href;
            return (
              <Link
                key={label}
                href={href}
                className={styles.mobileNavLink}
                aria-current={isActive ? 'page' : undefined}
                data-active={isActive ? 'true' : undefined}
                onClick={() => {
                  setSearchOpen(false);
                  clarityTag('nav_section', label);
                  clarityEvent('nav_section_click');
                }}
              >
                {label}
              </Link>
            );
          })}
        </nav>
      )}

      {searchOpen && (
        <div id="mobile-search-bar" className={styles.mobileSearchDrawer}>
          <form
            className={styles.mobileSearchForm}
            role="search"
            data-clarity-mask="true"
            onSubmit={handleSearchSubmit}
          >
            <Search size={16} className={styles.searchIcon} aria-hidden="true" />
            <input
              ref={mobileSearchInputRef}
              type="search"
              name="q"
              enterKeyHint="search"
              aria-label="Search Hacker News"
              placeholder="Search Hacker News..."
              className={styles.mobileSearchInput}
            />
            <button type="submit" className={styles.mobileSearchSubmit}>
              Go
            </button>
          </form>
        </div>
      )}
    </header>
  );
}
