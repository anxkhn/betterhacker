import type { Metadata } from 'next';
import FeedView from '@/components/FeedView';

export const metadata: Metadata = {
  title: 'Ask HN',
  alternates: { canonical: '/ask/' },
};

export default function AskPage() {
  return <FeedView feed="ask" />;
}
