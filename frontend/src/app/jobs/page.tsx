import type { Metadata } from 'next';
import FeedView from '@/components/FeedView';

export const metadata: Metadata = {
  title: 'Jobs',
  alternates: { canonical: '/jobs/' },
};

export default function JobsPage() {
  return <FeedView feed="jobs" />;
}
