"use client";

import { useEffect } from 'react';
import { useSettings, type ThemeMode } from '@/lib/settings';

function resolveTheme(mode: ThemeMode): 'dark' | 'light' {
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

export default function ThemeSync() {
  const { theme, fontSize } = useSettings();

  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const resolved = resolveTheme(theme);
      root.dataset.theme = resolved;
      root.dataset.fontSize = fontSize;
      root.style.colorScheme = resolved;
    };

    apply();

    if (theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme, fontSize]);

  return null;
}
