import type { Editor } from "@tiptap/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import { App } from "./App";
import { OPEN_BRANCH_KEY } from "./branchState";
import { docToDraft, type Draft } from "./draft";
import type { Conversation, Message, Suggestion, Thread, ThreadView, Tree } from "./types";

vi.mock("./api");
vi.mock("plotly.js-dist-min", () => ({
  default: { react: vi.fn(() => Promise.resolve()), purge: vi.fn(), Plots: { resize: vi.fn() } },
}));
const mocked = vi.mocked(api);

const CHAT: Conversation = {
  id: "c1",
  goal: "Trip",
  goal_snippet: "Trip",
  created_at: "2026-01-01T00:00:00Z",
  last_used_at: "2026-01-01T00:00:00Z",
  favorite: false,
  side_chat_count: 1,
};

const CENTER: Thread = {
  id: "center",
  conversation_id: "c1",
  parent_thread_id: null,
  fork_message_id: null,
  title: "Trip",
  created_at: "2026-01-01T00:00:00Z",
};
const SIDE: Thread = { ...CENTER, id: "side", parent_thread_id: "center", fork_message_id: "a1", title: "Side" };

function msg(id: string, threadId: string, role: "user" | "assistant", text: string, isNote = false): Message {
  return {
    id,
    parent_id: null,
    role,
    content: [{ type: "text", text }],
    thread_id: threadId,
    created_at: "2026-01-01T00:00:00Z",
    is_note: isNote,
    usage: null,
  };
}

let marked: Set<string>;
let scrolls: number;

function serverView(thread: Thread, messages: Message[]): ThreadView {
  return {
    thread,
    messages: messages.map((m) => ({ ...m, bookmarked: marked.has(m.id) })),
    forked_from: null,
    ancestry: [],
  };
}

beforeAll(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  });
  class DOMMatrixStub {
    m22 = 1;
  }
  vi.stubGlobal("DOMMatrixReadOnly", DOMMatrixStub);
  window.DOMMatrixReadOnly = DOMMatrixStub as unknown as typeof DOMMatrixReadOnly;
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
      onchange: null,
    })) as unknown as typeof window.matchMedia;
  }
  HTMLCanvasElement.prototype.getContext = (() => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 8 }),
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

beforeEach(() => {
  // A fresh browser each test: the remembered open branch must not leak between tests.
  localStorage.clear();
  marked = new Set();
  scrolls = 0;
  Element.prototype.scrollIntoView = () => {
    scrolls += 1;
  };
  const centerMessages = [
    msg("u1", "center", "user", "question one"),
    msg("a1", "center", "assistant", "answer one"),
    msg("n1", "center", "user", "a note to self", true),
  ];
  const sideMessages = [msg("u2", "side", "user", "side question"), msg("a2", "side", "assistant", "side answer")];
  mocked.listConversations.mockResolvedValue([CHAT]);
  mocked.getTree.mockResolvedValue({ conversation_id: "c1", goal: "Trip", threads: [CENTER, SIDE] } as Tree);
  mocked.listDocuments.mockResolvedValue([]);
  mocked.getMessages.mockImplementation(async (id) =>
    id === "side" ? serverView(SIDE, sideMessages) : serverView(CENTER, centerMessages),
  );
  mocked.setBookmark.mockImplementation(async (id, on) => {
    if (on) marked.add(id);
    else marked.delete(id);
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const bookmarkButtons = () => screen.queryAllByRole("button", { name: /^(Bookmark this message|Remove bookmark)$/ });

describe("Bookmark buttons in the app", () => {
  it("shows a bookmark button on every finished message, notes included, without hover", async () => {
    render(<App />);
    await screen.findByText("answer one");
    expect(bookmarkButtons()).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: "Bookmark this message" })).toHaveLength(3);
  });

  it("shows a bookmark button on every message of a side chat", async () => {
    render(<App />);
    await screen.findByText("answer one");
    mocked.getMessages.mockClear();
    const sideLink = (await screen.findAllByText("Side"))[0]!;
    fireEvent.click(sideLink);
    await screen.findByText("side answer");
    expect(bookmarkButtons()).toHaveLength(2);
  });

  it("bookmarking fills the button and survives a reload", async () => {
    const first = render(<App />);
    await screen.findByText("answer one");
    fireEvent.click(screen.getAllByRole("button", { name: "Bookmark this message" })[1]!);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Remove bookmark" })).toHaveLength(1));
    expect(mocked.setBookmark).toHaveBeenCalledWith("a1", true);

    first.unmount();
    render(<App />);
    await screen.findByText("answer one");
    const filled = screen.getAllByRole("button", { name: "Remove bookmark" });
    expect(filled).toHaveLength(1);
    expect(filled[0]!.closest("article")?.getAttribute("data-message-id")).toBe("a1");
  });

  it("removing a bookmark empties the button and survives a reload", async () => {
    marked.add("a1");
    const first = render(<App />);
    await screen.findByText("answer one");
    fireEvent.click(screen.getByRole("button", { name: "Remove bookmark" }));
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "Remove bookmark" })).toHaveLength(0));
    expect(mocked.setBookmark).toHaveBeenCalledWith("a1", false);

    first.unmount();
    render(<App />);
    await screen.findByText("answer one");
    expect(screen.queryAllByRole("button", { name: "Remove bookmark" })).toHaveLength(0);
    expect(bookmarkButtons()).toHaveLength(3);
  });

  it("a failed bookmark save puts the button back and shows an error", async () => {
    mocked.setBookmark.mockRejectedValue(new Error("boom"));
    render(<App />);
    await screen.findByText("answer one");
    fireEvent.click(screen.getAllByRole("button", { name: "Bookmark this message" })[0]!);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't save that bookmark");
    expect(screen.getAllByRole("button", { name: "Bookmark this message" })).toHaveLength(3);
    expect(screen.queryAllByRole("button", { name: "Remove bookmark" })).toHaveLength(0);
  });

  it("pressing bookmark keeps the open chat and does not scroll", async () => {
    render(<App />);
    await screen.findByText("answer one");
    mocked.getMessages.mockClear();
    mocked.getTree.mockClear();
    const before = scrolls;
    fireEvent.click(screen.getAllByRole("button", { name: "Bookmark this message" })[0]!);
    await waitFor(() => expect(mocked.setBookmark).toHaveBeenCalled());
    await screen.findByRole("button", { name: "Remove bookmark" });
    expect(scrolls).toBe(before);
    expect(mocked.getMessages).not.toHaveBeenCalled();
    expect(mocked.getTree).not.toHaveBeenCalled();
    expect(screen.getByText("answer one")).toBeTruthy();
  });
});

describe("Per-branch drafts", () => {
  const KEY = "tangents-branch-state:c1";
  const OTHER: Conversation = { ...CHAT, id: "c2", goal: "Other chat", goal_snippet: "Other chat", side_chat_count: 0 };
  const OTHER_CENTER: Thread = { ...CENTER, id: "o-center", conversation_id: "c2", title: "Other chat" };
  const B: Thread = { ...CENTER, id: "b", parent_thread_id: "center", fork_message_id: "a1", title: "Beta" };
  const C: Thread = { ...CENTER, id: "c", parent_thread_id: "center", fork_message_id: "a1", title: "Gamma" };
  const L1: Thread = { ...CENTER, id: "l1", parent_thread_id: "center", fork_message_id: "a1", title: "Level one" };
  const L2: Thread = { ...CENTER, id: "l2", parent_thread_id: "l1", fork_message_id: "a1", title: "Level two" };
  const L3: Thread = { ...CENTER, id: "l3", parent_thread_id: "l2", fork_message_id: "a1", title: "Level three" };
  const FORMULA = { type: "formula" as const, id: "f1", latex: "\\frac{1}{2}", spoken: "one half" };

  let threads: Thread[];

  function useThreads(list: Thread[]) {
    threads = list;
    mocked.getTree.mockImplementation(async (id) =>
      id === "c2"
        ? ({ conversation_id: "c2", goal: "Other chat", threads: [OTHER_CENTER] } as Tree)
        : ({ conversation_id: "c1", goal: "Trip", threads } as Tree),
    );
    mocked.getMessages.mockImplementation(async (id) => {
      if (id === "o-center") return serverView(OTHER_CENTER, [msg("ou", "o-center", "user", "hello other")]);
      const thread = threads.find((t) => t.id === id) ?? CENTER;
      return serverView(
        thread,
        id === "center"
          ? [msg("u1", "center", "user", "question one"), msg("a1", "center", "assistant", "answer one")]
          : [msg(`m-${id}`, id, "assistant", `inside ${thread.title}`)],
      );
    });
  }

  beforeEach(() => {
    localStorage.clear();
    useThreads([CENTER, SIDE]);
  });

  const box = () => screen.getByRole("textbox", { name: "Message" });
  const editor = () => (box() as unknown as { editor: Editor }).editor;
  const shownDraft = () => docToDraft(editor().getJSON());
  function type(content: string | object) {
    act(() => {
      editor().commands.insertContent(content);
    });
  }
  function typeFormula() {
    type({ type: "formula", attrs: { ...FORMULA } });
  }
  async function start() {
    const result = render(<App />);
    await screen.findByText("answer one");
    return result;
  }
  async function reload(first: { unmount: () => void }) {
    first.unmount();
    cleanup();
    // These tests are about drafts, not where a reload lands: start from the main chat as before.
    localStorage.removeItem(OPEN_BRANCH_KEY);
    return start();
  }
  /** Clicks a branch in the tree and waits for its messages. */
  async function open(title: string, wait = true) {
    const target = title === "Trip" ? "answer one" : `inside ${title}`;
    fireEvent.click(within(document.querySelector("aside")!).getByText(title));
    if (wait) await screen.findByText(target);
  }
  function saved(): Record<string, { draft: Draft }> {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as { threads: Record<string, { draft: Draft }> }).threads : {};
  }
  function pageHide() {
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
  }

  it("A1 a side chat's draft comes back after visiting another side chat, which never shows it", async () => {
    useThreads([CENTER, B, C]);
    await start();
    await open("Beta");
    type("Half-written thought about beta");
    await open("Gamma");
    expect(shownDraft()).toEqual([]);
    expect(box().textContent).toBe("");
    await open("Beta");
    expect(shownDraft()).toEqual([{ type: "text", text: "Half-written thought about beta" }]);
    await open("Gamma");
    expect(box().textContent).toBe("");
  });

  it("A2 a formula box and dictated text come back as a formula box and text in the same order", async () => {
    installFakeMic();
    mocked.transcribe.mockResolvedValue({ text: "then check it" });
    mocked.parseSpokenMath.mockResolvedValue([{ type: "text", text: "then check it" }]);
    await start();
    await open("Side");
    type("Solve ");
    typeFormula();
    await dictate();
    await waitFor(() => expect(box().textContent).toContain("then check it"));
    const before = shownDraft();
    expect(before).toEqual([{ type: "text", text: "Solve " }, FORMULA, { type: "text", text: " then check it" }]);

    await open("Trip");
    expect(box().textContent).toBe("");
    await open("Side");
    expect(shownDraft()).toEqual(before);
    const chip = screen.getByRole("img", { name: "Formula: \\frac{1}{2}" });
    const nodes = [...box().querySelectorAll("p")].flatMap((p) => [...p.childNodes]);
    const order = nodes
      .map((node) => (node.contains(chip) ? "formula" : (node.textContent ?? "").trim()))
      .filter(Boolean);
    expect(order).toEqual(["Solve", "formula", "then check it"]);
    expect(box().textContent).not.toContain("$");
  });

  it("A3 a draft three side chats deep survives a reload, formula box included", async () => {
    useThreads([CENTER, L1, L2, L3]);
    const first = await start();
    await open("Level three");
    type("Deep idea ");
    typeFormula();
    await reload(first);
    expect(box().textContent).toBe("");
    await open("Level three");
    expect(shownDraft()).toEqual([{ type: "text", text: "Deep idea " }, FORMULA]);
    expect(screen.getByRole("img", { name: "Formula: \\frac{1}{2}" })).toBeTruthy();
  });

  it("A4 main chat, side chat and nested side chat each keep their own draft in any order", async () => {
    useThreads([CENTER, L1, L2]);
    await start();
    type("main draft");
    await open("Level one");
    type("side draft");
    await open("Level two");
    type("nested draft");
    for (const [title, value] of [
      ["Trip", "main draft"],
      ["Level two", "nested draft"],
      ["Level one", "side draft"],
      ["Level two", "nested draft"],
      ["Trip", "main draft"],
      ["Level one", "side draft"],
    ] as const) {
      await open(title);
      expect(shownDraft()).toEqual([{ type: "text", text: value }]);
    }
  });

  it("A5 quick clicks through three loading branches keep each draft in its own branch", async () => {
    useThreads([CENTER, L1, B, C]);
    await start();
    const pending = new Map<string, (view: ThreadView) => void>();
    const real = mocked.getMessages.getMockImplementation()!;
    mocked.getMessages.mockImplementation((id) => new Promise<ThreadView>((resolve) => pending.set(id, resolve)));
    await open("Level one", false);
    type("one");
    await open("Beta", false);
    type("two");
    await open("Gamma", false);
    type("three");
    // Answers arrive out of order.
    for (const id of ["c", "l1", "b"]) {
      const view = await real(id);
      await act(async () => pending.get(id)!(view));
    }
    mocked.getMessages.mockImplementation(real);
    expect(screen.getByText("inside Gamma")).toBeTruthy();
    expect(screen.queryByText("inside Beta")).toBeNull();
    expect(shownDraft()).toEqual([{ type: "text", text: "three" }]);
    for (const [title, value] of [
      ["Level one", "one"],
      ["Beta", "two"],
      ["Gamma", "three"],
    ] as const) {
      await open(title);
      expect(shownDraft()).toEqual([{ type: "text", text: value }]);
    }
    await open("Trip");
    expect(shownDraft()).toEqual([]);
    pageHide();
    expect(Object.keys(saved()).sort()).toEqual(["b", "c", "l1"]);
  });

  it("dictation that finishes after switching goes to the branch where it started", async () => {
    installFakeMic();
    let answer: (value: { text: string }) => void = () => undefined;
    mocked.transcribe.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    mocked.parseSpokenMath.mockResolvedValue([{ type: "text", text: "spoken in side" }]);
    await start();
    await open("Side");
    type("typed");
    await dictate();
    await open("Trip");
    await act(async () => answer({ text: "spoken in side" }));
    await waitFor(() => expect(mocked.parseSpokenMath).toHaveBeenCalled());
    await act(async () => undefined);
    expect(box().textContent).toBe("");
    await open("Side");
    expect(shownDraft()).toEqual([{ type: "text", text: "typed spoken in side" }]);
  });

  it("A6 a sent message leaves that branch's box empty after leaving, returning and reloading", async () => {
    mocked.streamMessage.mockImplementation(async (threadId, content, ...rest) => {
      const onEvent = rest[rest.length - 1] as (event: unknown) => void;
      onEvent({ event: "user_message", data: msg("sent", threadId, "user", content) });
    });
    const first = await start();
    await open("Side");
    type("ship it");
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(mocked.streamMessage).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: /Chats/ }).hasAttribute("disabled")).toBe(false));
    expect(mocked.streamMessage.mock.calls[0]![0]).toBe("side");
    expect(box().textContent).toBe("");
    await open("Trip");
    await open("Side");
    expect(box().textContent).toBe("");
    await reload(first);
    await open("Side");
    expect(box().textContent).toBe("");
    expect(saved()).toEqual({});
  });

  it("A7 a failed send brings back the full draft, formula included, and it survives a reload", async () => {
    mocked.streamMessage.mockImplementation(async (...args) => {
      const onEvent = args[args.length - 1] as (event: unknown) => void;
      onEvent({ event: "error", data: { error: "Claude is overloaded" } });
    });
    const first = await start();
    await open("Side");
    type("Explain ");
    typeFormula();
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    await screen.findByText(/Claude is overloaded/);
    await waitFor(() => expect(screen.getByRole("button", { name: /Chats/ }).hasAttribute("disabled")).toBe(false));
    expect(shownDraft()).toEqual([{ type: "text", text: "Explain " }, FORMULA]);
    expect(screen.getByRole("img", { name: "Formula: \\frac{1}{2}" })).toBeTruthy();
    await reload(first);
    await open("Side");
    expect(shownDraft()).toEqual([{ type: "text", text: "Explain " }, FORMULA]);
    expect(screen.getByRole("img", { name: "Formula: \\frac{1}{2}" })).toBeTruthy();
  });

  it("a send that throws also gives the draft back to its branch", async () => {
    mocked.streamMessage.mockRejectedValue(new Error("network down"));
    const first = await start();
    await open("Side");
    type("Try ");
    typeFormula();
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    await screen.findByText(/network down/);
    await waitFor(() => expect(shownDraft()).toEqual([{ type: "text", text: "Try " }, FORMULA]));
    await reload(first);
    await open("Side");
    expect(shownDraft()).toEqual([{ type: "text", text: "Try " }, FORMULA]);
  });

  it("A8 a draft survives switching chats from the Chats menu, opening a search result and a bookmark", async () => {
    mocked.listConversations.mockResolvedValue([CHAT, OTHER]);
    mocked.searchMessages.mockResolvedValue({
      query: "hello",
      truncated: false,
      chats: [{ conversation_id: "c2", conversation_name: "Other chat", total: 1, latest_at: CHAT.created_at }],
      results: [
        {
          conversation_id: "c2",
          conversation_name: "Other chat",
          thread_id: "o-center",
          thread_title: "Other chat",
          is_side_node: false,
          message_id: "ou",
          role: "user",
          created_at: CHAT.created_at,
          snippet: "a found message",
        },
      ],
    });
    mocked.listBookmarks.mockResolvedValue([
      {
        message_id: "a1",
        thread_id: "center",
        thread_title: "Trip",
        is_side_node: false,
        role: "assistant",
        snippet: "bookmarked answer",
        created_at: CHAT.created_at,
      },
    ]);
    const draftText = [{ type: "text", text: "keep me" }];
    async function backToSide() {
      fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
      fireEvent.click(await screen.findByRole("option", { name: /Trip/ }));
      await screen.findByText("answer one");
      expect(box().textContent).toBe("");
      await open("Side");
      expect(shownDraft()).toEqual(draftText);
    }

    await start();
    await open("Side");
    type("keep me");

    fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Other chat/ }));
    await screen.findByText("hello other");
    expect(box().textContent).toBe("");
    await backToSide();

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const input = screen.getByRole("searchbox", { name: "Search all chats" });
    fireEvent.change(input, { target: { value: "hello" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(await screen.findByText("a found message"));
    await screen.findByText("hello other");
    expect(box().textContent).toBe("");
    await backToSide();

    fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
    fireEvent.click(await screen.findByText("bookmarked answer"));
    await waitFor(() => expect(screen.queryByText("inside Side")).toBeNull());
    await screen.findByText("answer one");
    expect(box().textContent).toBe("");
    await open("Side");
    expect(shownDraft()).toEqual(draftText);
  });

  it("A9 deleting a branch or a conversation removes their saved drafts", async () => {
    useThreads([CENTER, L1, L2, L3]);
    mocked.listConversations.mockResolvedValue([CHAT, OTHER]);
    localStorage.setItem(
      "tangents-branch-state:c2",
      JSON.stringify({ v: 1, threads: { "o-center": { draft: [{ type: "text", text: "other draft" }] } } }),
    );
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await start();
    type("main");
    await open("Level one");
    type("one");
    await open("Level two");
    type("two");
    await open("Level three");
    type("three");
    pageHide();
    expect(Object.keys(saved()).sort()).toEqual(["center", "l1", "l2", "l3"]);

    // A failed delete keeps the drafts.
    mocked.deleteThread.mockRejectedValueOnce(new Error("nope"));
    fireEvent.click(document.querySelector('button[aria-label="Delete Level two"]')!);
    await screen.findByText("nope");
    expect(Object.keys(saved()).sort()).toEqual(["center", "l1", "l2", "l3"]);

    mocked.deleteThread.mockResolvedValue(undefined as never);
    useThreads([CENTER, L1]);
    fireEvent.click(document.querySelector('button[aria-label="Delete Level two"]')!);
    await waitFor(() => expect(Object.keys(saved()).sort()).toEqual(["center", "l1"]));
    await screen.findByText("inside Level one");
    expect(shownDraft()).toEqual([{ type: "text", text: "one" }]);

    // Deleting a conversation that is not open removes all of its drafts.
    mocked.deleteConversation.mockResolvedValue(undefined as never);
    fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Other chat" }));
    await waitFor(() => expect(localStorage.getItem("tangents-branch-state:c2")).toBeNull());
    expect(Object.keys(saved()).sort()).toEqual(["center", "l1"]);

    // Deleting the open conversation removes its drafts too.
    mocked.listConversations.mockResolvedValue([CHAT]);
    fireEvent.click(screen.getByRole("button", { name: "Delete Trip" }));
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
    confirm.mockRestore();
  });

  it("A10 typing, saving, restoring and clearing a draft makes no server request", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("no network in tests")));
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      await start();
      await open("Side");
      vi.clearAllMocks();
      const calls = () =>
        Object.entries(mocked)
          .filter(([, fn]) => typeof fn === "function" && "mock" in fn && (fn as { mock: { calls: unknown[] } }).mock.calls.length > 0)
          .map(([name]) => name);

      type("private thought ");
      typeFormula();
      pageHide();
      expect(saved().side).toBeTruthy();
      expect(calls()).toEqual([]);

      await open("Trip");
      await open("Side");
      expect(shownDraft()).toEqual([{ type: "text", text: "private thought " }, FORMULA]);
      // Moving between branches loads their messages, as it always did; nothing else.
      expect(calls()).toEqual(["getMessages"]);
      vi.clearAllMocks();

      act(() => {
        editor().commands.clearContent(true);
      });
      pageHide();
      expect(saved().side).toBeUndefined();
      expect(calls()).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("A11 drafts still follow their branch when the browser refuses storage, with no error shown", async () => {
    const working = globalThis.localStorage;
    const refuse = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
    // Storage is full: nothing can be written (reads find nothing saved).
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: refuse, removeItem: refuse, clear: refuse });
    try {
      useThreads([CENTER, B, C]);
      await start();
      type("main words");
      await open("Beta");
      type("beta words");
      pageHide();
      await open("Gamma");
      type("gamma words");
      await open("Beta");
      expect(shownDraft()).toEqual([{ type: "text", text: "beta words" }]);
      await open("Trip");
      expect(shownDraft()).toEqual([{ type: "text", text: "main words" }]);
      await open("Gamma");
      expect(shownDraft()).toEqual([{ type: "text", text: "gamma words" }]);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.body.textContent).not.toMatch(/quota|couldn't save|could not save/i);
    } finally {
      vi.stubGlobal("localStorage", working);
    }
  });

  it("A12 a blank or spaces-only draft leaves no saved record", async () => {
    await start();
    await open("Side");
    type("    ");
    pageHide();
    expect(saved().side).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBeNull();

    type("words");
    pageHide();
    expect(saved().side).toBeTruthy();
    act(() => {
      editor().commands.setContent(
        { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "   " }] }] },
        { emitUpdate: true },
      );
    });
    pageHide();
    expect(saved().side).toBeUndefined();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  describe("tree dots for unsent drafts", () => {
    /** The tree card showing this title. */
    function card(title: string): HTMLElement {
      const label = within(document.querySelector("aside")!).getByText(title);
      return label.closest<HTMLElement>(".react-flow__node")!;
    }
    // jsdom can't measure cards, so React Flow keeps them visibility:hidden and
    // they get no computed name: find img roles, then check the label.
    function hasDot(title: string): boolean {
      return within(card(title))
        .queryAllByRole("img", { hidden: true })
        .some((el) => el.getAttribute("aria-label") === "Unsent draft");
    }
    function clearBox() {
      act(() => {
        editor().commands.setContent({ type: "doc", content: [{ type: "paragraph" }] }, { emitUpdate: true });
      });
    }
    async function settled() {
      await waitFor(() => expect(screen.getByRole("button", { name: /Chats/ }).hasAttribute("disabled")).toBe(false));
    }

    it("DRAFTS-2 A2 typing in the open branch shows its tree dot and clearing the text hides it", async () => {
      await start();
      await open("Side");
      expect(hasDot("Side")).toBe(false);
      expect(hasDot("Trip")).toBe(false);
      type("h");
      expect(hasDot("Side")).toBe(true);
      type("ello");
      expect(hasDot("Side")).toBe(true);
      expect(hasDot("Trip")).toBe(false);
      clearBox();
      expect(hasDot("Side")).toBe(false);
    });

    it("DRAFTS-2 A3 the tree dot goes after a successful send and stays after a failed one", async () => {
      mocked.streamMessage.mockImplementationOnce(async (threadId, content, ...rest) => {
        const onEvent = rest[rest.length - 1] as (event: unknown) => void;
        onEvent({ event: "user_message", data: msg("sent", threadId, "user", content) });
      });
      await start();
      await open("Side");
      type("ship it");
      expect(hasDot("Side")).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: /Send/ }));
      await waitFor(() => expect(mocked.streamMessage).toHaveBeenCalledTimes(1));
      await settled();
      expect(hasDot("Side")).toBe(false);

      mocked.streamMessage.mockImplementationOnce(async (...args) => {
        const onEvent = args[args.length - 1] as (event: unknown) => void;
        onEvent({ event: "error", data: { error: "Claude is overloaded" } });
      });
      type("try again");
      fireEvent.click(screen.getByRole("button", { name: /Send/ }));
      await screen.findByText(/Claude is overloaded/);
      await settled();
      expect(hasDot("Side")).toBe(true);
    });

    it("DRAFTS-2 A4 after a reload every branch with a saved draft shows its dot, nested side chats included", async () => {
      useThreads([CENTER, L1, L2, L3]);
      const first = await start();
      type("main draft");
      await open("Level one");
      type("side draft");
      await open("Level three");
      type("deep draft");
      await reload(first);
      expect(hasDot("Trip")).toBe(true);
      expect(hasDot("Level one")).toBe(true);
      expect(hasDot("Level two")).toBe(false);
      expect(hasDot("Level three")).toBe(true);
    });

    it("DRAFTS-2 A6 a draft of only spaces shows no tree dot", async () => {
      await start();
      await open("Side");
      type("    ");
      expect(hasDot("Side")).toBe(false);
      type("x");
      expect(hasDot("Side")).toBe(true);
    });
  });
});

describe("Reopening where I left off", () => {
  const OTHER: Conversation = { ...CHAT, id: "c2", goal: "Other chat", goal_snippet: "Other chat", side_chat_count: 2 };
  const O_CENTER: Thread = { ...CENTER, id: "o-center", conversation_id: "c2", title: "Other chat" };
  const MOONS: Thread = { ...O_CENTER, id: "o-side", parent_thread_id: "o-center", fork_message_id: "ou", title: "Moons" };
  const CRATERS: Thread = { ...O_CENTER, id: "o-nest", parent_thread_id: "o-side", fork_message_id: "ou", title: "Craters" };

  let otherThreads: Thread[];

  beforeEach(() => {
    otherThreads = [O_CENTER, MOONS, CRATERS];
    mocked.listConversations.mockResolvedValue([CHAT, OTHER]);
    mocked.getTree.mockImplementation(async (id) =>
      id === "c2"
        ? ({ conversation_id: "c2", goal: "Other chat", threads: otherThreads } as Tree)
        : ({ conversation_id: "c1", goal: "Trip", threads: [CENTER, SIDE] } as Tree),
    );
    mocked.getMessages.mockImplementation(async (id) => {
      if (id === "o-center")
        return {
          ...serverView(O_CENTER, [msg("ou", "o-center", "user", "hello other")]),
          ancestry: [{ id: "o-center", title: "Other chat" }],
        };
      if (id === "o-side")
        return {
          ...serverView(MOONS, [msg("m-moons", "o-side", "assistant", "inside Moons")]),
          ancestry: [O_CENTER, MOONS].map(({ id: crumb, title }) => ({ id: crumb, title })),
        };
      if (id === "o-nest")
        return {
          ...serverView(CRATERS, [msg("m-craters", "o-nest", "assistant", "inside Craters")]),
          ancestry: [O_CENTER, MOONS, CRATERS].map(({ id: crumb, title }) => ({ id: crumb, title })),
        };
      if (id === "side") return serverView(SIDE, [msg("a2", "side", "assistant", "side answer")]);
      return serverView(CENTER, [msg("u1", "center", "user", "question one"), msg("a1", "center", "assistant", "answer one")]);
    });
  });

  const box = () => screen.getByRole("textbox", { name: "Message" });
  const editor = () => (box() as unknown as { editor: Editor }).editor;
  function type(text: string) {
    act(() => {
      editor().commands.insertContent(text);
    });
  }
  const aside = () => document.querySelector("aside")!;
  async function openInTree(title: string) {
    fireEvent.click(within(aside()).getByText(title));
    await screen.findByText(`inside ${title}`);
  }
  async function openOtherChat() {
    fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Other chat/ }));
    await screen.findByText("hello other");
  }
  /** Unmounts and mounts the app again with the same browser storage; returns the new render. */
  function reload(first: { unmount: () => void }) {
    first.unmount();
    cleanup();
    mocked.getTree.mockClear();
    mocked.getMessages.mockClear();
    return render(<App />);
  }
  const treeIds = () => mocked.getTree.mock.calls.map(([id]) => id);
  function expectNoError() {
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.body.textContent).not.toMatch(/error|could not|couldn't|not found/i);
  }
  function highlighted(title: string) {
    return within(aside())
      .getAllByText(title)
      .some((node) => node.closest(".ring-2") !== null);
  }

  it("A1 a reload in a nested side chat of the second chat reopens it, highlighted, with its draft", async () => {
    const first = render(<App />);
    await screen.findByText("answer one");
    await openOtherChat();
    await openInTree("Moons");
    await openInTree("Craters");
    type("half a thought about craters");

    reload(first);
    await screen.findByText("inside Craters");
    expect(screen.queryByText("answer one")).toBeNull();
    expect(treeIds()).toEqual(["c2"]);
    expect(mocked.getMessages.mock.calls.map(([id]) => id)).toEqual(["o-nest"]);
    await waitFor(() => expect(highlighted("Craters")).toBe(true));
    expect(highlighted("Moons")).toBe(false);
    const path = screen.getByRole("navigation");
    expect([...path.querySelectorAll("li")].map((li) => li.textContent?.replace("›", "").trim())).toEqual([
      "Other chat",
      "Moons",
      "Craters",
    ]);
    expect(path.querySelector("[aria-current='page']")?.textContent).toBe("Craters");
    expect(box().textContent).toBe("half a thought about craters");
    expectNoError();
  });

  it("A2 a reload in the second chat's main chat reopens that main chat, not the first chat", async () => {
    const first = render(<App />);
    await screen.findByText("answer one");
    await openOtherChat();

    reload(first);
    await screen.findByText("hello other");
    expect(screen.queryByText("answer one")).toBeNull();
    expect(treeIds()).toEqual(["c2"]);
    await waitFor(() => expect(highlighted("Other chat")).toBe(true));
    expectNoError();
  });

  it("A3 a remembered chat that no longer exists opens the first chat at its main chat with no error", async () => {
    const first = render(<App />);
    await screen.findByText("answer one");
    await openOtherChat();
    await openInTree("Moons");

    // The chat was deleted elsewhere before the reload.
    mocked.listConversations.mockResolvedValue([CHAT]);
    reload(first);
    await screen.findByText("answer one");
    expect(treeIds()).toEqual(["c1"]);
    expect(screen.queryByText("inside Moons")).toBeNull();
    expectNoError();
  });

  it("A6 deleting a side chat directly under the main chat and reloading reopens the main chat", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mocked.deleteThread.mockResolvedValue(undefined as never);
    const first = render(<App />);
    await screen.findByText("answer one");
    await openOtherChat();
    await openInTree("Moons");

    otherThreads = [O_CENTER];
    fireEvent.click(document.querySelector('button[aria-label="Delete Moons"]')!);
    await screen.findByText("hello other");
    confirm.mockRestore();

    reload(first);
    await screen.findByText("hello other");
    expect(screen.queryByText("answer one")).toBeNull();
    expect(treeIds()).toEqual(["c2"]);
    expectNoError();
  });

  it("A4 a side chat deleted in another tab opens its chat's main chat on reload with no error", async () => {
    const first = render(<App />);
    await screen.findByText("answer one");
    await openOtherChat();
    await openInTree("Moons");
    await openInTree("Craters");

    // Another tab deleted the side chat; this page still remembers it.
    otherThreads = [O_CENTER];
    reload(first);
    await screen.findByText("hello other");
    expect(screen.queryByText("answer one")).toBeNull();
    expect(screen.queryByText("inside Craters")).toBeNull();
    expect(treeIds()).toEqual(["c2"]);
    await waitFor(() => expect(highlighted("Other chat")).toBe(true));
    const path = screen.getByRole("navigation");
    expect([...path.querySelectorAll("li")].map((li) => li.textContent?.replace("›", "").trim())).toEqual([
      "Other chat",
    ]);
    expectNoError();
  });

  it("A6 deleting the open side chat and reloading reopens the parent side chat the app moved to, with no error", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mocked.deleteThread.mockResolvedValue(undefined as never);
    const first = render(<App />);
    await screen.findByText("answer one");
    await openOtherChat();
    await openInTree("Moons");
    await openInTree("Craters");

    otherThreads = [O_CENTER, MOONS];
    fireEvent.click(document.querySelector('button[aria-label="Delete Craters"]')!);
    await screen.findByText("inside Moons");
    confirm.mockRestore();

    reload(first);
    await screen.findByText("inside Moons");
    expect(screen.queryByText("answer one")).toBeNull();
    expect(treeIds()).toEqual(["c2"]);
    await waitFor(() => expect(highlighted("Moons")).toBe(true));
    const path = screen.getByRole("navigation");
    expect([...path.querySelectorAll("li")].map((li) => li.textContent?.replace("›", "").trim())).toEqual([
      "Other chat",
      "Moons",
    ]);
    expect(path.querySelector("[aria-current='page']")?.textContent).toBe("Moons");
    expectNoError();
  });

  it("A5 when the browser refuses storage a reload opens the first chat with no error", async () => {
    const working = globalThis.localStorage;
    const refuse = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
    // The browser refuses to store anything (reads find nothing saved), as in the drafts test A11.
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: refuse, removeItem: refuse, clear: refuse });
    try {
      const first = render(<App />);
      await screen.findByText("answer one");
      await openOtherChat();
      await openInTree("Moons");

      reload(first);
      await screen.findByText("answer one");
      expect(treeIds()).toEqual(["c1"]);
      expectNoError();
    } finally {
      vi.stubGlobal("localStorage", working);
    }
  });

  it("malformed saved data opens the first chat with no error", async () => {
    localStorage.setItem(OPEN_BRANCH_KEY, "{oops");
    render(<App />);
    await screen.findByText("answer one");
    expect(treeIds()).toEqual(["c1"]);
    expectNoError();
  });

  it("with no chats the welcome screen shows, even with a remembered place", async () => {
    localStorage.setItem(OPEN_BRANCH_KEY, JSON.stringify({ v: 1, conversationId: "c2", threadId: "o-side" }));
    mocked.listConversations.mockResolvedValue([]);
    render(<App />);
    await screen.findByRole("button", { name: "New conversation" });
    expect(mocked.getTree).not.toHaveBeenCalled();
  });

  it("deleting the last chat forgets the remembered place", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mocked.deleteConversation.mockResolvedValue(undefined as never);
    mocked.listConversations.mockResolvedValue([CHAT]);
    render(<App />);
    await screen.findByText("answer one");
    expect(localStorage.getItem(OPEN_BRANCH_KEY)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Trip" }));
    await screen.findByRole("button", { name: "New conversation" });
    expect(localStorage.getItem(OPEN_BRANCH_KEY)).toBeNull();
    confirm.mockRestore();
  });
});

/** Pretends the window is phone width (below md) or desktop for matchMedia; returns the undo. */
function stubWidth(phone: boolean): () => void {
  const originalMatch = window.matchMedia;
  const originalWidth = window.innerWidth;
  window.matchMedia = ((query: string) => ({
    matches: query === "(max-width: 767px)" ? phone : false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: phone ? 400 : 1280 });
  return () => {
    window.matchMedia = originalMatch;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
  };
}

/** Sends a wheel event and says whether anything stopped the browser from scrolling with it. */
function wheelPrevented(target: Element): boolean {
  const event = new WheelEvent("wheel", { deltaY: 300, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

const hasClass = (el: Element, name: string) => el.classList.contains(name);

describe("Per-branch reading place", () => {
  const KEY = "tangents-branch-state:c1";
  const ROW = 100;
  const VIEWPORT = 300;
  const OTHER: Conversation = { ...CHAT, id: "c2", goal: "Other chat", goal_snippet: "Other chat", side_chat_count: 0 };
  const OTHER_CENTER: Thread = { ...CENTER, id: "o-center", conversation_id: "c2", title: "Other chat" };
  const B: Thread = { ...CENTER, id: "b", parent_thread_id: "center", fork_message_id: "center-m1", title: "Beta" };
  const C: Thread = { ...CENTER, id: "c", parent_thread_id: "center", fork_message_id: "center-m1", title: "Gamma" };
  const L1: Thread = { ...CENTER, id: "l1", parent_thread_id: "center", fork_message_id: "center-m1", title: "Level one" };
  const L2: Thread = { ...CENTER, id: "l2", parent_thread_id: "l1", fork_message_id: "center-m1", title: "Level two" };
  const L3: Thread = { ...CENTER, id: "l3", parent_thread_id: "l2", fork_message_id: "center-m1", title: "Level three" };

  let threads: Thread[];
  let counts: Record<string, number>;
  /** What scrollIntoView was last called on: "bottom" or a message id. */
  let intoView: string[];
  const restore: (() => void)[] = [];

  function longChat(thread: Thread, count = 10): Message[] {
    return Array.from({ length: count }, (_, i) =>
      msg(`${thread.id}-m${i}`, thread.id, i % 2 ? "assistant" : "user", i === 0 ? `start of ${thread.title}` : `${thread.title} line ${i}`),
    );
  }

  function useThreads(list: Thread[]) {
    threads = list;
    mocked.getTree.mockImplementation(async (id) =>
      id === "c2"
        ? ({ conversation_id: "c2", goal: "Other chat", threads: [OTHER_CENTER] } as Tree)
        : ({ conversation_id: "c1", goal: "Trip", threads } as Tree),
    );
    mocked.getMessages.mockImplementation(async (id) => {
      if (id === "o-center") return serverView(OTHER_CENTER, longChat(OTHER_CENTER));
      const thread = threads.find((t) => t.id === id) ?? CENTER;
      return serverView(thread, longChat(thread, counts[id] ?? 10));
    });
  }

  const list = () => document.querySelector<HTMLElement>("[data-scroll-list]")!;
  const rows = (el: Element) => Array.from(el.querySelectorAll("[data-message-id]"));
  const maxTop = () => Math.max(0, rows(list()).length * ROW - VIEWPORT);

  /** jsdom has no layout: every message is ROW px tall inside a VIEWPORT px list. */
  function installLayout() {
    const scrollTops = new WeakMap<Element, number>();
    const isList = (el: Element) => el.hasAttribute("data-scroll-list");
    function define<K extends keyof HTMLElement>(name: K, descriptor: PropertyDescriptor) {
      const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...descriptor });
      restore.push(() => {
        if (previous) Object.defineProperty(HTMLElement.prototype, name, previous);
        else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
      });
    }
    define("scrollTop", {
      get(this: HTMLElement) {
        return scrollTops.get(this) ?? 0;
      },
      set(this: HTMLElement, value: number) {
        const max = isList(this) ? Math.max(0, rows(this).length * ROW - VIEWPORT) : 0;
        scrollTops.set(this, Math.min(max, Math.max(0, value)));
      },
    });
    define("clientHeight", {
      get(this: HTMLElement) {
        return isList(this) ? VIEWPORT : 0;
      },
    });
    define("scrollHeight", {
      get(this: HTMLElement) {
        return isList(this) ? Math.max(VIEWPORT, rows(this).length * ROW) : 0;
      },
    });
    const rect = (top: number, height: number) =>
      ({ top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    define("getBoundingClientRect", {
      value(this: HTMLElement) {
        if (isList(this)) return rect(0, VIEWPORT);
        const owner = this.closest("[data-scroll-list]") as HTMLElement | null;
        if (owner && this.hasAttribute("data-message-id")) {
          return rect(rows(owner).indexOf(this) * ROW - owner.scrollTop, ROW);
        }
        return rect(0, 0);
      },
    });
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolls += 1;
      const owner = this.closest("[data-scroll-list]") as HTMLElement | null;
      if (!owner) return;
      const id = this.getAttribute("data-message-id");
      if (id) {
        owner.scrollTop = rows(owner).indexOf(this) * ROW - ROW;
        intoView.push(id);
      } else {
        owner.scrollTop = rows(owner).length * ROW;
        intoView.push("bottom");
      }
    };
  }

  beforeEach(() => {
    localStorage.clear();
    counts = {};
    intoView = [];
    installLayout();
    useThreads([CENTER, SIDE]);
  });

  afterEach(() => {
    while (restore.length) restore.pop()!();
  });

  /** Renders the app and waits for the branch it opens (after a reload, the one left open). */
  async function start(first = "start of Trip") {
    const result = render(<App />);
    await screen.findByText(first);
    return result;
  }
  /** A user scrolling the message list (wheel first, like a real one). */
  function userScroll(top: number) {
    fireEvent.wheel(list());
    list().scrollTop = top;
    fireEvent.scroll(list());
  }
  /** Presses a branch in the tree and waits for its messages. */
  async function open(title: string, wait = true) {
    const item = within(document.querySelector("aside")!).getByText(title);
    fireEvent.pointerDown(item);
    fireEvent.click(item);
    if (wait) await screen.findByText(`start of ${title}`);
  }
  function pageHide() {
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
  }
  type Spot = { id: string; offset: number; top: number };
  function savedSpots(key = KEY): Record<string, Spot> {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { threads: Record<string, { scroll?: Spot }> };
    return Object.fromEntries(
      Object.entries(parsed.threads)
        .filter(([, value]) => value.scroll)
        .map(([id, value]) => [id, value.scroll!]),
    );
  }
  function seed(key: string, spots: Record<string, Spot>) {
    const threadsRecord = Object.fromEntries(Object.entries(spots).map(([id, scroll]) => [id, { scroll }]));
    localStorage.setItem(key, JSON.stringify({ v: 1, threads: threadsRecord }));
  }

  it("S-A1 an earlier place in a branch comes back after visiting another branch", async () => {
    await start();
    expect(list().scrollTop).toBe(maxTop());
    userScroll(250);
    await open("Side");
    expect(list().scrollTop).toBe(maxTop());
    intoView = [];
    await open("Trip");
    expect(list().scrollTop).toBe(250);
    // Restored straight to the place: the bottom was never scrolled into view on the way.
    expect(intoView).toEqual([]);
  });

  it("S-A2 main chat, side chat and nested side chat each reopen at their own place", async () => {
    useThreads([CENTER, L1, L2]);
    await start();
    userScroll(120);
    await open("Level one");
    userScroll(340);
    await open("Level two");
    userScroll(510);
    for (const [title, top] of [
      ["Trip", 120],
      ["Level two", 510],
      ["Level one", 340],
      ["Level two", 510],
      ["Trip", 120],
    ] as const) {
      await open(title);
      expect(list().scrollTop).toBe(top);
    }
  });

  it("S-A3 a scrolled place survives a reload and comes back when the branch is opened", async () => {
    useThreads([CENTER, L1, L2]);
    const first = await start();
    await open("Level two");
    userScroll(430);
    pageHide();
    first.unmount();
    cleanup();
    // The reload reopens the branch that was open, at its saved place.
    await start("start of Level two");
    expect(list().scrollTop).toBe(430);
    await open("Trip");
    expect(list().scrollTop).toBe(maxTop());
    await open("Level two");
    expect(list().scrollTop).toBe(430);
    expect(savedSpots().l2).toEqual({ id: "l2-m4", offset: 30, top: 430 });
  });

  it("S-A4 a never-scrolled branch and one left at the bottom open at the latest message", async () => {
    await start();
    await open("Side");
    expect(list().scrollTop).toBe(maxTop());
    expect(intoView.at(-1)).toBe("bottom");

    userScroll(200);
    pageHide();
    expect(savedSpots().side).toBeTruthy();
    userScroll(maxTop());
    await open("Trip");
    pageHide();
    expect(savedSpots().side).toBeUndefined();
    counts.side = 14; // new messages arrived while away
    await open("Side");
    expect(rows(list())).toHaveLength(14);
    expect(list().scrollTop).toBe(maxTop());
    expect(intoView.at(-1)).toBe("bottom");
  });

  it("S-A5 sending from a restored place follows the new message and the reply", async () => {
    let emit: (event: unknown) => void = () => undefined;
    let finish: () => void = () => undefined;
    mocked.streamMessage.mockImplementation(async (...args) => {
      emit = args[args.length - 1] as (event: unknown) => void;
      await new Promise<void>((resolve) => (finish = resolve));
    });
    await start();
    await open("Side");
    userScroll(100);
    await open("Trip");
    await open("Side");
    expect(list().scrollTop).toBe(100);

    const editor = (screen.getByRole("textbox", { name: "Message" }) as unknown as { editor: Editor }).editor;
    act(() => {
      editor.commands.insertContent("one more question");
    });
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(mocked.streamMessage).toHaveBeenCalled());
    intoView = [];
    act(() => emit({ event: "user_message", data: msg("sent", "side", "user", "one more question") }));
    expect(intoView.at(-1)).toBe("bottom");
    expect(list().scrollTop).toBe(maxTop());

    intoView = [];
    act(() => emit({ event: "delta", data: { text: "Here is the reply" } }));
    await screen.findByText(/Here is the reply/);
    expect(intoView.at(-1)).toBe("bottom");
    act(() => emit({ event: "delta", data: { text: " and more of it" } }));
    expect(intoView.filter((x) => x === "bottom").length).toBeGreaterThanOrEqual(2);
    await act(async () => finish());
    await waitFor(() => expect(screen.getByRole("button", { name: /Chats/ }).hasAttribute("disabled")).toBe(false));
  });

  it("S-A6 a search result and a bookmark land on their message despite a saved place", async () => {
    mocked.listConversations.mockResolvedValue([CHAT, OTHER]);
    seed(KEY, { center: { id: "center-m1", offset: 0, top: 100 }, side: { id: "side-m2", offset: 0, top: 200 } });
    mocked.searchMessages.mockResolvedValue({
      query: "needle",
      truncated: false,
      chats: [{ conversation_id: "c1", conversation_name: "Trip", total: 1, latest_at: CHAT.created_at }],
      results: [
        {
          conversation_id: "c1",
          conversation_name: "Trip",
          thread_id: "center",
          thread_title: "Trip",
          is_side_node: false,
          message_id: "center-m7",
          role: "assistant",
          created_at: CHAT.created_at,
          snippet: "a found line",
        },
      ],
    });
    mocked.listBookmarks.mockResolvedValue([
      {
        message_id: "side-m6",
        thread_id: "side",
        thread_title: "Side",
        is_side_node: true,
        role: "user",
        snippet: "bookmarked line",
        created_at: CHAT.created_at,
      },
    ]);
    await start();
    expect(list().scrollTop).toBe(100);

    // Search result from another chat back into this one.
    fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Other chat/ }));
    await screen.findByText("start of Other chat");
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const input = screen.getByRole("searchbox", { name: "Search all chats" });
    fireEvent.change(input, { target: { value: "needle" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(await screen.findByText("a found line"));
    await screen.findByText("start of Trip");
    const found = document.querySelector('[data-message-id="center-m7"]')!;
    await waitFor(() => expect(found.classList.contains("jump-highlight")).toBe(true));
    expect(intoView.at(-1)).toBe("center-m7");
    expect(list().scrollTop).toBe(600);

    // Bookmark in a side chat that has its own saved place.
    fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
    fireEvent.click(await screen.findByText("bookmarked line"));
    await screen.findByText("start of Side");
    const marked = document.querySelector('[data-message-id="side-m6"]')!;
    await waitFor(() => expect(marked.classList.contains("jump-highlight")).toBe(true));
    expect(intoView.at(-1)).toBe("side-m6");
    expect(list().scrollTop).toBe(500);
  });

  it("S-A7 quick clicks through three loading branches leave each saved place unchanged", async () => {
    useThreads([CENTER, L1, B, C]);
    const spots = {
      l1: { id: "l1-m2", offset: 40, top: 240 },
      b: { id: "b-m5", offset: 10, top: 510 },
      c: { id: "c-m1", offset: 70, top: 170 },
    };
    seed(KEY, spots);
    await start();
    userScroll(300);
    const pending = new Map<string, (view: ThreadView) => void>();
    const real = mocked.getMessages.getMockImplementation()!;
    mocked.getMessages.mockImplementation((id) => new Promise<ThreadView>((resolve) => pending.set(id, resolve)));
    await open("Level one", false);
    userScroll(310); // still the main chat's list on screen
    await open("Beta", false);
    await open("Gamma", false);
    for (const id of ["c", "l1", "b"]) {
      const view = await real(id);
      await act(async () => pending.get(id)!(view));
    }
    mocked.getMessages.mockImplementation(real);
    expect(screen.getByText("start of Gamma")).toBeTruthy();
    expect(screen.queryByText("start of Beta")).toBeNull();
    expect(list().scrollTop).toBe(170);
    pageHide();
    expect(savedSpots()).toEqual({ ...spots, center: { id: "center-m3", offset: 10, top: 310 } });
    for (const title of ["Level one", "Beta", "Trip"] as const) await open(title);
    expect(list().scrollTop).toBe(310);
    pageHide();
    expect(savedSpots()).toEqual({ ...spots, center: { id: "center-m3", offset: 10, top: 310 } });
  });

  it("S-A8 deleting a branch or a conversation leaves no saved place behind", async () => {
    useThreads([CENTER, L1, L2, L3]);
    mocked.listConversations.mockResolvedValue([CHAT, OTHER]);
    seed("tangents-branch-state:c2", { "o-center": { id: "o-center-m2", offset: 0, top: 200 } });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await start();
    userScroll(100);
    await open("Level one");
    userScroll(200);
    await open("Level two");
    userScroll(300);
    await open("Level three");
    userScroll(400);
    pageHide();
    expect(Object.keys(savedSpots()).sort()).toEqual(["center", "l1", "l2", "l3"]);

    mocked.deleteThread.mockResolvedValue(undefined as never);
    useThreads([CENTER, L1]);
    fireEvent.click(document.querySelector('button[aria-label="Delete Level two"]')!);
    await waitFor(() => expect(Object.keys(savedSpots()).sort()).toEqual(["center", "l1"]));
    await screen.findByText("start of Level one");
    pageHide();
    expect(Object.keys(savedSpots()).sort()).toEqual(["center", "l1"]);

    mocked.deleteConversation.mockResolvedValue(undefined as never);
    fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Other chat" }));
    await waitFor(() => expect(localStorage.getItem("tangents-branch-state:c2")).toBeNull());

    mocked.listConversations.mockResolvedValue([CHAT]);
    fireEvent.click(screen.getByRole("button", { name: "Delete Trip" }));
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
    pageHide();
    expect(localStorage.getItem(KEY)).toBeNull();
    confirm.mockRestore();
  });

  it("S-A9 refused storage or broken saved data opens branches at the latest message with no error", async () => {
    const working = globalThis.localStorage;
    const refuse = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
    // Storage refuses every write (reads find nothing saved).
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: refuse, removeItem: refuse, clear: refuse });
    try {
      const first = await start();
      expect(list().scrollTop).toBe(maxTop());
      await open("Side");
      expect(list().scrollTop).toBe(maxTop());
      userScroll(200);
      pageHide();
      first.unmount();
      cleanup();
      await start();
      await open("Side");
      expect(list().scrollTop).toBe(maxTop());
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      vi.stubGlobal("localStorage", working);
    }
    cleanup();

    localStorage.setItem(KEY, JSON.stringify({ v: 1, threads: { center: { scroll: { id: 5 } }, side: { scroll: "up" } } }));
    await start();
    expect(list().scrollTop).toBe(maxTop());
    await open("Side");
    expect(list().scrollTop).toBe(maxTop());
    cleanup();
    localStorage.setItem(KEY, "{not json");
    await start("start of Side");
    expect(list().scrollTop).toBe(maxTop());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("A9 at phone width an earlier place in a branch comes back after visiting another branch", async () => {
    restore.push(stubWidth(true));
    await start();
    expect(document.querySelector<HTMLElement>(".react-flow")!.dataset.stacked).toBe("true");
    expect(list().scrollTop).toBe(maxTop());
    userScroll(250);
    await open("Side");
    expect(list().scrollTop).toBe(maxTop());
    await open("Trip");
    expect(list().scrollTop).toBe(250);
  });
});

let speakNow = () => {};

/** A microphone that records one loud buffer, so dictation runs through the real mic button. */
function installFakeMic() {
  const processors: { onaudioprocess: ((event: unknown) => void) | null }[] = [];
  class FakeAudioContext {
    sampleRate = 16000;
    state = "running";
    destination = {};
    createMediaStreamSource() {
      return { connect: () => {}, disconnect: () => {} };
    }
    createScriptProcessor() {
      const processor = { onaudioprocess: null, connect: () => {}, disconnect: () => {} };
      processors.push(processor);
      return processor;
    }
    createGain() {
      return { gain: { value: 1 }, connect: () => {}, disconnect: () => {} };
    }
    close() {
      this.state = "closed";
      return Promise.resolve();
    }
  }
  (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop: () => {} }] }) },
  });
  speakNow = () => {
    const samples = new Float32Array(16000).fill(0.5);
    processors[processors.length - 1]?.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
  };
}

/** Presses Dictate, speaks, and presses Stop. */
async function dictate() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
  });
  await screen.findByRole("button", { name: "Stop dictating" });
  speakNow();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Stop dictating" }));
  });
}

describe("When the browser blocks saved data", () => {
  const DOC = { id: "d1", filename: "notes.pdf", title: "Notes", created_at: "2026-01-01T00:00:00Z", chunk_count: 1 };
  const switchNamed = (name: string) => screen.getByRole("switch", { name });
  const SWITCHES = ["Search the web", "Search this conversation's documents", "Let Claude draw charts"];
  const themeButton = () => screen.getByRole("button", { name: /^(Light|Dark)$/ });

  /** Runs `body` with a localStorage that throws on every read and write. */
  async function withBlockedStorage(body: () => Promise<void>) {
    const working = globalThis.localStorage;
    const refuse = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse, key: refuse });
    try {
      await body();
    } finally {
      vi.stubGlobal("localStorage", working);
    }
  }

  function expectNoError() {
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.body.textContent).not.toMatch(/insecure|SecurityError|something went wrong|couldn't save/i);
  }

  beforeEach(() => {
    mocked.listDocuments.mockResolvedValue([DOC]);
  });

  it("A1 the app opens to the chat when every read of saved data throws, with no error shown", async () => {
    await withBlockedStorage(async () => {
      render(<App />);
      expect(await screen.findByText("answer one")).toBeTruthy();
      expectNoError();
      cleanup();

      mocked.listConversations.mockResolvedValue([]);
      render(<App />);
      expect(await screen.findByText("A center node, and side nodes for the tangents.")).toBeTruthy();
      expectNoError();
    });
  });

  it("A2 with saved data unreadable the theme is dark and Web, Docs and Charts are off", async () => {
    await withBlockedStorage(async () => {
      render(<App />);
      await screen.findByText("answer one");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(themeButton().textContent).toContain("Light");
      for (const name of SWITCHES) expect(switchNamed(name).getAttribute("aria-checked")).toBe("false");
    });
  });

  it("A3 the theme toggle and the Web, Docs and Charts switches still work when saving throws", async () => {
    await withBlockedStorage(async () => {
      render(<App />);
      await screen.findByText("answer one");
      await waitFor(() => expect((switchNamed(SWITCHES[1]!) as HTMLButtonElement).disabled).toBe(false));

      fireEvent.click(themeButton());
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      expect(themeButton().textContent).toContain("Dark");
      fireEvent.click(themeButton());
      expect(document.documentElement.classList.contains("dark")).toBe(true);

      for (const name of SWITCHES) {
        fireEvent.click(switchNamed(name));
        expect(switchNamed(name).getAttribute("aria-checked")).toBe("true");
      }
      expectNoError();
    });
  });

  it("A4 choosing a model still shows it as chosen when saved data is blocked", async () => {
    await withBlockedStorage(async () => {
      render(<App />);
      await screen.findByText("answer one");
      const menuButton = () => screen.getByRole("button", { name: /^Model and effort, / });
      expect(menuButton().textContent).toContain("Sonnet 5.5");

      fireEvent.click(menuButton());
      fireEvent.click(screen.getByRole("menuitemradio", { name: /Opus 5\.5/ }));
      expect(menuButton().textContent).toContain("Opus 5.5");

      // Picking a model leaves the menu open, showing which one is chosen.
      const menu = screen.getByRole("menu", { name: "Model and effort" });
      expect(within(menu).getByRole("menuitemradio", { name: /Opus 5\.5/ }).getAttribute("aria-checked")).toBe("true");
      expect(within(menu).getByRole("menuitemradio", { name: /Sonnet 5\.5/ }).getAttribute("aria-checked")).toBe("false");
      expectNoError();
    });
  });

  it("A5 with saving working a chosen theme and a turned-on switch are still set after a reload", async () => {
    localStorage.clear();
    const first = render(<App />);
    await screen.findByText("answer one");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    fireEvent.click(themeButton());
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    await waitFor(() => expect((switchNamed(SWITCHES[1]!) as HTMLButtonElement).disabled).toBe(false));
    for (const name of SWITCHES) fireEvent.click(switchNamed(name));

    first.unmount();
    document.documentElement.classList.add("dark");
    render(<App />);
    await screen.findByText("answer one");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(themeButton().textContent).toContain("Dark");
    await waitFor(() => expect((switchNamed(SWITCHES[1]!) as HTMLButtonElement).disabled).toBe(false));
    for (const name of SWITCHES) expect(switchNamed(name).getAttribute("aria-checked")).toBe("true");
    localStorage.clear();
  });
});

describe("Ghost cards for suggested side chats", () => {
  // Like the long sample chat: the main chat and side chat A have suggestions,
  // side chat B (nested in A) has none.
  const A: Thread = { ...CENTER, id: "ta", parent_thread_id: "center", fork_message_id: "a1", title: "Side chat A" };
  const B: Thread = { ...CENTER, id: "tb", parent_thread_id: "ta", fork_message_id: "aa", title: "Side chat B" };
  const Q = (id: string, text: string): Suggestion => ({ id, text });
  const MAIN_QS = [Q("s1", "What about trains?"), Q("s2", "Cheapest week to fly?"), Q("s3", "Where to stay?")];
  const A_QS = [Q("x1", "Night trains in Italy?"), Q("x2", "Rail passes worth it?"), Q("x3", "Seat reservations?")];

  // A small in-memory server: side chats made, suggestions used, replies added.
  let server: {
    threads: Thread[];
    messages: Record<string, Message[]>;
    suggestions: Record<string, Suggestion[]>;
    created: number;
  };
  // Calls to these wait for their gate to open, when one is set.
  let gates: { messages: Record<string, Promise<void>>; create: Promise<void> | null };

  function useServer(mainQs: Suggestion[] = MAIN_QS) {
    server = {
      threads: [CENTER, A, B],
      messages: {
        center: [msg("u1", "center", "user", "question one"), msg("a1", "center", "assistant", "answer one")],
        ta: [msg("ua", "ta", "user", "a question"), msg("aa", "ta", "assistant", "inside Side chat A")],
        tb: [msg("ub", "tb", "user", "b question"), msg("ab", "tb", "assistant", "inside Side chat B")],
      },
      suggestions: { a1: [...mainQs], aa: [...A_QS] },
      created: 0,
    };
    gates = { messages: {}, create: null };
    mocked.listConversations.mockImplementation(async () => [
      { ...CHAT, side_chat_count: server.threads.length - 1 },
    ]);
    mocked.getTree.mockImplementation(async () => ({ conversation_id: "c1", goal: "Trip", threads: [...server.threads] }) as Tree);
    mocked.getMessages.mockImplementation(async (id) => {
      const gate = gates.messages[id];
      if (gate) await gate;
      const thread = server.threads.find((t) => t.id === id) ?? CENTER;
      const messages = (server.messages[id] ?? []).map((m) => ({ ...m, suggestions: [] as Suggestion[] }));
      const latest = [...messages].reverse().find((m) => m.role === "assistant");
      if (latest) latest.suggestions = [...(server.suggestions[latest.id] ?? [])];
      return serverView(thread, messages);
    });
    mocked.createThread.mockImplementation(async (forkMessageId) => {
      if (gates.create) await gates.create;
      server.created += 1;
      const parent = Object.entries(server.messages).find(([, list]) => list.some((m) => m.id === forkMessageId))![0];
      const thread: Thread = {
        ...CENTER,
        id: `new${server.created}`,
        parent_thread_id: parent,
        fork_message_id: forkMessageId,
        title: `New side chat ${server.created}`,
        created_at: `2026-01-02T00:0${server.created}:00Z`,
      };
      server.threads.push(thread);
      server.messages[thread.id] = [];
      return thread;
    });
    mocked.markSuggestionUsed.mockImplementation(async (id) => {
      for (const key of Object.keys(server.suggestions)) {
        server.suggestions[key] = server.suggestions[key]!.filter((s) => s.id !== id);
      }
    });
  }

  function gate() {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { promise, open };
  }

  beforeEach(() => {
    localStorage.clear();
    useServer();
  });

  const ghostCards = () => Array.from(document.querySelectorAll<HTMLButtonElement>("aside button.ghost-card"));
  const ghostQuestions = () => ghostCards().map((card) => card.getAttribute("aria-label")!.replace("Suggested side chat: ", ""));
  const ghostCard = (text: string) => ghostCards().find((card) => card.title === text)!;
  const box = () => screen.getByRole("textbox", { name: "Message" });
  const editor = () => (box() as unknown as { editor: Editor }).editor;
  const realBoxes = () =>
    Array.from(document.querySelectorAll<HTMLElement>("aside .react-flow__node"))
      .map((node) => node.dataset.id!)
      .filter((id) => !id.startsWith("ghost:"))
      .sort();
  const chatsIdle = () => expect(screen.getByRole("button", { name: /Chats/ }).hasAttribute("disabled")).toBe(false);

  async function start() {
    const result = render(<App />);
    await screen.findByText("answer one");
    await waitFor(() => expect(ghostCards().length).toBeGreaterThan(0));
    return result;
  }
  async function open(title: string, landmark: string) {
    fireEvent.click(within(document.querySelector("aside")!).getByText(title));
    await screen.findByText(landmark);
  }
  function type(text: string) {
    act(() => {
      editor().commands.insertContent(text);
    });
  }

  it("A2 each branch shows only its own latest reply's ghost cards, never more than three", async () => {
    useServer([...MAIN_QS, Q("s4", "A fourth question?")]);
    await start();
    expect(ghostQuestions()).toEqual(MAIN_QS.map((q) => q.text));

    await open("Side chat A", "inside Side chat A");
    await waitFor(() => expect(ghostQuestions()).toEqual(A_QS.map((q) => q.text)));
    await open("Side chat B", "inside Side chat B");
    await waitFor(() => expect(ghostCards()).toHaveLength(0));

    // Rapid switching: A's messages load slowly, B is opened before they arrive.
    await open("Trip", "answer one");
    const slow = gate();
    gates.messages.ta = slow.promise;
    fireEvent.click(within(document.querySelector("aside")!).getByText("Side chat A"));
    // While A loads, the main chat's ghosts are not shown under A.
    expect(ghostCards()).toHaveLength(0);
    delete gates.messages.ta;
    await open("Side chat B", "inside Side chat B");
    await act(async () => {
      slow.open();
      await slow.promise;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("inside Side chat B")).toBeTruthy();
    expect(ghostCards()).toHaveLength(0);
    await open("Side chat A", "inside Side chat A");
    await waitFor(() => expect(ghostQuestions()).toEqual(A_QS.map((q) => q.text)));
    expect(ghostCards().length).toBeLessThanOrEqual(3);
  });

  it("A3 clicking a ghost card opens a new empty side chat with the question in the box, nothing sent", async () => {
    await start();
    fireEvent.click(ghostCard("Cheapest week to fly?"));

    await waitFor(() => expect(box().textContent).toBe("Cheapest week to fly?"));
    expect(mocked.createThread).toHaveBeenCalledWith("a1");
    // A real box in the tree, and the one that is open.
    const aside = within(document.querySelector("aside")!);
    expect(aside.getByText("New side chat 1")).toBeTruthy();
    expect(realBoxes()).toContain("new1");
    expect(document.querySelectorAll("article[data-message-id]")).toHaveLength(0);
    expect(screen.queryByText("answer one")).toBeNull();
    await waitFor(chatsIdle);
    expect(mocked.streamMessage).not.toHaveBeenCalled();
    // The new side chat has no reply, so no ghosts.
    expect(ghostCards()).toHaveLength(0);
  });

  it("A4 going back after clicking a ghost card shows only the other two", async () => {
    await start();
    fireEvent.click(ghostCard("What about trains?"));
    await waitFor(() => expect(box().textContent).toBe("What about trains?"));
    await waitFor(() => expect(mocked.markSuggestionUsed).toHaveBeenCalledWith("s1"));

    await open("Trip", "answer one");
    await waitFor(() => expect(ghostQuestions()).toEqual(["Cheapest week to fly?", "Where to stay?"]));
    // The new side chat is a normal box, with Delete like any other.
    expect(document.querySelector('aside button[aria-label="Delete New side chat 1"]')).not.toBeNull();
    expect(realBoxes()).toEqual(["center", "new1", "ta", "tb"]);
  });

  it("A5 ghost cards hide while a reply streams, new ones appear on done, old ones return on failure", async () => {
    const midway = gate();
    const reply = msg("a-new", "center", "assistant", "a fresh answer");
    const NEW_QS = [Q("n1", "Pack light?"), Q("n2", "Travel insurance?")];
    mocked.streamMessage.mockImplementationOnce(async (threadId, content, ...rest) => {
      const onEvent = rest[rest.length - 1] as (event: unknown) => void;
      const user = msg("u-new", threadId, "user", content);
      onEvent({ event: "user_message", data: user });
      onEvent({ event: "delta", data: { text: "a fresh" } });
      await midway.promise;
      server.messages.center!.push(user, reply);
      server.suggestions["a-new"] = [...NEW_QS];
      onEvent({ event: "done", data: { ...reply, suggestions: NEW_QS } });
    });
    await start();
    type("Any tips?");
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(mocked.streamMessage).toHaveBeenCalledTimes(1));
    // While the reply is coming, the previous reply's ghosts are hidden.
    await waitFor(() => expect(ghostCards()).toHaveLength(0));

    // The re-fetch after the reply hangs: the new ghosts come from the done event.
    const refetch = gate();
    gates.messages.center = refetch.promise;
    await act(async () => {
      midway.open();
      await midway.promise;
    });
    await waitFor(() => expect(ghostQuestions()).toEqual(NEW_QS.map((q) => q.text)));
    delete gates.messages.center;
    await act(async () => {
      refetch.open();
      await refetch.promise;
    });
    await waitFor(chatsIdle);
    expect(ghostQuestions()).toEqual(NEW_QS.map((q) => q.text));

    // A failed send hides them while it runs, then brings them back.
    const failing = gate();
    mocked.streamMessage.mockImplementationOnce(async (...args) => {
      const onEvent = args[args.length - 1] as (event: unknown) => void;
      await failing.promise;
      onEvent({ event: "error", data: { error: "Claude is overloaded" } });
    });
    type("Another?");
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(mocked.streamMessage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(ghostCards()).toHaveLength(0));
    await act(async () => {
      failing.open();
      await failing.promise;
    });
    await screen.findByText(/Claude is overloaded/);
    await waitFor(() => expect(ghostQuestions()).toEqual(NEW_QS.map((q) => q.text)));
  });

  it("A6 a reload without clicking a ghost keeps the same boxes and side chat count", async () => {
    const first = await start();
    expect(ghostCards()).toHaveLength(3);
    const before = realBoxes();
    expect(before).toEqual(["center", "ta", "tb"]);
    fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
    expect(await screen.findByText(/\b2 side chats\b/)).toBeTruthy();

    first.unmount();
    cleanup();
    await start();
    expect(realBoxes()).toEqual(before);
    fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
    expect(await screen.findByText(/\b2 side chats\b/)).toBeTruthy();
    expect(mocked.createThread).not.toHaveBeenCalled();
    // Ghost cards are not in the path bar either.
    expect(screen.queryByRole("navigation")?.textContent ?? "").not.toContain("What about trains?");
  });

  it("A7 a failed side chat creation shows an error, stays in the branch and keeps the ghost", async () => {
    mocked.createThread.mockRejectedValueOnce(new Error("Could not create the side chat"));
    await start();
    fireEvent.click(ghostCard("Where to stay?"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not create the side chat");
    await waitFor(chatsIdle);
    expect(screen.getByText("answer one")).toBeTruthy();
    expect(box().textContent).toBe("");
    expect(ghostQuestions()).toEqual(MAIN_QS.map((q) => q.text));
    expect(realBoxes()).toEqual(["center", "ta", "tb"]);
    expect(mocked.markSuggestionUsed).not.toHaveBeenCalled();
  });

  it("A10 showing ghosts and switching branches creates no side chat; a double click creates one", async () => {
    await start();
    await open("Side chat A", "inside Side chat A");
    await open("Side chat B", "inside Side chat B");
    await open("Trip", "answer one");
    await waitFor(() => expect(ghostCards()).toHaveLength(3));
    expect(mocked.createThread).not.toHaveBeenCalled();
    expect((await api.getTree("c1")).threads.map((t) => t.id)).toEqual(["center", "ta", "tb"]);

    // Two quick clicks while the first is still creating the side chat.
    const slow = gate();
    gates.create = slow.promise;
    const card = ghostCard("What about trains?");
    fireEvent.click(card);
    fireEvent.click(card);
    await act(async () => {
      slow.open();
      await slow.promise;
    });
    await waitFor(() => expect(box().textContent).toBe("What about trains?"));
    await waitFor(chatsIdle);
    expect(mocked.createThread).toHaveBeenCalledTimes(1);
    expect((await api.getTree("c1")).threads.map((t) => t.id)).toEqual(["center", "ta", "tb", "new1"]);
  });

  describe("Suggestions switch", () => {
    const suggestionsSwitch = () => screen.getByRole("switch", { name: "Show suggested side chats" });
    const isOn = () => suggestionsSwitch().getAttribute("aria-checked") === "true";
    const sentSuggestions = (call: number) => {
      const args = mocked.streamMessage.mock.calls[call]!;
      return args[args.length - 2];
    };

    function expectNoError() {
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.body.textContent).not.toMatch(/insecure|SecurityError|something went wrong|couldn't save/i);
    }

    it("A1 with nothing saved the Suggestions switch is on and the main chat shows its ghost cards", async () => {
      localStorage.clear();
      await start();
      expect(suggestionsSwitch().textContent).toContain("Suggestions");
      expect(isOn()).toBe(true);
      expect(document.querySelector("header")!.contains(suggestionsSwitch())).toBe(true);
      expect(ghostQuestions()).toEqual(MAIN_QS.map((q) => q.text));
    });

    it("A2 turning Suggestions off hides every ghost card, keeps real side chats, and other branches and chats show none", async () => {
      // A second chat whose main chat also has suggestions.
      const OTHER: Conversation = { ...CHAT, id: "c2", goal: "Other chat", goal_snippet: "Other chat", side_chat_count: 0 };
      const O_CENTER: Thread = { ...CENTER, id: "o-center", conversation_id: "c2", title: "Other chat" };
      const trip = mocked.getTree.getMockImplementation()!;
      const messages = mocked.getMessages.getMockImplementation()!;
      mocked.listConversations.mockImplementation(async () => [{ ...CHAT, side_chat_count: 2 }, OTHER]);
      mocked.getTree.mockImplementation(async (id) =>
        id === "c2" ? ({ conversation_id: "c2", goal: "Other chat", threads: [O_CENTER] } as Tree) : trip(id),
      );
      mocked.getMessages.mockImplementation(async (id) =>
        id === "o-center"
          ? serverView(O_CENTER, [
              msg("ou", "o-center", "user", "hello other"),
              { ...msg("oa", "o-center", "assistant", "other answer"), suggestions: [Q("o1", "Other question?")] },
            ])
          : messages(id),
      );

      await start();
      expect(ghostCards()).toHaveLength(3);
      fireEvent.click(suggestionsSwitch());
      expect(isOn()).toBe(false);
      expect(ghostCards()).toHaveLength(0);
      expect(realBoxes()).toEqual(["center", "ta", "tb"]);
      expect(within(document.querySelector("aside")!).getByText("Side chat A")).toBeTruthy();

      await open("Side chat A", "inside Side chat A");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ghostCards()).toHaveLength(0);
      await open("Side chat B", "inside Side chat B");
      expect(ghostCards()).toHaveLength(0);

      fireEvent.click(screen.getByRole("button", { name: /Chats/ }));
      fireEvent.click(await screen.findByRole("option", { name: /Other chat/ }));
      await screen.findByText("other answer");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ghostCards()).toHaveLength(0);
      expect(isOn()).toBe(false);
    });

    it("A3 Suggestions off is remembered after a reload and turning it on brings the open branch's ghosts back", async () => {
      const first = await start();
      fireEvent.click(suggestionsSwitch());
      expect(ghostCards()).toHaveLength(0);

      first.unmount();
      cleanup();
      render(<App />);
      await screen.findByText("answer one");
      await waitFor(chatsIdle);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(isOn()).toBe(false);
      expect(ghostCards()).toHaveLength(0);

      fireEvent.click(suggestionsSwitch());
      expect(isOn()).toBe(true);
      expect(ghostQuestions()).toEqual(MAIN_QS.map((q) => q.text));
    });

    it("A4 a message sent with Suggestions off asks for no suggestions, and with it on asks for them", async () => {
      mocked.streamMessage.mockImplementation(async (threadId, content, ...rest) => {
        const onEvent = rest[rest.length - 1] as (event: unknown) => void;
        onEvent({ event: "user_message", data: msg(`u-${content}`, threadId, "user", content) });
        onEvent({ event: "done", data: { ...msg(`a-${content}`, threadId, "assistant", "ok"), suggestions: [] } });
      });
      await start();

      type("With suggestions");
      fireEvent.click(screen.getByRole("button", { name: /Send/ }));
      await waitFor(() => expect(mocked.streamMessage).toHaveBeenCalledTimes(1));
      expect(sentSuggestions(0)).toBe(true);
      await waitFor(chatsIdle);

      fireEvent.click(suggestionsSwitch());
      type("Without suggestions");
      fireEvent.click(screen.getByRole("button", { name: /Send/ }));
      await waitFor(() => expect(mocked.streamMessage).toHaveBeenCalledTimes(2));
      expect(sentSuggestions(1)).toBe(false);
    });

    it("A5 with saved data blocked Suggestions starts on and turning it off still hides ghost cards with no error", async () => {
      const working = globalThis.localStorage;
      const refuse = () => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      };
      vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse, key: refuse });
      try {
        await start();
        expect(isOn()).toBe(true);
        expect(ghostCards()).toHaveLength(3);
        fireEvent.click(suggestionsSwitch());
        expect(isOn()).toBe(false);
        expect(ghostCards()).toHaveLength(0);
        await open("Side chat A", "inside Side chat A");
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(ghostCards()).toHaveLength(0);
        expectNoError();
      } finally {
        vi.stubGlobal("localStorage", working);
      }
    });

    it("A6 at phone width the Suggestions switch is in the header and turning it off hides the ghost cards", async () => {
      const originalMatch = window.matchMedia;
      const originalWidth = window.innerWidth;
      window.matchMedia = ((query: string) => ({
        matches: query === "(max-width: 767px)",
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent: () => false,
        onchange: null,
      })) as unknown as typeof window.matchMedia;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 400 });
      try {
        await start();
        const header = document.querySelector("header")!;
        expect(within(header).getByRole("switch", { name: "Show suggested side chats" })).toBeTruthy();
        expect(ghostCards()).toHaveLength(3);
        fireEvent.click(suggestionsSwitch());
        expect(ghostCards()).toHaveLength(0);
        expect(realBoxes()).toEqual(["center", "ta", "tb"]);
      } finally {
        window.matchMedia = originalMatch;
        Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
      }
    });

    it("A6 at phone width the tree with its ghost cards sits in the page's own scroll under the chat", async () => {
      const undo = stubWidth(true);
      try {
        await start();
        const layout = screen.getByTestId("layout");
        // Below md no inner box scrolls: the page grows and the window scrolls down to the tree.
        expect(hasClass(layout, "overflow-y-auto")).toBe(false);
        expect(hasClass(layout.parentElement!, "min-h-full")).toBe(true);
        expect(hasClass(layout.parentElement!, "h-full")).toBe(false);
        const chat = layout.querySelector(":scope > section")!;
        const aside = layout.querySelector(":scope > aside")!;
        expect(chat.nextElementSibling).toBe(aside);
        expect(ghostCards()).toHaveLength(3);
        expect(ghostCards().every((card) => aside.contains(card))).toBe(true);
        fireEvent.click(suggestionsSwitch());
        expect(ghostCards()).toHaveLength(0);
      } finally {
        undo();
      }
    });

    it("A7 at phone width the wheel over a long chat carries on to the page and reaches the tree", async () => {
      const undo = stubWidth(true);
      try {
        await start();
        const layout = screen.getByTestId("layout");
        const chat = layout.querySelector(":scope > section")!;
        // The chat takes part of the screen; the tree follows it in the page.
        expect(hasClass(chat, "h-[70dvh]")).toBe(true);
        expect(hasClass(chat, "h-full")).toBe(false);
        const messageList = document.querySelector("[data-scroll-list]")!;
        // No scrolling box around the messages: past their end the wheel scrolls the page itself.
        const scrollers = Array.from(document.querySelectorAll("[class]")).filter(
          (el) => hasClass(el, "overflow-y-auto") || hasClass(el, "overflow-auto"),
        );
        expect(scrollers.filter((el) => el !== messageList && el.contains(messageList))).toEqual([]);
        expect(wheelPrevented(messageList)).toBe(false);
        expect(hasClass(messageList, "overscroll-contain")).toBe(false);
        const aside = layout.querySelector(":scope > aside")!;
        expect(chat.compareDocumentPosition(aside) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(aside.querySelector('.react-flow__node[data-id="center"]')).not.toBeNull();
      } finally {
        undo();
      }
    });

    it("A8 at phone width the wheel over the tree scrolls the page back up to the chat", async () => {
      const undo = stubWidth(true);
      try {
        await start();
        const flow = document.querySelector<HTMLElement>("aside .react-flow")!;
        expect(flow.dataset.stacked).toBe("true");
        const pane = flow.querySelector(".react-flow__pane") ?? flow.querySelector(".react-flow__renderer")!;
        expect(wheelPrevented(pane)).toBe(false);
        // Above the tree in the same page: the messages and the message box.
        const chat = screen.getByTestId("layout").querySelector(":scope > section")!;
        expect(chat.contains(document.querySelector("[data-scroll-list]"))).toBe(true);
        expect(chat.contains(box())).toBe(true);
      } finally {
        undo();
      }
    });

    it("A10 at desktop width chat and tree sit side by side and the tree is outside the message scroller", async () => {
      const undo = stubWidth(false);
      try {
        await start();
        const layout = screen.getByTestId("layout");
        expect(hasClass(layout, "md:flex-row")).toBe(true);
        expect(hasClass(layout, "md:min-h-0")).toBe(true);
        expect(hasClass(layout.parentElement!, "md:h-full")).toBe(true);
        const chat = layout.querySelector(":scope > section")!;
        const aside = layout.querySelector(":scope > aside")!;
        expect(hasClass(chat, "md:flex-1")).toBe(true);
        expect(hasClass(chat, "md:h-auto")).toBe(true);
        expect(hasClass(aside, "md:w-[var(--sidebar-w)]")).toBe(true);
        expect(aside.closest("[data-scroll-list]")).toBeNull();
        // Side by side the wheel over the tree still pans it, as before.
        const flow = aside.querySelector<HTMLElement>(".react-flow")!;
        expect(flow.dataset.stacked).toBeUndefined();
        const pane = flow.querySelector(".react-flow__pane") ?? flow.querySelector(".react-flow__renderer")!;
        expect(wheelPrevented(pane)).toBe(true);
      } finally {
        undo();
      }
    });
  });
});
