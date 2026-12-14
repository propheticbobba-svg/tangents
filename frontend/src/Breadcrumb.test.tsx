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

  it("untitled thread shows the same fallback name as the chats list", () => {
    bar({ ancestry: [{ id: "c", title: "  " }], currentId: "c" });
    expect(screen.getByText("Untitled").getAttribute("aria-current")).toBe("page");
  });
});
