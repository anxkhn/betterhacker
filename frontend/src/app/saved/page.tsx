import type { Metadata } from 'next';
import SavedView from './SavedView';

export const metadata: Metadata = {
  title: 'Saved',
  description: 'Your locally bookmarked Hacker News stories with JSON export and import.',
  alternates: { canonical: '/saved/' },
  robots: { index: false, follow: true, googleBot: { index: false, follow: true } },
};

export default function SavedPage() {
  return <SavedView />;
}
