import { useSyncExternalStore } from 'react';
import type { HNItem } from '@/hn-api';
import { clarityEvent } from '@/lib/clarity';

export interface FeedFiltersSnapshot {
  hiddenIds: ReadonlySet<number>;
  hiddenCount: number;
  mutedDomains: readonly string[];
  mutedKeywords: readonly string[];
  keywordPatterns: readonly RegExp[];
}

interface StoredFilters {
  hiddenIds: number[];
  mutedDomains: string[];
  mutedKeywords: string[];
}

export const FILTERS_STORAGE_KEY = 'betterhacker:filters';
const FILTERS_CHANGE_EVENT = 'betterhacker:filters-change';
const MAX_HIDDEN_IDS = 1000;
const MAX_MUTED_ITEMS = 200;

const EMPTY_STORED: StoredFilters = {
  hiddenIds: [],
  mutedDomains: [],
  mutedKeywords: [],
};

const EMPTY_SNAPSHOT: FeedFiltersSnapshot = {
  hiddenIds: new Set<number>(),
  hiddenCount: 0,
  mutedDomains: [],
  mutedKeywords: [],
  keywordPatterns: [],
};

let cachedPersistedRaw: string | null | undefined = undefined;
let cachedStored: StoredFilters = EMPTY_STORED;
let cachedSnapshot: FeedFiltersSnapshot = EMPTY_SNAPSHOT;

export function normalizeDomain(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    const parsed = new URL(candidate);
    const host = parsed.hostname
      .toLowerCase()
      .replace(/^www\./, '')
      .replace(/^\.+|\.+$/g, '');
    return host;
  } catch {
    return trimmed
      .toLowerCase()
      .replace(/^www\./, '')
      .split(/[/?#:]/)[0]
      .replace(/^\.+|\.+$/g, '');
  }
}

export function normalizeKeyword(raw: string): string {
  return raw.trim().toLowerCase();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function keywordPattern(kw: string): RegExp {
  // Use word boundaries for alphanumeric keywords so short terms like "ai"
  // do not match inside "email", "rails", or "main".
  if (/^[a-z0-9][a-z0-9\s-]*[a-z0-9]$/.test(kw) || /^[a-z0-9]$/.test(kw)) {
    return new RegExp(`\\b${escapeRegExp(kw)}\\b`);
  }
  return new RegExp(escapeRegExp(kw));
}

function toSnapshot(stored: StoredFilters): FeedFiltersSnapshot {
  return {
    hiddenIds: new Set(stored.hiddenIds),
    hiddenCount: stored.hiddenIds.length,
    mutedDomains: stored.mutedDomains,
    mutedKeywords: stored.mutedKeywords,
    keywordPatterns: stored.mutedKeywords.map(keywordPattern),
  };
}

function parseFilters(raw: string | null): StoredFilters {
  if (!raw) return EMPTY_STORED;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof StoredFilters, unknown>>;
    const hiddenSeen = new Set<number>();
    const hiddenIds: number[] = [];
    if (Array.isArray(parsed.hiddenIds)) {
      for (const id of parsed.hiddenIds) {
        if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && !hiddenSeen.has(id)) {
          hiddenSeen.add(id);
          hiddenIds.push(id);
        }
      }
    }

    const domainSeen = new Set<string>();
    const mutedDomains: string[] = [];
    if (Array.isArray(parsed.mutedDomains)) {
      for (const d of parsed.mutedDomains) {
        if (typeof d !== 'string') continue;
        const norm = normalizeDomain(d);
        if (norm && !domainSeen.has(norm)) {
          domainSeen.add(norm);
          mutedDomains.push(norm);
          if (mutedDomains.length >= MAX_MUTED_ITEMS) break;
        }
      }
    }

    const kwSeen = new Set<string>();
    const mutedKeywords: string[] = [];
    if (Array.isArray(parsed.mutedKeywords)) {
      for (const k of parsed.mutedKeywords) {
        if (typeof k !== 'string') continue;
        const norm = normalizeKeyword(k);
        if (norm && !kwSeen.has(norm)) {
          kwSeen.add(norm);
          mutedKeywords.push(norm);
          if (mutedKeywords.length >= MAX_MUTED_ITEMS) break;
        }
      }
    }

    return {
      hiddenIds: hiddenIds.slice(-MAX_HIDDEN_IDS),
      mutedDomains,
      mutedKeywords,
    };
  } catch {
    return EMPTY_STORED;
  }
}

export function getFilters(): FeedFiltersSnapshot {
  if (typeof window === 'undefined') return EMPTY_SNAPSHOT;
  try {
    const raw = window.localStorage.getItem(FILTERS_STORAGE_KEY);
    if (raw === cachedPersistedRaw) return cachedSnapshot;
    cachedPersistedRaw = raw;
    cachedStored = parseFilters(raw);
    cachedSnapshot = toSnapshot(cachedStored);
    return cachedSnapshot;
  } catch {
    return cachedSnapshot;
  }
}

function getServerSnapshot(): FeedFiltersSnapshot {
  return EMPTY_SNAPSHOT;
}

function subscribe(callback: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === FILTERS_STORAGE_KEY) {
      cachedPersistedRaw = undefined;
      callback();
    }
  };
  window.addEventListener(FILTERS_CHANGE_EVENT, callback);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(FILTERS_CHANGE_EVENT, callback);
    window.removeEventListener('storage', onStorage);
  };
}

function commitFilters(next: StoredFilters): void {
  if (typeof window === 'undefined') return;
  const trimmed: StoredFilters = {
    hiddenIds: next.hiddenIds.slice(-MAX_HIDDEN_IDS),
    mutedDomains: next.mutedDomains.slice(0, MAX_MUTED_ITEMS),
    mutedKeywords: next.mutedKeywords.slice(0, MAX_MUTED_ITEMS),
  };
  const serialized = JSON.stringify(trimmed);
  cachedStored = trimmed;
  cachedSnapshot = toSnapshot(trimmed);
  try {
    window.localStorage.setItem(FILTERS_STORAGE_KEY, serialized);
    cachedPersistedRaw = serialized;
  } catch {
    // Keep in-memory state intact; cachedPersistedRaw remains the last persisted value.
  }
  window.dispatchEvent(new CustomEvent(FILTERS_CHANGE_EVENT));
}

export function useFilters(): FeedFiltersSnapshot {
  return useSyncExternalStore(subscribe, getFilters, getServerSnapshot);
}

export function hideStory(id: number): boolean {
  getFilters();
  if (cachedSnapshot.hiddenIds.has(id)) return false;
  commitFilters({
    ...cachedStored,
    hiddenIds: [...cachedStored.hiddenIds, id],
  });
  clarityEvent('story_hide');
  return true;
}

export function unhideStory(id: number): boolean {
  getFilters();
  if (!cachedSnapshot.hiddenIds.has(id)) return false;
  commitFilters({
    ...cachedStored,
    hiddenIds: cachedStored.hiddenIds.filter((existing) => existing !== id),
  });
  clarityEvent('story_unhide');
  return true;
}

export function clearHiddenStories(): void {
  getFilters();
  if (cachedStored.hiddenIds.length === 0) return;
  commitFilters({
    ...cachedStored,
    hiddenIds: [],
  });
  clarityEvent('hidden_stories_clear');
}

export function muteDomain(rawDomain: string): boolean {
  const norm = normalizeDomain(rawDomain);
  if (!norm) return false;
  getFilters();
  if (cachedStored.mutedDomains.includes(norm)) return false;
  if (cachedStored.mutedDomains.length >= MAX_MUTED_ITEMS) return false;
  commitFilters({
    ...cachedStored,
    mutedDomains: [...cachedStored.mutedDomains, norm],
  });
  clarityEvent('domain_mute');
  return true;
}

export function unmuteDomain(domain: string): void {
  const norm = normalizeDomain(domain);
  getFilters();
  if (!cachedStored.mutedDomains.includes(norm)) return;
  commitFilters({
    ...cachedStored,
    mutedDomains: cachedStored.mutedDomains.filter((d) => d !== norm),
  });
  clarityEvent('domain_unmute');
}

export function addMutedKeyword(rawKeyword: string): boolean {
  const norm = normalizeKeyword(rawKeyword);
  if (!norm) return false;
  getFilters();
  if (cachedStored.mutedKeywords.includes(norm)) return false;
  if (cachedStored.mutedKeywords.length >= MAX_MUTED_ITEMS) return false;
  commitFilters({
    ...cachedStored,
    mutedKeywords: [...cachedStored.mutedKeywords, norm],
  });
  clarityEvent('keyword_mute');
  return true;
}

export function removeMutedKeyword(keyword: string): void {
  const norm = normalizeKeyword(keyword);
  getFilters();
  if (!cachedStored.mutedKeywords.includes(norm)) return;
  commitFilters({
    ...cachedStored,
    mutedKeywords: cachedStored.mutedKeywords.filter((k) => k !== norm),
  });
  clarityEvent('keyword_unmute');
}

export function isStoryFilteredOut(
  item: HNItem,
  filters: FeedFiltersSnapshot
): boolean {
  if (filters.hiddenIds.has(item.id)) return true;

  if (filters.mutedDomains.length > 0 && item.domain) {
    const itemDomain = item.domain.toLowerCase();
    for (const muted of filters.mutedDomains) {
      if (itemDomain === muted || itemDomain.endsWith(`.${muted}`)) {
        return true;
      }
    }
  }

  if (filters.mutedKeywords.length > 0) {
    const titleLower = item.title.toLowerCase();
    for (const pattern of filters.keywordPatterns) {
      if (pattern.test(titleLower)) {
        return true;
      }
    }
  }

  return false;
}
