import type { Metadata } from 'next';
import SettingsView from './SettingsView';

export const metadata: Metadata = {
  title: 'Settings',
  alternates: { canonical: '/settings/' },
  robots: { index: false, follow: true, googleBot: { index: false, follow: true } },
};

export default function SettingsPage() {
  return <SettingsView />;
}
