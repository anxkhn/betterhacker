import { useSyncExternalStore } from 'react';
import type { HNItem } from '@/hn-api';
import { clarityEvent } from '@/lib/clarity';

export interface SavedStory {
  id: number;
  title: string;
  url?: string;
  domain?: string;
  points?: number;
  user?: string;
  time: number;
  time_ago: string;
  comments_count: number;
  type: string;
  shot?: string | null;
  savedAt: number;
}

export const BOOKMARKS_STORAGE_KEY = 'betterhacker:bookmarks';
const BOOKMARKS_CHANGE_EVENT = 'betterhacker:bookmarks-change';
const MAX_BOOKMARKS = 500;

const EMPTY_BOOKMARKS: readonly SavedStory[] = [];
let cachedRaw: string | null | undefined = undefined;
let cachedBookmarks: readonly SavedStory[] = EMPTY_BOOKMARKS;

function isValidSavedStory(value: unknown): value is SavedStory {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'number' &&
    Number.isFinite(v.id) &&
    typeof v.title === 'string' &&
    v.title.length > 0
  );
}

function normalizeSavedStory(raw: Record<string, unknown>): SavedStory {
  return {
    id: Number(raw.id),
    title: String(raw.title),
    url: typeof raw.url === 'string' ? raw.url : undefined,
    domain: typeof raw.domain === 'string' ? raw.domain : undefined,
    points: typeof raw.points === 'number' ? raw.points : 0,
    user: typeof raw.user === 'string' ? raw.user : 'unknown',
    time: typeof raw.time === 'number' ? raw.time : Math.floor(Date.now() / 1000),
    time_ago: typeof raw.time_ago === 'string' ? raw.time_ago : '',
    comments_count: typeof raw.comments_count === 'number' ? raw.comments_count : 0,
    type: typeof raw.type === 'string' ? raw.type : 'story',
    shot: typeof raw.shot === 'string' ? raw.shot : null,
    savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : Date.now(),
  };
}

function parseBookmarks(raw: string | null): readonly SavedStory[] {
  if (!raw) return EMPTY_BOOKMARKS;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return EMPTY_BOOKMARKS;
    const seen = new Set<number>();
    const out: SavedStory[] = [];
    for (const entry of parsed) {
      if (!isValidSavedStory(entry)) continue;
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push(normalizeSavedStory(entry as unknown as Record<string, unknown>));
      if (out.length >= MAX_BOOKMARKS) break;
    }
    return out;
  } catch {
    return EMPTY_BOOKMARKS;
  }
}

export function getBookmarks(): readonly SavedStory[] {
  if (typeof window === 'undefined') return EMPTY_BOOKMARKS;
  try {
    const raw = window.localStorage.getItem(BOOKMARKS_STORAGE_KEY);
    if (raw === cachedRaw) return cachedBookmarks;
    cachedRaw = raw;
    cachedBookmarks = parseBookmarks(raw);
    return cachedBookmarks;
  } catch {
    return cachedBookmarks;
  }
}

function getServerSnapshot(): readonly SavedStory[] {
  return EMPTY_BOOKMARKS;
}

function subscribe(callback: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === BOOKMARKS_STORAGE_KEY) {
      callback();
    }
  };
  window.addEventListener(BOOKMARKS_CHANGE_EVENT, callback);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(BOOKMARKS_CHANGE_EVENT, callback);
    window.removeEventListener('storage', onStorage);
  };
}

function commitBookmarks(next: readonly SavedStory[]): void {
  if (typeof window === 'undefined') return;
  const trimmed = next.slice(0, MAX_BOOKMARKS);
  const serialized = JSON.stringify(trimmed);
  cachedRaw = serialized;
  cachedBookmarks = trimmed;
  try {
    window.localStorage.setItem(BOOKMARKS_STORAGE_KEY, serialized);
  } catch {
    // Ignore private browsing or storage quota errors; in-memory cache still updates.
  }
  window.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGE_EVENT));
}

export function useBookmarks(): readonly SavedStory[] {
  return useSyncExternalStore(subscribe, getBookmarks, getServerSnapshot);
}

export function toggleBookmark(item: HNItem): boolean {
  const current = getBookmarks();
  const exists = current.some((s) => s.id === item.id);
  if (exists) {
    commitBookmarks(current.filter((s) => s.id !== item.id));
    clarityEvent('bookmark_remove');
    return false;
  }
  const saved: SavedStory = {
    id: item.id,
    title: item.title,
    url: item.url,
    domain: item.domain,
    points: item.points,
    user: item.user,
    time: item.time,
    time_ago: item.time_ago,
    comments_count: item.comments_count,
    type: item.type,
    shot: item.shot ?? null,
    savedAt: Date.now(),
  };
  commitBookmarks([saved, ...current]);
  clarityEvent('bookmark_add');
  return true;
}

export function removeBookmark(id: number): void {
  const current = getBookmarks();
  if (!current.some((s) => s.id === id)) return;
  commitBookmarks(current.filter((s) => s.id !== id));
  clarityEvent('bookmark_remove');
}

export function clearBookmarks(): void {
  commitBookmarks(EMPTY_BOOKMARKS);
  clarityEvent('bookmarks_clear');
}

export function exportBookmarksJson(): string {
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      bookmarks: getBookmarks(),
    },
    null,
    2
  );
}

export function importBookmarksJson(raw: string): { added: number; total: number } {
  const parsed = JSON.parse(raw);
  const incoming: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.bookmarks)
      ? parsed.bookmarks
      : (() => {
          throw new Error('Expected a JSON array or { bookmarks: [...] } object');
        })();

  const current = getBookmarks();
  const existingIds = new Set(current.map((s) => s.id));
  const additions: SavedStory[] = [];
  for (const entry of incoming) {
    if (!isValidSavedStory(entry)) continue;
    if (existingIds.has(entry.id)) continue;
    existingIds.add(entry.id);
    additions.push(normalizeSavedStory(entry as unknown as Record<string, unknown>));
  }

  const merged = [...additions, ...current].slice(0, MAX_BOOKMARKS);
  commitBookmarks(merged);
  clarityEvent('bookmarks_import');
  return { added: additions.length, total: merged.length };
}
