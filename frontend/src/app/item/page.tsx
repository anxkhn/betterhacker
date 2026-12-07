import { Suspense } from 'react';
import type { Metadata } from 'next';
import ItemView from './ItemView';
import styles from './page.module.css';

export const metadata: Metadata = {
  title: 'Discussion',
  description: 'Read Hacker News stories and nested comment threads on BetterHacker.',
  alternates: { canonical: '/item/' },
  robots: { index: false, follow: true, googleBot: { index: false, follow: true } },
};

export default function ItemPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.page}>
          <div className={styles.status}>Loading discussion...</div>
        </div>
      }
    >
      <ItemView />
    </Suspense>
  );
}
