import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRANCH_STATE_PREFIX,
  createBranchState,
  loadOpenBranch,
  OPEN_BRANCH_KEY,
  saveOpenBranch,
  storageKey,
  type StorageLike,
} from "./branchState";
import { textDraft, type Draft } from "./draft";

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, String(value)),
    removeItem: (key) => void data.delete(key),
  };
}

const FORMULA_DRAFT: Draft = [
  { type: "text", text: "Solve " },
  { type: "formula", id: "f1", latex: "\\frac{1}{2}", spoken: "one half" },
  { type: "text", text: " then check it" },
];

let storage: ReturnType<typeof memoryStorage>;

beforeEach(() => {
  storage = memoryStorage();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("branch state store", () => {
  it("keeps a full draft per branch and reads it back after a reload", () => {
    const first = createBranchState(storage);
    first.setDraft("c1", "a", FORMULA_DRAFT);
    first.setDraft("c1", "b", textDraft("other"));
    expect(first.getDraft("c1", "a")).toEqual(FORMULA_DRAFT);
    first.flush();
    const second = createBranchState(storage);
    expect(second.getDraft("c1", "a")).toEqual(FORMULA_DRAFT);
    expect(second.getDraft("c1", "b")).toEqual(textDraft("other"));
    expect(second.getDraft("c1", "c")).toEqual([]);
    expect(second.getDraft("c2", "a")).toEqual([]);
  });

  it("saves after a short delay, or at once on flush", () => {
    vi.useFakeTimers();
    const store = createBranchState(storage);
    store.setDraft("c1", "a", textDraft("hi"));
    expect(storage.data.size).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(storage.data.has(storageKey("c1"))).toBe(true);
    store.setDraft("c1", "a", textDraft("hi there"));
    store.flush();
    expect(createBranchState(storage).getDraft("c1", "a")).toEqual(textDraft("hi there"));
  });

  it("an empty or spaces-only draft leaves no saved record", () => {
    const store = createBranchState(storage);
    store.setDraft("c1", "a", textDraft("hi"));
    store.setDraft("c1", "b", textDraft("keep"));
    store.setDraft("c1", "a", textDraft("   \n "));
    store.flush();
    expect(JSON.parse(storage.data.get(storageKey("c1"))!).threads).toEqual({ b: { draft: textDraft("keep") } });
    store.setDraft("c1", "b", []);
    store.flush();
    expect(storage.data.has(storageKey("c1"))).toBe(false);
    store.setDraft("c1", "z", textDraft("  "));
    store.flush();
    expect(storage.data.size).toBe(0);
  });

  it("clearDraft removes a branch's draft", () => {
    const store = createBranchState(storage);
    store.setDraft("c1", "a", textDraft("hi"));
    store.clearDraft("c1", "a");
    store.flush();
    expect(store.getDraft("c1", "a")).toEqual([]);
    expect(storage.data.size).toBe(0);
  });

  it("lists branches with a draft", () => {
    const store = createBranchState(storage);
    store.setDraft("c1", "a", textDraft("hi"));
    store.setDraft("c1", "b", FORMULA_DRAFT);
    store.setDraft("c1", "c", textDraft(" "));
    store.setDraft("c2", "d", textDraft("elsewhere"));
    expect(store.draftThreads("c1").sort()).toEqual(["a", "b"]);
  });

  it("removes a branch, a list of branches, and a whole conversation", () => {
    const store = createBranchState(storage);
    for (const id of ["a", "b", "c", "d"]) store.setDraft("c1", id, textDraft(id));
    store.setDraft("c2", "x", textDraft("x"));
    store.removeThread("c1", "a");
    store.removeThreads("c1", new Set(["b", "c"]));
    store.flush();
    expect(createBranchState(storage).draftThreads("c1")).toEqual(["d"]);
    store.removeConversation("c2");
    expect(storage.data.has(storageKey("c2"))).toBe(false);
    expect(store.getDraft("c2", "x")).toEqual([]);
  });

  it("a conversation removed before its pending save is not written back", () => {
    vi.useFakeTimers();
    const store = createBranchState(storage);
    store.setDraft("c1", "a", textDraft("hi"));
    store.removeConversation("c1");
    vi.advanceTimersByTime(1000);
    store.flush();
    expect(storage.data.size).toBe(0);
  });

  it("removes a conversation that was never loaded in this session", () => {
    const first = createBranchState(storage);
    first.setDraft("c9", "a", textDraft("old"));
    first.flush();
    createBranchState(storage).removeConversation("c9");
    expect(storage.data.size).toBe(0);
  });

  it("treats unreadable or malformed saved data as no draft", () => {
    storage.data.set(storageKey("c1"), "{not json");
    storage.data.set(
      storageKey("c2"),
      JSON.stringify({ v: 1, threads: { a: { draft: [{ type: "formula", latex: 1 }] }, b: { draft: textDraft("ok") } } }),
    );
    storage.data.set(storageKey("c3"), JSON.stringify([1, 2]));
    const store = createBranchState(storage);
    expect(store.getDraft("c1", "a")).toEqual([]);
    expect(store.getDraft("c2", "a")).toEqual([]);
    expect(store.getDraft("c2", "b")).toEqual(textDraft("ok"));
    expect(store.getDraft("c3", "a")).toEqual([]);
  });

  it("keeps working in memory when the browser refuses storage", () => {
    const refusing: StorageLike = {
      getItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
      removeItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    };
    const store = createBranchState(refusing);
    expect(() => {
      store.setDraft("c1", "a", FORMULA_DRAFT);
      store.setDraft("c1", "b", textDraft("b"));
      store.flush();
      store.removeThread("c1", "b");
      store.flush();
      store.removeConversation("c2");
    }).not.toThrow();
    expect(store.getDraft("c1", "a")).toEqual(FORMULA_DRAFT);
    expect(store.getDraft("c1", "b")).toEqual([]);
    expect(createBranchState(null).getDraft("c1", "a")).toEqual([]);
  });

  it("makes no network request", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const store = createBranchState(storage);
    store.setDraft("c1", "a", FORMULA_DRAFT);
    store.flush();
    store.getDraft("c1", "a");
    store.clearDraft("c1", "a");
    store.removeConversation("c1");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("remembered open branch", () => {
  it("saves and loads the open chat and branch, and null forgets it", () => {
    const storage = memoryStorage();
    expect(loadOpenBranch(storage)).toBeNull();
    saveOpenBranch({ conversationId: "c2", threadId: "t9" }, storage);
    expect(loadOpenBranch(storage)).toEqual({ conversationId: "c2", threadId: "t9" });
    expect(OPEN_BRANCH_KEY.startsWith(BRANCH_STATE_PREFIX)).toBe(false);
    saveOpenBranch(null, storage);
    expect(storage.data.has(OPEN_BRANCH_KEY)).toBe(false);
    expect(loadOpenBranch(storage)).toBeNull();
  });

  it("treats malformed or wrongly shaped saved data as nothing saved", () => {
    const storage = memoryStorage();
    for (const raw of [
      "{not json",
      "null",
      "42",
      '"c2"',
      "[]",
      '{"conversationId":"c2"}',
      '{"conversationId":"","threadId":"t"}',
      '{"conversationId":1,"threadId":"t"}',
    ]) {
      storage.data.set(OPEN_BRANCH_KEY, raw);
      expect(loadOpenBranch(storage)).toBeNull();
    }
  });

  it("refused storage loads nothing and saving does not throw", () => {
    const refuse = () => {
      throw new DOMException("denied", "SecurityError");
    };
    const storage: StorageLike = { getItem: refuse, setItem: refuse, removeItem: refuse };
    expect(loadOpenBranch(storage)).toBeNull();
    expect(() => saveOpenBranch({ conversationId: "c1", threadId: "t" }, storage)).not.toThrow();
    expect(() => saveOpenBranch(null, storage)).not.toThrow();
    expect(loadOpenBranch(null)).toBeNull();
  });
});
