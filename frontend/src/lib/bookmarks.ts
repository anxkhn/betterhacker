import { useSyncExternalStore } from 'react';
import { extractDomain, sanitizeExternalUrl, timeAgo, type HNItem } from '@/hn-api';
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
const VALID_SHOT_KEY_RE = /^(?:shots|screenshots)\/[a-zA-Z0-9._-]+(?:\?v=[a-zA-Z0-9._-]+)?$/;

const EMPTY_BOOKMARKS: readonly SavedStory[] = [];
let cachedPersistedRaw: string | null | undefined = undefined;
let hasMemoryOverride = false;
let cachedBookmarks: readonly SavedStory[] = EMPTY_BOOKMARKS;

function isValidSavedStory(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'number' &&
    Number.isSafeInteger(v.id) &&
    v.id > 0 &&
    typeof v.title === 'string' &&
    v.title.trim().length > 0
  );
}

function sanitizeShotKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return VALID_SHOT_KEY_RE.test(trimmed) ? trimmed : null;
}

function normalizeSavedStory(raw: Record<string, unknown>): SavedStory {
  const id = Number(raw.id);
  const safeUrl = sanitizeExternalUrl(typeof raw.url === 'string' ? raw.url : null);
  const derivedDomain = safeUrl ? extractDomain(safeUrl) : null;
  const rawDomain =
    typeof raw.domain === 'string' && /^[a-z0-9.-]{1,253}$/i.test(raw.domain.trim())
      ? raw.domain.trim()
      : undefined;
  const time =
    typeof raw.time === 'number' && Number.isFinite(raw.time) && raw.time > 0
      ? raw.time
      : Math.floor(Date.now() / 1000);

  return {
    id,
    title: String(raw.title).trim(),
    url: safeUrl ?? undefined,
    domain: derivedDomain ?? rawDomain,
    points: typeof raw.points === 'number' && Number.isFinite(raw.points) ? raw.points : 0,
    user: typeof raw.user === 'string' && /^[\w-]{1,32}$/.test(raw.user.trim()) ? raw.user.trim() : 'unknown',
    time,
    time_ago: timeAgo(time),
    comments_count:
      typeof raw.comments_count === 'number' && Number.isFinite(raw.comments_count)
        ? raw.comments_count
        : 0,
    type: typeof raw.type === 'string' && raw.type.trim() ? raw.type.trim() : 'story',
    shot: sanitizeShotKey(raw.shot),
    savedAt:
      typeof raw.savedAt === 'number' && Number.isFinite(raw.savedAt)
        ? raw.savedAt
        : Date.now(),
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
      const id = Number(entry.id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(normalizeSavedStory(entry));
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
    if (hasMemoryOverride && raw === cachedPersistedRaw) {
      return cachedBookmarks;
    }
    if (raw === cachedPersistedRaw) return cachedBookmarks;
    cachedPersistedRaw = raw;
    hasMemoryOverride = false;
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
      hasMemoryOverride = false;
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

function commitBookmarks(next: readonly SavedStory[]): boolean {
  if (typeof window === 'undefined') return false;
  const trimmed = next.slice(0, MAX_BOOKMARKS);
  const serialized = JSON.stringify(trimmed);
  cachedBookmarks = trimmed;
  let persisted = false;
  try {
    window.localStorage.setItem(BOOKMARKS_STORAGE_KEY, serialized);
    cachedPersistedRaw = serialized;
    hasMemoryOverride = false;
    persisted = true;
  } catch {
    hasMemoryOverride = true;
  }
  window.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGE_EVENT));
  return persisted;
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
  const saved = normalizeSavedStory({
    id: item.id,
    title: item.title,
    url: item.url,
    domain: item.domain,
    points: item.points,
    user: item.user,
    time: item.time,
    comments_count: item.comments_count,
    type: item.type,
    shot: item.shot ?? null,
    savedAt: Date.now(),
  });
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

export function importBookmarksJson(raw: string): {
  added: number;
  total: number;
  persisted: boolean;
} {
  const parsed = JSON.parse(raw);
  const incoming: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.bookmarks)
      ? parsed.bookmarks
      : (() => {
          throw new Error('Expected a JSON array or { bookmarks: [...] } object');
        })();

  const current = getBookmarks();
  const remainingSlots = Math.max(0, MAX_BOOKMARKS - current.length);
  const existingIds = new Set(current.map((s) => s.id));
  const additions: SavedStory[] = [];
  for (const entry of incoming) {
    if (additions.length >= remainingSlots) break;
    if (!isValidSavedStory(entry)) continue;
    const id = Number(entry.id);
    if (existingIds.has(id)) continue;
    existingIds.add(id);
    additions.push(normalizeSavedStory(entry));
  }

  const merged = [...additions, ...current];
  const persisted = commitBookmarks(merged);
  clarityEvent('bookmarks_import');
  return { added: additions.length, total: merged.length, persisted };
}
