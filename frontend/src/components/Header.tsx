"use client";

import { useState, useRef, useEffect, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Terminal, Search, X, Image as ImageIcon, List } from 'lucide-react';
import styles from './Header.module.css';
import { SITE_NAME } from '@/config';
import { clarityEvent, clarityTag } from '@/lib/clarity';

export type MobileViewMode = 'previews' | 'compact';

const VIEW_STORAGE_KEY = 'betterhacker:mobile-view';
const VIEW_CHANGE_EVENT = 'betterhacker:view-change';

const NAV = [
  { label: 'new', href: 'https://news.ycombinator.com/newest' },
  { label: 'past', href: 'https://news.ycombinator.com/front' },
  { label: 'comments', href: 'https://news.ycombinator.com/newcomments' },
  { label: 'ask', href: 'https://news.ycombinator.com/ask' },
  { label: 'show', href: 'https://news.ycombinator.com/show' },
  { label: 'jobs', href: 'https://news.ycombinator.com/jobs' },
  { label: 'submit', href: 'https://news.ycombinator.com/submit' },
];

function subscribeMobileView(callback: () => void) {
  window.addEventListener(VIEW_CHANGE_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(VIEW_CHANGE_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

function getMobileViewSnapshot(): MobileViewMode {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === 'compact'
      ? 'compact'
      : 'previews';
  } catch {
    return 'previews';
  }
}

function getMobileViewServerSnapshot(): MobileViewMode {
  return 'previews';
}

export default function Header() {
  const [searchOpen, setSearchOpen] = useState(false);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);

  const mobileView = useSyncExternalStore(
    subscribeMobileView,
    getMobileViewSnapshot,
    getMobileViewServerSnapshot
  );

  const setMobileView = (next: MobileViewMode) => {
    if (next === mobileView) return;
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Storage unavailable (private browsing or quota); still notify listeners.
    }
    window.dispatchEvent(new CustomEvent(VIEW_CHANGE_EVENT, { detail: next }));
    clarityEvent(
      next === 'previews' ? 'view_toggle_previews' : 'view_toggle_compact'
    );
    clarityTag('mobile_view', next);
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
          {NAV.map(({ label, href }) => (
            <a
              key={label}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.navLink}
              onClick={() => {
                clarityTag('nav_section', label);
                clarityEvent('nav_section_click');
              }}
            >
              {label}
            </a>
          ))}
        </nav>

        <div className={styles.actions}>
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
            action="https://hn.algolia.com/"
            method="get"
            target="_blank"
            rel="noopener noreferrer"
            data-clarity-mask="true"
            onSubmit={() => clarityEvent('search_submit_header')}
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

          <a
            className={styles.loginBtn}
            href="https://news.ycombinator.com/login"
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => clarityEvent('login_click')}
          >
            <Terminal size={14} aria-hidden="true" />
            <span>Login</span>
          </a>
        </div>
      </div>

      {searchOpen && (
        <div id="mobile-search-bar" className={styles.mobileSearchDrawer}>
          <form
            className={styles.mobileSearchForm}
            action="https://hn.algolia.com/"
            method="get"
            target="_blank"
            rel="noopener noreferrer"
            data-clarity-mask="true"
            onSubmit={() => clarityEvent('search_submit_header')}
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
