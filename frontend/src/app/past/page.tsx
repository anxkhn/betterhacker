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
    <Suspense fallback={null}>
      <PastView />
    </Suspense>
  );
}
