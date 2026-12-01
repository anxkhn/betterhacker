"use client";

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bookmark, Download, Upload, Trash2 } from 'lucide-react';
import StoryList from '@/components/StoryList';
import {
  clearBookmarks,
  exportBookmarksJson,
  importBookmarksJson,
  useBookmarks,
} from '@/lib/bookmarks';
import { clarityEvent, initClarity } from '@/lib/clarity';
import styles from './page.module.css';

export default function SavedView() {
  const bookmarks = useBookmarks();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    initClarity();
    clarityEvent('saved_page_view');
  }, []);

  const handleExport = () => {
    const json = exportBookmarksJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `betterhacker-bookmarks-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    clarityEvent('bookmarks_export');
    setStatusMsg(`Exported ${bookmarks.length} saved ${bookmarks.length === 1 ? 'story' : 'stories'}.`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const { added, total } = importBookmarksJson(text);
      setStatusMsg(`Imported ${added} new ${added === 1 ? 'story' : 'stories'} (${total} total).`);
    } catch (err) {
      setStatusMsg(
        err instanceof Error ? `Import failed: ${err.message}` : 'Import failed: invalid JSON file.'
      );
    }
  };

  const handleClear = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    clearBookmarks();
    setConfirmClear(false);
    setStatusMsg('Cleared all saved stories.');
  };

  return (
    <div className={styles.page} data-clarity-unmask="true">
      <div className={styles.topBar}>
        <Link href="/" className={styles.backLink}>
          <span aria-hidden="true">←</span>
          <span>BACK TO FEED</span>
        </Link>

        <div className={styles.topActions}>
          <button
            type="button"
            className={styles.actionBtn}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={13} aria-hidden="true" />
            <span>IMPORT</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className={styles.hiddenInput}
            aria-label="Import bookmarks JSON"
            onChange={handleImportFile}
          />

          <button
            type="button"
            className={styles.actionBtn}
            disabled={bookmarks.length === 0}
            onClick={handleExport}
          >
            <Download size={13} aria-hidden="true" />
            <span>EXPORT JSON</span>
          </button>

          {bookmarks.length > 0 && (
            <button
              type="button"
              className={styles.actionBtn}
              data-danger={confirmClear ? 'true' : undefined}
              onClick={handleClear}
              onBlur={() => setConfirmClear(false)}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>{confirmClear ? 'CONFIRM CLEAR' : 'CLEAR ALL'}</span>
            </button>
          )}
        </div>
      </div>

      <header className={styles.header}>
        <h1 className={styles.heading}>
          SAVED STORIES{' '}
          <span className={styles.count}>({bookmarks.length})</span>
        </h1>
        <p className={styles.subtitle}>
          Stored locally in this browser. Export to JSON anytime to back up or move devices.
        </p>
      </header>

      {statusMsg && (
        <div className={styles.statusBanner} role="status" aria-live="polite">
          <span>{statusMsg}</span>
          <button
            type="button"
            className={styles.dismissBtn}
            onClick={() => setStatusMsg(null)}
          >
            DISMISS
          </button>
        </div>
      )}

      {bookmarks.length === 0 ? (
        <div className={styles.emptyState}>
          <Bookmark size={28} className={styles.emptyIcon} aria-hidden="true" />
          <p className={styles.emptyTitle}>No saved stories yet</p>
          <p className={styles.emptyDesc}>
            Click <strong>save</strong> on any story row in the feed to keep it in your reading list.
          </p>
          <Link href="/" className={styles.emptyCta}>
            BROWSE TOP STORIES
          </Link>
        </div>
      ) : (
        <div className={styles.listWrap}>
          <StoryList
            r2Stories={[...bookmarks]}
            apiStories={[]}
            loadingMore={false}
            hasMore={false}
            disableReadFilter
          />
        </div>
      )}
    </div>
  );
}
