import { useSyncExternalStore } from 'react';
import { clarityEvent } from '@/lib/clarity';

export interface ReadStateSnapshot {
  readIds: ReadonlySet<number>;
  hideRead: boolean;
}

export const READ_IDS_STORAGE_KEY = 'betterhacker:read-ids';
export const HIDE_READ_STORAGE_KEY = 'betterhacker:hide-read';
const READ_STATE_CHANGE_EVENT = 'betterhacker:read-state-change';
const MAX_READ_IDS = 2000;

const EMPTY_SNAPSHOT: ReadStateSnapshot = {
  readIds: new Set<number>(),
  hideRead: false,
};

let cachedIdsRaw: string | null | undefined = undefined;
let cachedHideRaw: string | null | undefined = undefined;
let cachedOrder: number[] = [];
let cachedSnapshot: ReadStateSnapshot = EMPTY_SNAPSHOT;

function parseReadIds(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const id of parsed) {
      if (typeof id === 'number' && Number.isFinite(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out.slice(-MAX_READ_IDS);
  } catch {
    return [];
  }
}

export function getReadState(): ReadStateSnapshot {
  if (typeof window === 'undefined') return EMPTY_SNAPSHOT;
  try {
    const idsRaw = window.localStorage.getItem(READ_IDS_STORAGE_KEY);
    const hideRaw = window.localStorage.getItem(HIDE_READ_STORAGE_KEY);
    if (idsRaw === cachedIdsRaw && hideRaw === cachedHideRaw) {
      return cachedSnapshot;
    }
    cachedIdsRaw = idsRaw;
    cachedHideRaw = hideRaw;
    cachedOrder = parseReadIds(idsRaw);
    cachedSnapshot = {
      readIds: new Set(cachedOrder),
      hideRead: hideRaw === 'true',
    };
    return cachedSnapshot;
  } catch {
    return cachedSnapshot;
  }
}

function getServerSnapshot(): ReadStateSnapshot {
  return EMPTY_SNAPSHOT;
}

function subscribe(callback: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (
      e.key === null ||
      e.key === READ_IDS_STORAGE_KEY ||
      e.key === HIDE_READ_STORAGE_KEY
    ) {
      callback();
    }
  };
  window.addEventListener(READ_STATE_CHANGE_EVENT, callback);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(READ_STATE_CHANGE_EVENT, callback);
    window.removeEventListener('storage', onStorage);
  };
}

function commitReadIds(order: number[]): void {
  if (typeof window === 'undefined') return;
  const trimmed = order.slice(-MAX_READ_IDS);
  const serialized = JSON.stringify(trimmed);
  cachedOrder = trimmed;
  cachedIdsRaw = serialized;
  cachedSnapshot = {
    readIds: new Set(trimmed),
    hideRead: cachedSnapshot.hideRead,
  };
  try {
    window.localStorage.setItem(READ_IDS_STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota or private browsing errors.
  }
  window.dispatchEvent(new CustomEvent(READ_STATE_CHANGE_EVENT));
}

export function useReadState(): ReadStateSnapshot {
  return useSyncExternalStore(subscribe, getReadState, getServerSnapshot);
}

export function markAsRead(id: number): void {
  const state = getReadState();
  if (state.readIds.has(id)) return;
  commitReadIds([...cachedOrder, id]);
}

export function toggleRead(id: number): boolean {
  const state = getReadState();
  if (state.readIds.has(id)) {
    commitReadIds(cachedOrder.filter((existing) => existing !== id));
    clarityEvent('story_mark_unread');
    return false;
  }
  commitReadIds([...cachedOrder, id]);
  clarityEvent('story_mark_read');
  return true;
}

export function setHideRead(next: boolean): void {
  if (typeof window === 'undefined') return;
  const state = getReadState();
  if (state.hideRead === next) return;
  const raw = String(next);
  cachedHideRaw = raw;
  cachedSnapshot = {
    readIds: state.readIds,
    hideRead: next,
  };
  try {
    window.localStorage.setItem(HIDE_READ_STORAGE_KEY, raw);
  } catch {
    // Ignore storage errors.
  }
  window.dispatchEvent(new CustomEvent(READ_STATE_CHANGE_EVENT));
  clarityEvent(next ? 'hide_read_on' : 'hide_read_off');
}

export function clearReadHistory(): void {
  commitReadIds([]);
  setHideRead(false);
  clarityEvent('read_history_clear');
}
