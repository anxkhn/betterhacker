import { Suspense } from 'react';
import type { Metadata } from 'next';
import UserView from './UserView';
import styles from './page.module.css';

export const metadata: Metadata = {
  title: 'User Profile',
  description: 'View Hacker News user profiles, karma, bio, stories, and comments on BetterHacker.',
  alternates: { canonical: '/user/' },
  robots: { index: false, follow: true, googleBot: { index: false, follow: true } },
};

export default function UserPage() {
  return (
    <Suspense
      fallback={
        <div className={styles.page}>
          <div className={styles.status}>Loading user profile...</div>
        </div>
      }
    >
      <UserView />
    </Suspense>
  );
}
