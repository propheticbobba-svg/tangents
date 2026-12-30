import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { READABLE_ZOOM, TreeView } from "./TreeView";
import type { Thread } from "./types";

// jsdom has no layout, so React Flow sees a 0×0 pane. Tests that set `flow.pane`
// get that pane size and spies for the view calls; the rest use React Flow as is.
const flow = vi.hoisted(() => {
  const state = {
    pane: null as { width: number; height: number } | null,
    viewport: { x: 0, y: 0, zoom: 1 },
    fitView: vi.fn(async (_options?: unknown) => true),
    setCenter: vi.fn(async (_x: number, _y: number, _options?: unknown) => true),
    getViewport: () => state.viewport,
    store: null as null | { getState: () => { fitViewQueued: boolean; minZoom: number } },
  };
  return state;
});

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    useStore: ((selector: (state: unknown) => unknown, equality?: unknown) =>
      actual.useStore(
        (state) => selector(flow.pane ? { ...state, width: flow.pane.width, height: flow.pane.height } : state),
        equality as never,
      )) as typeof actual.useStore,
    useStoreApi: (() => {
      const store = actual.useStoreApi();
      flow.store = store as never;
      return store;
    }) as typeof actual.useStoreApi,
    useReactFlow: (() => {
      const real = actual.useReactFlow();
      if (!flow.pane) return real;
      return { ...real, fitView: flow.fitView, setCenter: flow.setCenter, getViewport: flow.getViewport };
    }) as typeof actual.useReactFlow,
  };
});

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  // React Flow reads the pane's zoom from the CSS transform when it measures cards.
  class DOMMatrixReadOnlyStub {
    m22 = 1;
  }
  vi.stubGlobal("DOMMatrixReadOnly", DOMMatrixReadOnlyStub);
  HTMLCanvasElement.prototype.getContext = (() => ({
    font: "",
    measureText: (text: string) => ({ width: text.length * 8 }),
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
});

function thread(overrides: Partial<Thread> & Pick<Thread, "id">): Thread {
  return {
    conversation_id: "conv-1",
    parent_thread_id: null,
    fork_message_id: null,
    title: overrides.id,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const threads = [
  thread({ id: "center", title: "Center" }),
  thread({
    id: "side",
    parent_thread_id: "center",
    fork_message_id: "msg-1",
    title: "Rust lifetimes",
    created_at: "2026-01-01T00:01:00Z",
  }),
];

function deleteButton(title: string): HTMLButtonElement | null {
  return document.querySelector(`button[aria-label="Delete ${title}"]`);
}

function renderTree(props: Partial<ComponentProps<typeof TreeView>> = {}) {
  return render(
    <div style={{ width: 800, height: 600 }}>
      <TreeView
        threads={threads}
        activeThreadId="center"
        onSelect={vi.fn()}
        onDelete={vi.fn()}
        disabled={false}
        colorMode="light"
        {...props}
      />
    </div>,
  );
}

afterEach(() => {
  cleanup();
});

describe("TreeView delete", () => {
  it("offers Delete on a side node and not on the center", () => {
    renderTree();

    const button = deleteButton("Rust lifetimes");
    expect(button).not.toBeNull();
    expect(button?.className).toContain("hidden");
    expect(button?.className).toContain("group-hover:block");
    expect(button?.className).toContain("nodrag");
    expect(button?.className).toContain("nopan");
    expect(deleteButton("Center")).toBeNull();
  });

  it("deletes without switching to that node", () => {
    const onSelect = vi.fn();
    const onDelete = vi.fn();
    renderTree({ onSelect, onDelete });

    const button = deleteButton("Rust lifetimes");
    expect(button).not.toBeNull();
    fireEvent.click(button!);
    expect(onDelete).toHaveBeenCalledWith("side");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("blocks pointer events while a reply is streaming", () => {
    const { container } = renderTree({ disabled: true, activeThreadId: "side" });

    expect(container.querySelector(".pointer-events-none")).toBeTruthy();
  });

  it("puts the sketch on the card hover after the fork snippet", () => {
    renderTree({
      threads: [
        thread({ id: "center", title: "Center" }),
        thread({
          id: "side",
          parent_thread_id: "center",
          fork_message_id: "msg-1",
          title: "Rust lifetimes",
          fork_snippet: "forked here",
          sketch: "Looking at proofs.",
          created_at: "2026-01-01T00:01:00Z",
        }),
      ],
    });

    const card = document.querySelector('[title]');
    expect(card?.getAttribute("title")).toContain("forked here");
    expect(card?.getAttribute("title")).toContain("Looking at proofs.");
  });
});

describe("TreeView unsent-draft dot", () => {
  const nested = [
    thread({ id: "center", title: "Center" }),
    thread({ id: "side", parent_thread_id: "center", title: "Rust lifetimes", created_at: "2026-01-01T00:01:00Z" }),
    thread({ id: "deep", parent_thread_id: "side", title: "Borrowing", created_at: "2026-01-01T00:02:00Z" }),
  ];
  const nodeOf = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  // jsdom has no layout, so React Flow keeps unmeasured cards visibility:hidden,
  // and hidden elements get no computed name: find img roles, then check the label.
  const dotsIn = (root: HTMLElement) =>
    within(root)
      .queryAllByRole("img", { hidden: true })
      .filter((el) => el.getAttribute("aria-label") === "Unsent draft");
  const dotIn = (id: string) => dotsIn(nodeOf(id))[0] ?? null;

  function view(props: Partial<ComponentProps<typeof TreeView>>) {
    return (
      <div style={{ width: 800, height: 600 }}>
        <TreeView
          threads={nested}
          activeThreadId="center"
          onSelect={vi.fn()}
          onDelete={vi.fn()}
          disabled={false}
          colorMode="light"
          {...props}
        />
      </div>
    );
  }

  it("A1 shows an 'Unsent draft' dot only on branches with a draft", () => {
    render(view({ draftThreadIds: new Set(["center", "deep"]) }));

    expect(dotsIn(document.body)).toHaveLength(2);
    expect(dotIn("center")).not.toBeNull();
    expect(dotIn("deep")).not.toBeNull();
    expect(dotIn("side")).toBeNull();
    expect(nodeOf("deep").querySelector("[title]")?.getAttribute("title")).toContain("Unsent draft");
    expect(nodeOf("side").querySelector("[title]")).toBeNull();
  });

  it("A1 shows no dot when no branch has a draft", () => {
    render(view({}));
    expect(dotsIn(document.body)).toHaveLength(0);
  });

  it("A5 the dot leaves each card's width and position unchanged and Delete still clickable", () => {
    const onDelete = vi.fn();
    const onSelect = vi.fn();
    const { rerender } = render(view({ onDelete, onSelect, draftThreadIds: new Set() }));
    const snapshot = () =>
      ["center", "side", "deep"].map((id) => {
        const node = nodeOf(id);
        return { node, width: node.style.width, transform: node.style.transform };
      });
    const before = snapshot();

    rerender(view({ onDelete, onSelect, draftThreadIds: new Set(["side", "deep"]) }));
    const after = snapshot();

    expect(dotIn("side")).not.toBeNull();
    for (const [index, entry] of after.entries()) {
      expect(entry.node).toBe(before[index]!.node);
      expect(entry.width).toBe(before[index]!.width);
      expect(entry.transform).toBe(before[index]!.transform);
    }
    const dot = dotIn("side")!;
    expect(dot.className).toContain("absolute");
    expect(dot.className).toContain("pointer-events-none");
    expect(dot.className).toContain("-left-1");

    fireEvent.click(deleteButton("Rust lifetimes")!);
    expect(onDelete).toHaveBeenCalledWith("side");
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("TreeView view placement", () => {
  // A wide tree like the user's: 18 side chats, several forked from the same
  // message, some nested three deep (mirrors the --wide sample chat).
  const WIDE: [string, string | null, string][] = [
    ["s01", null, "Guessing a number with feedback loops"],
    ["s02", null, "Batch Size and Epochs Vocabulary"],
    ["s03", null, "Why learning rates need warm-up"],
    ["s04", null, "Overfitting versus underfitting in plain words"],
    ["s05", null, "Gradient descent on a hilly landscape"],
    ["s06", null, "Activation functions compared side by side"],
    ["s07", null, "Dropout as a team of tired experts"],
    ["s08", "s01", "Binary search as a guessing game"],
    ["s09", "s01", "Hot and cold hints for children"],
    ["s10", "s02", "Mini-batches and memory limits"],
    ["s11", "s04", "Validation curves that cross over"],
    ["s12", "s05", "Momentum like a ball rolling downhill"],
    ["s13", "s05", "Saddle points and flat plateaus"],
    ["s14", "s06", "ReLU and the dying neuron problem"],
    ["s15", "s08", "Counting the steps of a binary search"],
    ["s16", "s12", "Adam optimiser in one paragraph"],
    ["s17", "s12", "Nesterov momentum looks ahead"],
    ["s18", "s14", "Leaky ReLU and its small slope"],
  ];
  const wide: Thread[] = [
    thread({ id: "center", title: "Center" }),
    ...WIDE.map(([id, parent, title], index) =>
      thread({
        id,
        title,
        parent_thread_id: parent ?? "center",
        fork_message_id: `msg-${parent ?? "center"}`,
        created_at: `2026-01-01T00:${String(index + 1).padStart(2, "0")}:00Z`,
      }),
    ),
  ];
  // The sample chat with 3 side chats: a chain three deep.
  const small: Thread[] = [
    thread({ id: "center", title: "Center" }),
    thread({ id: "a", parent_thread_id: "center", title: "Sample side chat A", created_at: "2026-01-01T00:01:00Z" }),
    thread({ id: "b", parent_thread_id: "a", title: "Sample side chat B", created_at: "2026-01-01T00:02:00Z" }),
    thread({ id: "c", parent_thread_id: "b", title: "Sample side chat C", created_at: "2026-01-01T00:03:00Z" }),
  ];
  // The tree panel's size beside the chat at 1280 × 800, and stacked under it at 400 px.
  const DESKTOP = { width: 380, height: 560 };
  const PHONE = { width: 400, height: 480 };
  type Pane = typeof DESKTOP;
  type Viewport = { x: number; y: number; zoom: number };
  type CenterCall = [number, number, { zoom: number }];

  function setup(pane: Pane) {
    flow.pane = pane;
    flow.viewport = { x: 0, y: 0, zoom: 1 };
    flow.fitView.mockClear();
    flow.setCenter.mockClear();
  }

  afterEach(() => {
    flow.pane = null;
  });

  function view(props: Partial<ComponentProps<typeof TreeView>>) {
    return (
      <div style={{ width: 800, height: 600 }}>
        <TreeView
          threads={wide}
          activeThreadId="center"
          onSelect={vi.fn()}
          onDelete={vi.fn()}
          disabled={false}
          colorMode="light"
          {...props}
        />
      </div>
    );
  }

  const nodeOf = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  const lastCenter = () => flow.setCenter.mock.calls.at(-1) as unknown as CenterCall;

  /** The viewport React Flow ends at after setCenter(x, y, { zoom }). */
  function viewportAfter([x, y, { zoom }]: CenterCall, pane: Pane): Viewport {
    return { x: pane.width / 2 - x * zoom, y: pane.height / 2 - y * zoom, zoom };
  }

  /** Where a card sits on screen under a viewport. */
  function rectUnder(id: string, viewport: Viewport) {
    const node = nodeOf(id);
    const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(node.style.transform)!;
    const left = Number(match[1]) * viewport.zoom + viewport.x;
    const top = Number(match[2]) * viewport.zoom + viewport.y;
    const width = parseFloat(node.style.width) * viewport.zoom;
    return { left, top, right: left + width, bottom: top + 60 * viewport.zoom };
  }

  function expectInside(rect: ReturnType<typeof rectUnder>, pane: Pane) {
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(pane.width);
    expect(rect.bottom).toBeLessThanOrEqual(pane.height);
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

  it("A1 a big tree opens centred on the open branch's box, fully inside the panel", async () => {
    setup(DESKTOP);
    render(view({ activeThreadId: "s15" }));

    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    expect(flow.fitView).not.toHaveBeenCalled();
    const after = viewportAfter(lastCenter(), DESKTOP);
    expectInside(rectUnder("s15", after), DESKTOP);
    // Its parent is in view too, where there is room.
    expectInside(rectUnder("s08", after), DESKTOP);
  });

  it("A2 a big tree is never shrunk below 80% of full size", async () => {
    setup(DESKTOP);
    render(view({ activeThreadId: "center" }));

    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    expect(READABLE_ZOOM).toBeGreaterThanOrEqual(0.8);
    for (const call of flow.setCenter.mock.calls as unknown as CenterCall[]) {
      expect(call[2].zoom).toBeGreaterThanOrEqual(0.8);
    }
    expect(flow.fitView).not.toHaveBeenCalled();
    expectInside(rectUnder("center", viewportAfter(lastCenter(), DESKTOP)), DESKTOP);
  });

  it("A3 every side chat box in a big tree can be clicked to open it and the tree pans", () => {
    const onSelect = vi.fn();
    const { container } = render(view({ onSelect, activeThreadId: "center" }));

    // Drag pans the tree (scroll does too), with no limit on how far, so every box can be reached.
    expect(container.querySelector(".react-flow__pane")?.className).toContain("draggable");
    for (const [id] of WIDE) {
      fireEvent.click(nodeOf(id));
      expect(onSelect).toHaveBeenLastCalledWith(id);
    }
    expect(onSelect).toHaveBeenCalledTimes(WIDE.length);
    // "Fit View" and "Zoom Out" may shrink a big tree enough to show it whole.
    expect(flow.store!.getState().minZoom).toBeLessThanOrEqual(0.1);
  });

  it("A4 after a reload in a far side chat, a fit React Flow had waiting cannot undo the centring", async () => {
    setup(DESKTOP);
    // A reload mounts the tree straight onto the side chat that was open.
    render(view({ activeThreadId: "s17" }));

    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    expectInside(rectUnder("s17", viewportAfter(lastCenter(), DESKTOP)), DESKTOP);
    // React Flow runs a waiting fit at the next card measurement (fonts loading):
    // none is left to pull the view back to the whole tree.
    expect(flow.store!.getState().fitViewQueued).toBe(false);
    expect(flow.fitView).not.toHaveBeenCalled();
  });

  it("A4 opening a side chat whose box is out of view moves the tree to it", async () => {
    setup(DESKTOP);
    const { rerender } = render(view({ activeThreadId: "center" }));
    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    flow.viewport = viewportAfter(lastCenter(), DESKTOP);
    flow.setCenter.mockClear();

    // s18 is far to the right, outside the current view (as from the path bar or search).
    expect(rectUnder("s18", flow.viewport).right).toBeGreaterThan(DESKTOP.width);
    rerender(view({ activeThreadId: "s18" }));
    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    expectInside(rectUnder("s18", viewportAfter(lastCenter(), DESKTOP)), DESKTOP);
    expect(flow.fitView).not.toHaveBeenCalled();
  });

  it("does not move the tree when the newly open box is already in view", async () => {
    setup(DESKTOP);
    const { rerender } = render(view({ activeThreadId: "s15" }));
    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    flow.viewport = viewportAfter(lastCenter(), DESKTOP);
    flow.setCenter.mockClear();

    // s08, the parent, was brought into view with it.
    rerender(view({ activeThreadId: "s08" }));
    await settle();
    expect(flow.setCenter).not.toHaveBeenCalled();
    expect(flow.fitView).not.toHaveBeenCalled();
  });

  it("keeps a hand pan when the open branch has not changed", async () => {
    setup(DESKTOP);
    const { rerender } = render(view({ activeThreadId: "s15" }));
    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    flow.setCenter.mockClear();
    // The user drags the open box out of view, then the tree is re-fetched
    // (a new list, same chats) and a draft dot appears while typing.
    flow.viewport = { x: -5000, y: 0, zoom: 0.8 };
    rerender(view({ activeThreadId: "s15", threads: [...wide] }));
    rerender(view({ activeThreadId: "s15", threads: [...wide], draftThreadIds: new Set(["s15"]) }));
    await settle();
    expect(flow.setCenter).not.toHaveBeenCalled();
    expect(flow.fitView).not.toHaveBeenCalled();
  });

  it("A5 a chat with 3 side chats is fitted whole at full size as before", async () => {
    setup(DESKTOP);
    const { rerender } = render(view({ threads: small, activeThreadId: "c" }));

    await waitFor(() => expect(flow.fitView).toHaveBeenCalled());
    rerender(view({ threads: small, activeThreadId: "a" }));
    await waitFor(() => expect(flow.fitView.mock.calls.length).toBeGreaterThan(1));
    for (const [options] of flow.fitView.mock.calls) {
      expect(options).toMatchObject({ padding: 0.25, maxZoom: 1 });
    }
    expect(flow.setCenter).not.toHaveBeenCalled();
  });

  it("A6 at phone width a big tree shows the open branch's box fully inside the panel", async () => {
    setup(PHONE);
    render(view({ activeThreadId: "s04" }));

    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    expect(flow.fitView).not.toHaveBeenCalled();
    const call = lastCenter();
    expect(call[2].zoom).toBeGreaterThanOrEqual(0.8);
    expectInside(rectUnder("s04", viewportAfter(call, PHONE)), PHONE);
  });

  it("on a panel narrower than the open card, shrinks only enough to fit it", async () => {
    const pane = { width: 240, height: 480 };
    setup(pane);
    render(view({ activeThreadId: "s04" }));

    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    const call = lastCenter();
    expect(call[2].zoom).toBeLessThan(READABLE_ZOOM);
    expect(call[2].zoom).toBeGreaterThanOrEqual(0.5);
    expectInside(rectUnder("s04", viewportAfter(call, pane)), pane);
  });
});

describe("TreeView ghost cards", () => {
  const GHOSTS = [
    { id: "g1", text: "Why does a sourdough starter need feeding every single day?" },
    { id: "g2", text: "What flour works best?" },
    { id: "g3", text: "How warm should the kitchen be?" },
  ];
  const small: Thread[] = [
    thread({ id: "center", title: "Center" }),
    thread({ id: "a", parent_thread_id: "center", title: "Sample side chat A", created_at: "2026-01-01T00:01:00Z" }),
    thread({ id: "b", parent_thread_id: "a", title: "Sample side chat B", created_at: "2026-01-01T00:02:00Z" }),
  ];
  // A tree too wide to fit at a readable size: 16 side chats under the main chat.
  const big: Thread[] = [
    thread({ id: "center", title: "Center" }),
    ...Array.from({ length: 16 }, (_, index) =>
      thread({
        id: `s${index}`,
        parent_thread_id: "center",
        title: `A fairly long side chat title number ${index}`,
        created_at: `2026-01-01T00:${String(index + 1).padStart(2, "0")}:00Z`,
      }),
    ),
  ];
  const DESKTOP = { width: 380, height: 560 };
  const PHONE = { width: 400, height: 480 };
  type Pane = typeof DESKTOP;
  type CenterCall = [number, number, { zoom: number }];

  afterEach(() => {
    flow.pane = null;
  });

  function setup(pane: Pane) {
    flow.pane = pane;
    flow.viewport = { x: 0, y: 0, zoom: 1 };
    flow.fitView.mockClear();
    flow.setCenter.mockClear();
  }

  const ghostButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button.ghost-card"));
  const nodeOf = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  const allNodes = () => Array.from(document.querySelectorAll<HTMLElement>(".react-flow__node"));

  /** A card's box in tree coordinates. */
  function boxOf(node: HTMLElement) {
    const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(node.style.transform)!;
    const x = Number(match[1]);
    const y = Number(match[2]);
    return { x, y, right: x + parseFloat(node.style.width), bottom: y + (parseFloat(node.style.height) || 60) };
  }

  function expectNoOverlap() {
    const boxes = allNodes().map(boxOf);
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const apart = a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y;
        expect(apart).toBe(true);
      }
    }
  }

  /** Where the view is now: the last centring, or where it was left if none came since. */
  let lastCall: unknown = null;
  function viewportNow(pane: Pane) {
    const call = flow.setCenter.mock.calls.at(-1) as unknown as CenterCall | undefined;
    if (!call || call === lastCall) return flow.viewport;
    lastCall = call;
    const [x, y, { zoom }] = call;
    return { x: pane.width / 2 - x * zoom, y: pane.height / 2 - y * zoom, zoom };
  }

  function expectInView(id: string, pane: Pane) {
    const { x, y, zoom } = flow.viewport;
    const box = boxOf(nodeOf(id));
    expect(box.x * zoom + x).toBeGreaterThanOrEqual(0);
    expect(box.y * zoom + y).toBeGreaterThanOrEqual(0);
    expect(box.right * zoom + x).toBeLessThanOrEqual(pane.width);
    expect(box.bottom * zoom + y).toBeLessThanOrEqual(pane.height);
  }

  function expectGhostsInside(pane: Pane) {
    expect(ghostButtons().length).toBeGreaterThan(0);
    for (const card of ghostButtons()) expectActiveInside(card.closest<HTMLElement>(".react-flow__node")!.dataset.id!, pane);
  }

  function expectActiveInside(id: string, pane: Pane) {
    const [x, y, { zoom }] = flow.setCenter.mock.calls.at(-1) as unknown as CenterCall;
    const viewport = { x: pane.width / 2 - x * zoom, y: pane.height / 2 - y * zoom };
    const box = boxOf(nodeOf(id));
    expect(box.x * zoom + viewport.x).toBeGreaterThanOrEqual(0);
    expect(box.y * zoom + viewport.y).toBeGreaterThanOrEqual(0);
    expect(box.right * zoom + viewport.x).toBeLessThanOrEqual(pane.width);
    expect(box.bottom * zoom + viewport.y).toBeLessThanOrEqual(pane.height);
  }

  it("A1 shows up to three dashed 'Suggested' ghost cards under the open box, fainter than real boxes", () => {
    const onGhost = vi.fn();
    const onSelect = vi.fn();
    renderTree({ threads: small, activeThreadId: "center", ghosts: GHOSTS, onGhost, onSelect });

    const cards = ghostButtons();
    expect(cards).toHaveLength(3);
    const centerBox = boxOf(nodeOf("center"));
    GHOSTS.forEach((ghost, index) => {
      const card = cards[index]!;
      expect(card.getAttribute("aria-label")).toBe(`Suggested side chat: ${ghost.text}`);
      expect(card.title).toBe(ghost.text);
      expect(within(card).getByText("Suggested")).toBeTruthy();
      // Dashed, shadowless and faint come from .ghost-card, not the real card's look.
      expect(card.className).not.toContain("shadow");
      expect(card.closest(".react-flow__node")!.querySelector(".border-line")).toBeNull();
      // Hanging under the open branch's box.
      expect(boxOf(card.closest<HTMLElement>(".react-flow__node")!).y).toBeGreaterThan(centerBox.y);
      // Reachable by keyboard.
      expect(card.tabIndex).toBeGreaterThanOrEqual(0);
      expect(card.disabled).toBe(false);
    });
    // A long question is cut with "…"; short ones are shown whole.
    expect(cards[0]!.textContent).toContain("Why does a sourdough starter need feedin…");
    expect(cards[0]!.textContent).not.toContain("every single day");
    expect(cards[1]!.textContent).toContain("What flour works best?");
    // Ghosts come after the real side chats.
    expect(boxOf(nodeOf("ghost:g1")).x).toBeGreaterThan(boxOf(nodeOf("a")).x);

    fireEvent.click(cards[1]!);
    expect(onGhost).toHaveBeenCalledTimes(1);
    expect(onGhost).toHaveBeenCalledWith(GHOSTS[1]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("draws ghost cards only under the open branch", () => {
    renderTree({ threads: small, activeThreadId: "a", ghosts: GHOSTS });
    const aBox = boxOf(nodeOf("a"));
    expect(ghostButtons()).toHaveLength(3);
    for (const card of ghostButtons()) {
      expect(boxOf(card.closest<HTMLElement>(".react-flow__node")!).y).toBeGreaterThan(aBox.y);
    }
  });

  it("A6 ghost cards have no Delete button and no draft dot", () => {
    renderTree({
      threads: small,
      activeThreadId: "center",
      ghosts: GHOSTS,
      draftThreadIds: new Set(["center", "a", "b", "ghost:g1", "ghost:g2", "ghost:g3", "g1", "g2", "g3"]),
    });
    expect(ghostButtons()).toHaveLength(3);
    for (const card of ghostButtons()) {
      const node = card.closest<HTMLElement>(".react-flow__node")!;
      expect(node.querySelector('button[aria-label^="Delete"]')).toBeNull();
      expect(node.querySelector('[aria-label="Unsent draft"]')).toBeNull();
      expect(node.querySelector(".ring-2")).toBeNull();
    }
    // Real side chats keep theirs.
    expect(deleteButton("Sample side chat A")).not.toBeNull();
    expect(nodeOf("a").querySelector('[aria-label="Unsent draft"]')).not.toBeNull();
  });

  it("ghost cards are not clickable while a reply is streaming", () => {
    renderTree({ threads: small, activeThreadId: "center", ghosts: GHOSTS, onGhost: vi.fn(), disabled: true });
    expect(ghostButtons()).toHaveLength(3);
    for (const card of ghostButtons()) expect(card.disabled).toBe(true);
  });

  it("A8 ghost cards never overlap real boxes or each other and the open box stays in view", async () => {
    // A small tree that still fits whole with its ghosts is fitted whole, ghosts included.
    const WIDE_PANE = { width: 1000, height: 700 };
    setup(WIDE_PANE);
    const base = { onSelect: vi.fn(), onDelete: vi.fn(), disabled: false, colorMode: "light" as const };
    const first = render(<TreeView {...base} threads={small} activeThreadId="a" />);
    await waitFor(() => expect(flow.fitView).toHaveBeenCalled());
    flow.fitView.mockClear();
    first.rerender(<TreeView {...base} threads={small} activeThreadId="a" ghosts={GHOSTS} />);
    await waitFor(() => expect(flow.fitView).toHaveBeenCalled());
    expect(flow.setCenter).not.toHaveBeenCalled();
    expect(ghostButtons()).toHaveLength(3);
    expectNoOverlap();
    first.unmount();

    // In the tree panel beside the chat at 1280 px, the open box and all three
    // ghost cards come into view at a readable size when the ghosts appear.
    setup(DESKTOP);
    const third = render(<TreeView {...base} threads={small} activeThreadId="a" />);
    await waitFor(() => expect(flow.fitView).toHaveBeenCalled());
    third.rerender(<TreeView {...base} threads={small} activeThreadId="a" ghosts={GHOSTS} />);
    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    expect((flow.setCenter.mock.calls.at(-1) as unknown as CenterCall)[2].zoom).toBeGreaterThanOrEqual(0.8);
    expectActiveInside("a", DESKTOP);
    expectGhostsInside(DESKTOP);
    expectNoOverlap();
    third.unmount();

    // A big tree stays readable and keeps the open box in view as ghosts appear and go,
    // for a box with many side chats (ghosts far right) and for a leaf (ghosts beneath).
    for (const open of ["center", "s5"]) {
      setup(DESKTOP);
      const second = render(<TreeView {...base} threads={big} activeThreadId={open} />);
      await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
      // The user has not panned: the view is where the tree put it.
      flow.viewport = viewportNow(DESKTOP);
      second.rerender(<TreeView {...base} threads={big} activeThreadId={open} ghosts={GHOSTS} />);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(flow.fitView).not.toHaveBeenCalled();
      for (const call of flow.setCenter.mock.calls as unknown as CenterCall[]) {
        expect(call[2].zoom).toBeGreaterThanOrEqual(0.8);
      }
      flow.viewport = viewportNow(DESKTOP);
      expectInView(open, DESKTOP);
      if (open === "s5") for (const card of ghostButtons()) expectInView(card.closest<HTMLElement>(".react-flow__node")!.dataset.id!, DESKTOP);
      expect(ghostButtons()).toHaveLength(3);
      expectNoOverlap();

      second.rerender(<TreeView {...base} threads={big} activeThreadId={open} />);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(ghostButtons()).toHaveLength(0);
      flow.viewport = viewportNow(DESKTOP);
      expectInView(open, DESKTOP);
      second.unmount();
    }
  });

  it("keeps a hand pan when the same ghost cards come in a new list", async () => {
    setup(DESKTOP);
    const base = { onSelect: vi.fn(), onDelete: vi.fn(), disabled: false, colorMode: "light" as const };
    const { rerender } = render(<TreeView {...base} threads={big} activeThreadId="s3" ghosts={GHOSTS} />);
    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    flow.setCenter.mockClear();
    flow.viewport = { x: -5000, y: 0, zoom: 0.8 };
    rerender(<TreeView {...base} threads={big} activeThreadId="s3" ghosts={GHOSTS.map((ghost) => ({ ...ghost }))} />);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(flow.setCenter).not.toHaveBeenCalled();
    expect(flow.fitView).not.toHaveBeenCalled();
  });

  it("A9 at phone width the long sample chat's tree shows whole with its ghost cards, nothing cut off", async () => {
    // The long sample chat: side chats A, B and C in a chain under the main chat.
    const chain: Thread[] = [
      ...small,
      thread({ id: "c", parent_thread_id: "b", title: "Sample side chat C", created_at: "2026-01-01T00:03:00Z" }),
    ];
    const base = { onSelect: vi.fn(), onDelete: vi.fn(), disabled: false, colorMode: "light" as const };
    for (const open of ["center", "a"]) {
      setup(PHONE);
      const { unmount } = render(<TreeView {...base} threads={chain} activeThreadId={open} ghosts={GHOSTS} />);
      await waitFor(() => expect(flow.setCenter.mock.calls.length + flow.fitView.mock.calls.length).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(flow.fitView).not.toHaveBeenCalled();
      expect((flow.setCenter.mock.calls.at(-1) as unknown as CenterCall)[2].zoom).toBeGreaterThanOrEqual(0.8);
      for (const node of allNodes()) expectActiveInside(node.dataset.id!, PHONE);
      expect(ghostButtons()).toHaveLength(3);
      expectNoOverlap();
      unmount();
    }
  });

  it("A9 after a ghost card becomes a side chat, the fit counts cards not yet measured", async () => {
    // Clicking a ghost: a new side chat appears, opens, and the ghosts go, all at once.
    setup(PHONE);
    const base = { onSelect: vi.fn(), onDelete: vi.fn(), disabled: false, colorMode: "light" as const };
    const withNew = [
      ...small,
      thread({ id: "new1", parent_thread_id: "center", title: "New side chat", created_at: "2026-01-02T00:00:00Z" }),
    ];
    const { rerender } = render(<TreeView {...base} threads={small} activeThreadId="center" ghosts={GHOSTS} />);
    await waitFor(() => expect(flow.setCenter.mock.calls.length + flow.fitView.mock.calls.length).toBeGreaterThan(0));
    flow.fitView.mockClear();
    flow.setCenter.mockClear();
    rerender(<TreeView {...base} threads={withNew} activeThreadId="new1" />);
    await waitFor(() => expect(flow.setCenter.mock.calls.length + flow.fitView.mock.calls.length).toBeGreaterThan(0));
    for (const [options] of flow.fitView.mock.calls) {
      expect(options).toMatchObject({ includeHiddenNodes: true });
    }
    // Every card carries its size, so a fit before measuring still frames the real tree.
    const state = flow.store!.getState() as unknown as { nodes: { initialWidth?: number; initialHeight?: number }[] };
    expect(state.nodes.length).toBe(withNew.length);
    for (const node of state.nodes) {
      expect(node.initialWidth).toBeGreaterThan(0);
      expect(node.initialHeight).toBeGreaterThan(0);
    }
    if (flow.setCenter.mock.calls.length) expectActiveInside("new1", PHONE);
  });

  it("A9 at phone width the mouse wheel scrolls the page instead of panning the cards away", async () => {
    const original = window.matchMedia;
    const stub = (stacked: boolean) =>
      ((query: string) => ({
        matches: query.includes("max-width") ? stacked : false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    const base = { onSelect: vi.fn(), onDelete: vi.fn(), disabled: false, colorMode: "light" as const };
    const wheel = () => {
      const pane = document.querySelector(".react-flow__pane") ?? document.querySelector(".react-flow__renderer")!;
      const event = new WheelEvent("wheel", { deltaY: 300, bubbles: true, cancelable: true });
      pane.dispatchEvent(event);
      return event.defaultPrevented;
    };
    try {
      for (const stacked of [true, false]) {
        window.matchMedia = stub(stacked);
        setup(stacked ? PHONE : DESKTOP);
        const { unmount } = render(<TreeView {...base} threads={small} activeThreadId="center" ghosts={GHOSTS} />);
        await waitFor(() => expect(flow.setCenter.mock.calls.length + flow.fitView.mock.calls.length).toBeGreaterThan(0));
        const wrapper = document.querySelector<HTMLElement>(".react-flow")!;
        expect(wrapper.dataset.stacked).toBe(stacked ? "true" : undefined);
        // Stacked under the chat, the wheel is left to the page; side by side it pans the tree.
        expect(wheel()).toBe(!stacked);
        expect(ghostButtons()).toHaveLength(3);
        unmount();
      }
    } finally {
      window.matchMedia = original;
    }
  });

  it("A9 at phone width the open box stays inside the panel with ghost cards", async () => {
    setup(PHONE);
    const base = { onSelect: vi.fn(), onDelete: vi.fn(), disabled: false, colorMode: "light" as const };
    render(<TreeView {...base} threads={big} activeThreadId="s5" ghosts={GHOSTS} />);
    await waitFor(() => expect(flow.setCenter).toHaveBeenCalled());
    expect(ghostButtons()).toHaveLength(3);
    expectActiveInside("s5", PHONE);
    expectGhostsInside(PHONE);
    expectNoOverlap();
  });
});
