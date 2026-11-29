import type { Metadata } from 'next';
import FeedView from '@/components/FeedView';

export const metadata: Metadata = {
  title: 'Best',
  alternates: { canonical: '/best/' },
};

export default function BestPage() {
  return <FeedView feed="best" />;
}
