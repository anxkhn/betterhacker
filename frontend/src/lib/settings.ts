import { useSyncExternalStore } from 'react';
import { clarityEvent, clarityTag } from '@/lib/clarity';

export type PreviewSize = 'sm' | 'md' | 'lg' | 'xl';
export type MobileViewMode = 'previews' | 'compact' | 'none';
export type FeedDensity = 'comfortable' | 'compact';
export type ThemeMode = 'dark' | 'light' | 'system';
export type FontSize = 'sm' | 'md' | 'lg';

export interface PreviewDimensions {
  width: number;
  height: number;
  code: string;
  label: string;
}

export const PREVIEW_DIMENSIONS: Record<PreviewSize, PreviewDimensions> = {
  sm: { width: 320, height: 180, code: 'S', label: 'Small' },
  md: { width: 400, height: 225, code: 'M', label: 'Default' },
  lg: { width: 544, height: 306, code: 'L', label: 'Large' },
  xl: { width: 680, height: 382, code: 'XL', label: 'XL' },
};

export const PREVIEW_SIZE_ORDER: readonly PreviewSize[] = ['sm', 'md', 'lg', 'xl'];

export interface BetterHackerSettings {
  previewSize: PreviewSize;
  hoverPreviews: boolean;
  mobileView: MobileViewMode;
  density: FeedDensity;
  theme: ThemeMode;
  fontSize: FontSize;
  openInNewTab: boolean;
  dimVisited: boolean;
  prefetchPreviews: boolean;
}

export const DEFAULT_SETTINGS: BetterHackerSettings = {
  previewSize: 'md',
  hoverPreviews: true,
  mobileView: 'previews',
  density: 'comfortable',
  theme: 'dark',
  fontSize: 'md',
  openInNewTab: true,
  dimVisited: true,
  prefetchPreviews: true,
};

export const SETTINGS_STORAGE_KEY = 'betterhacker:settings';
const LEGACY_MOBILE_VIEW_KEY = 'betterhacker:mobile-view';
const SETTINGS_CHANGE_EVENT = 'betterhacker:settings-change';

let cachedRaw: string | null | undefined = undefined;
let cachedSettings: BetterHackerSettings = DEFAULT_SETTINGS;

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'dark' || value === 'light' || value === 'system';
}

function isFontSize(value: unknown): value is FontSize {
  return value === 'sm' || value === 'md' || value === 'lg';
}

function isMobileViewMode(value: unknown): value is MobileViewMode {
  return value === 'previews' || value === 'compact' || value === 'none';
}

function parseSettings(raw: string | null): BetterHackerSettings {
  if (!raw) {
    try {
      const legacy = window.localStorage.getItem(LEGACY_MOBILE_VIEW_KEY);
      if (isMobileViewMode(legacy) && legacy !== DEFAULT_SETTINGS.mobileView) {
        return { ...DEFAULT_SETTINGS, mobileView: legacy };
      }
    } catch {
      // Ignore storage access errors.
    }
    return DEFAULT_SETTINGS;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof BetterHackerSettings, unknown>>;
    return {
      previewSize:
        typeof parsed.previewSize === 'string' && parsed.previewSize in PREVIEW_DIMENSIONS
          ? (parsed.previewSize as PreviewSize)
          : DEFAULT_SETTINGS.previewSize,
      hoverPreviews:
        typeof parsed.hoverPreviews === 'boolean'
          ? parsed.hoverPreviews
          : DEFAULT_SETTINGS.hoverPreviews,
      mobileView: isMobileViewMode(parsed.mobileView)
        ? parsed.mobileView
        : DEFAULT_SETTINGS.mobileView,
      density:
        parsed.density === 'compact' || parsed.density === 'comfortable'
          ? parsed.density
          : DEFAULT_SETTINGS.density,
      theme: isThemeMode(parsed.theme) ? parsed.theme : DEFAULT_SETTINGS.theme,
      fontSize: isFontSize(parsed.fontSize) ? parsed.fontSize : DEFAULT_SETTINGS.fontSize,
      openInNewTab:
        typeof parsed.openInNewTab === 'boolean'
          ? parsed.openInNewTab
          : DEFAULT_SETTINGS.openInNewTab,
      dimVisited:
        typeof parsed.dimVisited === 'boolean'
          ? parsed.dimVisited
          : DEFAULT_SETTINGS.dimVisited,
      prefetchPreviews:
        typeof parsed.prefetchPreviews === 'boolean'
          ? parsed.prefetchPreviews
          : DEFAULT_SETTINGS.prefetchPreviews,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function getSettings(): BetterHackerSettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw === cachedRaw) return cachedSettings;
    cachedRaw = raw;
    cachedSettings = parseSettings(raw);
    return cachedSettings;
  } catch {
    return cachedSettings;
  }
}

function getServerSnapshot(): BetterHackerSettings {
  return DEFAULT_SETTINGS;
}

function subscribe(callback: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (
      e.key === null ||
      e.key === SETTINGS_STORAGE_KEY ||
      e.key === LEGACY_MOBILE_VIEW_KEY
    ) {
      callback();
    }
  };
  window.addEventListener(SETTINGS_CHANGE_EVENT, callback);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(SETTINGS_CHANGE_EVENT, callback);
    window.removeEventListener('storage', onStorage);
  };
}

export function useSettings(): BetterHackerSettings {
  return useSyncExternalStore(subscribe, getSettings, getServerSnapshot);
}

export function isDefaultSettings(settings: BetterHackerSettings): boolean {
  return (
    settings.previewSize === DEFAULT_SETTINGS.previewSize &&
    settings.hoverPreviews === DEFAULT_SETTINGS.hoverPreviews &&
    settings.mobileView === DEFAULT_SETTINGS.mobileView &&
    settings.density === DEFAULT_SETTINGS.density &&
    settings.theme === DEFAULT_SETTINGS.theme &&
    settings.fontSize === DEFAULT_SETTINGS.fontSize &&
    settings.openInNewTab === DEFAULT_SETTINGS.openInNewTab &&
    settings.dimVisited === DEFAULT_SETTINGS.dimVisited &&
    settings.prefetchPreviews === DEFAULT_SETTINGS.prefetchPreviews
  );
}

export function syncSettingsToClarity(
  settings: BetterHackerSettings = getSettings()
): void {
  clarityTag('mobile_view', settings.mobileView);
  clarityTag('setting_previewSize', settings.previewSize);
  clarityTag('setting_hoverPreviews', String(settings.hoverPreviews));
  clarityTag('setting_density', settings.density);
  clarityTag('setting_theme', settings.theme);
  clarityTag('setting_fontSize', settings.fontSize);
  clarityTag('setting_openInNewTab', String(settings.openInNewTab));
  clarityTag('setting_dimVisited', String(settings.dimVisited));
  clarityTag('setting_prefetchPreviews', String(settings.prefetchPreviews));
}

export function updateSetting<K extends keyof BetterHackerSettings>(
  key: K,
  value: BetterHackerSettings[K]
): void {
  if (typeof window === 'undefined') return;
  const current = getSettings();
  if (current[key] === value) return;

  const next: BetterHackerSettings = { ...current, [key]: value };
  const serialized = JSON.stringify(next);
  cachedRaw = serialized;
  cachedSettings = next;

  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, serialized);
    if (key === 'mobileView') {
      window.localStorage.setItem(LEGACY_MOBILE_VIEW_KEY, String(value));
    }
  } catch {
    // Private browsing or quota error; in-memory cache still updates this tab.
  }

  window.dispatchEvent(
    new CustomEvent(SETTINGS_CHANGE_EVENT, { detail: { key, value } })
  );

  clarityTag(`setting_${key}`, String(value));
  if (key === 'mobileView') {
    clarityTag('mobile_view', String(value));
  }
  clarityEvent(`setting_change_${key}`);
}

export function resetSettings(): void {
  if (typeof window === 'undefined') return;
  cachedRaw = null;
  cachedSettings = DEFAULT_SETTINGS;

  try {
    window.localStorage.removeItem(SETTINGS_STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_MOBILE_VIEW_KEY);
  } catch {
    // Ignore storage access errors.
  }

  window.dispatchEvent(
    new CustomEvent(SETTINGS_CHANGE_EVENT, { detail: { reset: true } })
  );
  syncSettingsToClarity(DEFAULT_SETTINGS);
  clarityEvent('settings_reset');
}
