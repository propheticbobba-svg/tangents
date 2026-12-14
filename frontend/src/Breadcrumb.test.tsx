import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Breadcrumb } from "./Breadcrumb";

afterEach(cleanup);

const path = [
  { id: "c", title: "Trip planning" },
  { id: "s1", title: "Flights" },
  { id: "s2", title: "Layovers" },
  { id: "s3", title: "Lisbon airport" },
];

function bar(props: Partial<Parameters<typeof Breadcrumb>[0]> = {}) {
  const onSelect = vi.fn();
  render(
    <Breadcrumb ancestry={path} currentId="s3" onSelect={onSelect} disabled={false} {...props} />,
  );
  return onSelect;
}

describe("Breadcrumb", () => {
  it("shows main chat then each side chat in order, ending with the open one", () => {
    bar();
    const items = within(screen.getByRole("navigation", { name: "Thread ancestry" })).getAllByRole(
      "listitem",
    );
    expect(items.map((li) => li.textContent?.replace("›", ""))).toEqual([
      "Trip planning",
      "Flights",
      "Layovers",
      "Lisbon airport",
    ]);
    expect(items[3]?.querySelector("[aria-current='page']")?.textContent).toBe("Lisbon airport");
  });

  it("current crumb is bold, ink coloured, aria-current page and not a button", () => {
    const onSelect = bar();
    const current = screen.getByText("Lisbon airport");
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(current.tagName).not.toBe("BUTTON");
    expect(current.className).toContain("font-semibold");
    expect(current.className).toContain("text-ink");
    expect(screen.getAllByRole("button")).toHaveLength(3);
    fireEvent.click(current);
    expect(onSelect).not.toHaveBeenCalled();
    const ancestor = screen.getByRole("button", { name: "Flights" });
    expect(ancestor.className).toContain("text-muted");
    expect(ancestor.className).not.toContain("font-semibold");
  });

  it("clicking an earlier crumb selects that thread", () => {
    const onSelect = bar();
    fireEvent.click(screen.getByRole("button", { name: "Trip planning" }));
    fireEvent.click(screen.getByRole("button", { name: "Layovers" }));
    expect(onSelect.mock.calls).toEqual([["c"], ["s2"]]);
  });

  it("crumbs are disabled while Claude is replying", () => {
    const onSelect = bar({ disabled: true });
    for (const button of screen.getAllByRole("button")) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("long name is truncated on one line with full name on hover", () => {
    const long = "An extremely long side chat name ".repeat(6).trim();
    bar({ ancestry: [path[0]!, { id: "s3", title: long }] });
    const current = screen.getByText(long);
    expect(current.getAttribute("title")).toBe(long);
    expect(current.className).toContain("truncate");
    const nav = screen.getByRole("navigation");
    expect(nav.querySelector("ol")?.className).toContain("flex-nowrap");
    expect(nav.innerHTML).not.toContain("flex-wrap ");
    expect(screen.getByRole("button", { name: "Trip planning" }).className).toContain(
      "max-md:min-h-11",
    );
    expect(screen.getByRole("button", { name: "Trip planning" }).getAttribute("title")).toBe(
      "Trip planning",
    );
  });

  it("shows separators as aria-hidden chevrons", () => {
    bar();
    const seps = document.querySelectorAll("[aria-hidden='true']");
    expect(seps).toHaveLength(3);
    seps.forEach((s) => expect(s.textContent).toBe("›"));
  });

  it("main chat shows only its name as the current crumb", () => {
    bar({ ancestry: [path[0]!], currentId: "c" });
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelectorAll("li")).toHaveLength(1);
    expect(screen.getByText("Trip planning").getAttribute("aria-current")).toBe("page");
    expect(document.querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("earlier crumbs shrink before the current one", () => {
    bar();
    const ancestorItem = screen.getByRole("button", { name: "Flights" }).closest("li")!;
    const currentItem = screen.getByText("Lisbon airport").closest("li")!;
    expect(ancestorItem.className).toContain("shrink-[1000]");
    expect(ancestorItem.className).toContain("min-w-[4.5rem]");
    expect(currentItem.className).toContain("shrink ");
    expect(currentItem.className).toContain("min-w-0");
    expect(currentItem.className).not.toContain("shrink-[1000]");
    expect(currentItem.className).not.toContain("shrink-0");
    expect(screen.getByText("Lisbon airport").className).toContain("min-w-0");
    expect(screen.getByText("Lisbon airport").className).toContain("truncate");
  });

  it("current crumb is not clipped by the bar and ends in its own ellipsis", () => {
    bar();
    const nav = screen.getByRole("navigation");
    for (const el of [nav, nav.querySelector("ol")!, screen.getByText("Lisbon airport").closest("li")!]) {
      expect(el.className).not.toContain("overflow-hidden");
      expect(el.className).toContain("min-w");
    }
    expect(screen.getByText("Lisbon airport").className).toContain("truncate");
  });

  describe("long paths", () => {
    const deep = [
      { id: "c", title: "Trip planning" },
      { id: "s1", title: "Flights" },
      { id: "s2", title: "Layovers" },
      { id: "s3", title: "Lisbon airport" },
      { id: "s4", title: "Lounges" },
      { id: "s5", title: "Snacks" },
    ];
    const deepBar = (props: Partial<Parameters<typeof Breadcrumb>[0]> = {}) => bar({ ancestry: deep, currentId: "s5", ...props });
    const hiddenBtn = () => screen.getByRole("button", { name: "Show hidden levels" });

    it("A1: six levels deep shows main chat, the fold button, parent and current only", () => {
      deepBar();
      const items = screen.getAllByRole("listitem").map((li) =>
        li.querySelector("button[aria-label='Show hidden levels']") ? "…" : li.textContent?.replace("›", ""),
      );
      expect(items).toEqual(["Trip planning", "…", "Lounges", "Snacks"]);
      expect(hiddenBtn().getAttribute("aria-expanded")).toBe("false");
    });

    it("A2: pressing the fold button lists hidden levels in order; clicking one opens it and closes the list", () => {
      const onSelect = deepBar();
      fireEvent.click(hiddenBtn());
      expect(hiddenBtn().getAttribute("aria-expanded")).toBe("true");
      const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
      expect(items.map((i) => i.textContent)).toEqual(["Flights", "Layovers", "Lisbon airport"]);
      fireEvent.click(items[1]!);
      expect(onSelect).toHaveBeenCalledWith("s2");
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("A3: Esc or clicking outside closes the list without changing the open chat", () => {
      const onSelect = deepBar();
      fireEvent.click(hiddenBtn());
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("menu")).toBeNull();
      fireEvent.click(hiddenBtn());
      expect(screen.getByRole("menu")).toBeTruthy();
      fireEvent.mouseDown(document.body);
      expect(screen.queryByRole("menu")).toBeNull();
      expect(onSelect).not.toHaveBeenCalled();
    });

    it("A4: four levels or fewer show every level and no fold button", () => {
      bar();
      expect(screen.queryByRole("button", { name: "Show hidden levels" })).toBeNull();
      expect(screen.getAllByRole("listitem")).toHaveLength(4);
    });

    it("A5: the fold button can't be opened while Claude is replying", () => {
      deepBar({ disabled: true });
      expect((hiddenBtn() as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(hiddenBtn());
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("opening another chat closes the list", () => {
      const onSelect = vi.fn();
      const { rerender } = render(
        <Breadcrumb ancestry={deep} currentId="s5" onSelect={onSelect} disabled={false} />,
      );
      fireEvent.click(hiddenBtn());
      rerender(<Breadcrumb ancestry={deep} currentId="s4" onSelect={onSelect} disabled={false} />);
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("untitled thread shows the same fallback name as the chats list", () => {
    bar({ ancestry: [{ id: "c", title: "  " }], currentId: "c" });
    expect(screen.getByText("Untitled").getAttribute("aria-current")).toBe("page");
  });
});
