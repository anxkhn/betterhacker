import type { Metadata } from 'next';
import FeedView from '@/components/FeedView';

export const metadata: Metadata = {
  title: 'New',
  alternates: { canonical: '/new/' },
};

export default function NewPage() {
  return <FeedView feed="new" />;
}
