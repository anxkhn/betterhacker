import type { Metadata } from 'next';
import FeedView from '@/components/FeedView';

export const metadata: Metadata = {
  title: 'Show HN',
  alternates: { canonical: '/show/' },
};

export default function ShowPage() {
  return <FeedView feed="show" />;
}
