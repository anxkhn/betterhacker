import { Suspense } from 'react';
import type { Metadata } from 'next';
import FromView from './FromView';
import styles from './page.module.css';

export const metadata: Metadata = {
  title: 'From Domain',
  description: 'Browse Hacker News submissions by domain on BetterHacker.',
};

export default function FromPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.page}>
          <div className={styles.status}>Loading domain stories...</div>
        </div>
      }
    >
      <FromView />
    </Suspense>
  );
}
