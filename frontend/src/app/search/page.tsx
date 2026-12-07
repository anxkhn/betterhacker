import { Suspense } from 'react';
import type { Metadata } from 'next';
import SearchView from './SearchView';
import styles from './page.module.css';

export const metadata: Metadata = {
  title: 'Search',
  description: 'Search Hacker News stories, comments, Ask HN, Show HN, and jobs on BetterHacker.',
  alternates: { canonical: '/search/' },
  robots: { index: false, follow: true, googleBot: { index: false, follow: true } },
};

export default function SearchPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.page}>
          <div className={styles.status}>Loading search...</div>
        </div>
      }
    >
      <SearchView />
    </Suspense>
  );
}
