import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TreeView } from "./TreeView";
import type { Thread } from "./types";

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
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
