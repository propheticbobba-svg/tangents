import { isDraftEmpty, parseDraft, type Draft } from "./draft";

/**
 * What the browser remembers per branch (thread), kept only in this browser.
 * One storage key per conversation, so a whole conversation can be forgotten
 * without knowing its tree. A thread record holds the unsent draft; later
 * per-branch state (scroll position…) sits beside it.
 *
 * Reads come from an in-memory copy; writes reach localStorage after a short
 * delay or on `flush()`. If the browser refuses storage, the in-memory copy
 * keeps working until the page closes and nothing is reported.
 */

export const BRANCH_STATE_PREFIX = "tangents-branch-state:";
const VERSION = 1;
const SAVE_DELAY_MS = 300;

/**
 * Where a branch's message list was scrolled: the first visible message, how far
 * the list was scrolled past its top, and the raw scrollTop as a fallback.
 */
export type ScrollSpot = { id: string; offset: number; top: number };

export type ThreadRecord = { draft?: Draft; scroll?: ScrollSpot };
type ConversationRecord = Record<string, ThreadRecord>;

export type BranchState = {
  getDraft(conversationId: string, threadId: string): Draft;
  /** An empty or whitespace-only draft removes the record. */
  setDraft(conversationId: string, threadId: string, draft: Draft): void;
  clearDraft(conversationId: string, threadId: string): void;
  getScroll(conversationId: string, threadId: string): ScrollSpot | null;
  /** null forgets the place, so the branch opens at its latest message. */
  setScroll(conversationId: string, threadId: string, spot: ScrollSpot | null): void;
  /** Threads of this conversation that have a non-empty draft. */
  draftThreads(conversationId: string): string[];
  removeThread(conversationId: string, threadId: string): void;
  removeThreads(conversationId: string, threadIds: Iterable<string>): void;
  removeConversation(conversationId: string): void;
  /** Writes pending changes to storage now. */
  flush(): void;
};

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function storageKey(conversationId: string): string {
  return BRANCH_STATE_PREFIX + conversationId;
}

function defaultStorage(): StorageLike | null {
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function parseScroll(value: unknown): ScrollSpot | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, offset, top } = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "") return undefined;
  if (typeof offset !== "number" || !Number.isFinite(offset)) return undefined;
  if (typeof top !== "number" || !Number.isFinite(top) || top < 0) return undefined;
  return { id, offset, top };
}

function parseRecord(raw: string | null): ConversationRecord {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof data !== "object" || data === null) return {};
  const threads = (data as { threads?: unknown }).threads;
  if (typeof threads !== "object" || threads === null || Array.isArray(threads)) return {};
  const out: ConversationRecord = {};
  for (const [threadId, value] of Object.entries(threads as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) continue;
    const thread: ThreadRecord = {};
    const draft = parseDraft((value as { draft?: unknown }).draft);
    if (draft && !isDraftEmpty(draft)) thread.draft = draft;
    const scroll = parseScroll((value as { scroll?: unknown }).scroll);
    if (scroll) thread.scroll = scroll;
    if (Object.keys(thread).length > 0) out[threadId] = thread;
  }
  return out;
}

/** Where the user was last: the open conversation and branch, so a reload reopens it. */
export const OPEN_BRANCH_KEY = "tangents-open-branch";

export type OpenBranch = { conversationId: string; threadId: string };

/** The remembered place, or null when nothing (valid) is saved or storage is refused. */
export function loadOpenBranch(storage: StorageLike | null = defaultStorage()): OpenBranch | null {
  try {
    const raw = storage?.getItem(OPEN_BRANCH_KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return null;
    const { conversationId, threadId } = data as { conversationId?: unknown; threadId?: unknown };
    if (typeof conversationId !== "string" || !conversationId) return null;
    if (typeof threadId !== "string" || !threadId) return null;
    return { conversationId, threadId };
  } catch {
    return null;
  }
}

/** Remembers the open place; null forgets it. Never throws. */
export function saveOpenBranch(place: OpenBranch | null, storage: StorageLike | null = defaultStorage()): void {
  try {
    if (place) {
      storage?.setItem(
        OPEN_BRANCH_KEY,
        JSON.stringify({ v: VERSION, conversationId: place.conversationId, threadId: place.threadId }),
      );
    } else storage?.removeItem(OPEN_BRANCH_KEY);
  } catch {
    /* storage refused: a reload opens the first chat, as before */
  }
}

export function createBranchState(storage: StorageLike | null = defaultStorage()): BranchState {
  const cache = new Map<string, ConversationRecord>();
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  function load(conversationId: string): ConversationRecord {
    let record = cache.get(conversationId);
    if (!record) {
      let raw: string | null = null;
      try {
        raw = storage?.getItem(storageKey(conversationId)) ?? null;
      } catch {
        raw = null;
      }
      record = parseRecord(raw);
      cache.set(conversationId, record);
    }
    return record;
  }

  function write(conversationId: string) {
    const record = cache.get(conversationId) ?? {};
    try {
      if (Object.keys(record).length === 0) storage?.removeItem(storageKey(conversationId));
      else storage?.setItem(storageKey(conversationId), JSON.stringify({ v: VERSION, threads: record }));
    } catch {
      /* storage full or blocked: the in-memory copy still holds it */
    }
  }

  function flush() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    for (const conversationId of dirty) write(conversationId);
    dirty.clear();
  }

  function touch(conversationId: string) {
    dirty.add(conversationId);
    if (timer === null) timer = setTimeout(flush, SAVE_DELAY_MS);
  }

  function dropThread(record: ConversationRecord, threadId: string, field: keyof ThreadRecord) {
    const thread = record[threadId];
    if (!thread) return;
    delete thread[field];
    if (Object.keys(thread).length === 0) delete record[threadId];
  }

  return {
    getDraft(conversationId, threadId) {
      const draft = load(conversationId)[threadId]?.draft;
      return draft ? [...draft] : [];
    },
    setDraft(conversationId, threadId, draft) {
      const record = load(conversationId);
      if (isDraftEmpty(draft)) dropThread(record, threadId, "draft");
      else record[threadId] = { ...record[threadId], draft: [...draft] };
      touch(conversationId);
    },
    clearDraft(conversationId, threadId) {
      dropThread(load(conversationId), threadId, "draft");
      touch(conversationId);
    },
    getScroll(conversationId, threadId) {
      const spot = load(conversationId)[threadId]?.scroll;
      return spot ? { ...spot } : null;
    },
    setScroll(conversationId, threadId, spot) {
      const record = load(conversationId);
      const current = record[threadId]?.scroll;
      if (spot === null) {
        if (!current) return;
        dropThread(record, threadId, "scroll");
      } else {
        if (current && current.id === spot.id && current.offset === spot.offset && current.top === spot.top) return;
        record[threadId] = { ...record[threadId], scroll: { ...spot } };
      }
      touch(conversationId);
    },
    draftThreads(conversationId) {
      return Object.entries(load(conversationId))
        .filter(([, thread]) => thread.draft && !isDraftEmpty(thread.draft))
        .map(([threadId]) => threadId);
    },
    removeThread(conversationId, threadId) {
      delete load(conversationId)[threadId];
      touch(conversationId);
    },
    removeThreads(conversationId, threadIds) {
      const record = load(conversationId);
      for (const threadId of threadIds) delete record[threadId];
      touch(conversationId);
    },
    removeConversation(conversationId) {
      cache.set(conversationId, {});
      dirty.delete(conversationId);
      write(conversationId);
    },
    flush,
  };
}
