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

let cachedPersistedIdsRaw: string | null | undefined = undefined;
let cachedPersistedHideRaw: string | null | undefined = undefined;
let hasMemoryOverride = false;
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
      if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && !seen.has(id)) {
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
    if (
      hasMemoryOverride &&
      idsRaw === cachedPersistedIdsRaw &&
      hideRaw === cachedPersistedHideRaw
    ) {
      return cachedSnapshot;
    }
    if (idsRaw === cachedPersistedIdsRaw && hideRaw === cachedPersistedHideRaw) {
      return cachedSnapshot;
    }
    cachedPersistedIdsRaw = idsRaw;
    cachedPersistedHideRaw = hideRaw;
    hasMemoryOverride = false;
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
      hasMemoryOverride = false;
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

function commitState(order: number[], hideRead: boolean): void {
  if (typeof window === 'undefined') return;
  const trimmed = order.slice(-MAX_READ_IDS);
  const serializedIds = JSON.stringify(trimmed);
  const serializedHide = String(hideRead);
  cachedOrder = trimmed;
  cachedSnapshot = {
    readIds: new Set(trimmed),
    hideRead,
  };
  try {
    window.localStorage.setItem(READ_IDS_STORAGE_KEY, serializedIds);
    window.localStorage.setItem(HIDE_READ_STORAGE_KEY, serializedHide);
    cachedPersistedIdsRaw = serializedIds;
    cachedPersistedHideRaw = serializedHide;
    hasMemoryOverride = false;
  } catch {
    hasMemoryOverride = true;
  }
  window.dispatchEvent(new CustomEvent(READ_STATE_CHANGE_EVENT));
}

export function useReadState(): ReadStateSnapshot {
  return useSyncExternalStore(subscribe, getReadState, getServerSnapshot);
}

export function markAsRead(id: number): void {
  const state = getReadState();
  if (state.readIds.has(id)) return;
  commitState([...cachedOrder, id], state.hideRead);
}

export function toggleRead(id: number): boolean {
  const state = getReadState();
  if (state.readIds.has(id)) {
    commitState(
      cachedOrder.filter((existing) => existing !== id),
      state.hideRead
    );
    clarityEvent('story_mark_unread');
    return false;
  }
  commitState([...cachedOrder, id], state.hideRead);
  clarityEvent('story_mark_read');
  return true;
}

export function setHideRead(next: boolean): void {
  const state = getReadState();
  if (state.hideRead === next) return;
  commitState(cachedOrder, next);
  clarityEvent(next ? 'hide_read_on' : 'hide_read_off');
}

export function clearReadHistory(): void {
  commitState([], false);
  clarityEvent('read_history_clear');
}
