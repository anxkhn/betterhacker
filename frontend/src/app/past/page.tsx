import type { Metadata } from 'next';
import { Suspense } from 'react';
import PastView from './PastView';

export const metadata: Metadata = {
  title: 'Past',
  description: 'Browse past Hacker News front-page stories by date.',
  alternates: { canonical: '/past/' },
};

export default function PastPage() {
  return (
    <Suspense
      fallback={
        <div style={{ padding: '3rem 1rem', textAlign: 'center', fontFamily: 'var(--font-mono)', fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
          Loading archive...
        </div>
      }
    >
      <PastView />
    </Suspense>
  );
}
