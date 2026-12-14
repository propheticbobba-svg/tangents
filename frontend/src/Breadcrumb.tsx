import { useEffect, useRef, useState } from "react";
import { UNTITLED_CHAT } from "./ChatsMenu";
import type { AncestryItem } from "./types";

const MAX_CRUMBS = 4;

type Entry = { kind: "crumb"; item: AncestryItem } | { kind: "fold" };

export function Breadcrumb({
  ancestry,
  currentId,
  onSelect,
  disabled,
}: {
  ancestry: AncestryItem[];
  currentId: string;
  onSelect: (threadId: string) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const folded = ancestry.length > MAX_CRUMBS;
  const hidden = folded ? ancestry.slice(1, -2) : [];
  const entries: Entry[] = folded
    ? [
        { kind: "crumb", item: ancestry[0]! },
        { kind: "fold" },
        { kind: "crumb", item: ancestry[ancestry.length - 2]! },
        { kind: "crumb", item: ancestry[ancestry.length - 1]! },
      ]
    : ancestry.map((item) => ({ kind: "crumb", item }));

  // Opening another chat, or Claude starting to reply, closes the menu.
  useEffect(() => {
    setOpen(false);
  }, [currentId, disabled]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (navRef.current && !navRef.current.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <nav
      ref={navRef}
      aria-label="Thread ancestry"
      className="relative w-full min-w-0 text-[13px]"
    >
      <ol className="flex w-full min-w-0 flex-nowrap items-center gap-1">
        {entries.map((entry, index) => {
          const separator =
            index > 0 ? (
              <span aria-hidden="true" className="shrink-0 text-muted">
                ›
              </span>
            ) : null;
          if (entry.kind === "fold") {
            return (
              <li key="fold" className="flex shrink-0 items-center gap-1">
                {separator}
                <button
                  type="button"
                  aria-label="Show hidden levels"
                  aria-expanded={open}
                  aria-haspopup="true"
                  disabled={disabled}
                  onClick={() => setOpen((value) => !value)}
                  className="glow-ring rounded-full px-2.5 py-1 text-muted transition-colors hover:bg-user hover:text-ink disabled:hover:bg-transparent max-md:min-h-11 max-md:min-w-11"
                >
                  …
                </button>
              </li>
            );
          }
          const item = entry.item;
          const name = item.title.trim() || UNTITLED_CHAT;
          const current = item.id === currentId;
          return (
            <li
              key={item.id}
              className={
                current
                  ? "flex min-w-0 max-w-full shrink items-center gap-1"
                  : "flex min-w-[4.5rem] shrink-[1000] items-center gap-1"
              }
            >
              {separator}
              {current ? (
                <span
                  aria-current="page"
                  title={name}
                  className="min-w-0 truncate rounded-full bg-user px-2.5 py-1 font-semibold text-ink max-md:flex max-md:min-h-11 max-md:items-center"
                >
                  {name}
                </span>
              ) : (
                <button
                  type="button"
                  disabled={disabled}
                  title={name}
                  onClick={() => onSelect(item.id)}
                  className="glow-ring min-w-0 flex-1 truncate rounded-full px-2.5 py-1 text-left text-muted transition-colors hover:bg-user hover:text-ink disabled:hover:bg-transparent max-md:min-h-11"
                >
                  {name}
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {open && !disabled && (
        <div
          role="menu"
          aria-label="Hidden levels"
          className="glass fade-in absolute inset-x-0 top-full z-20 mt-2 max-h-80 overflow-y-auto rounded-2xl p-1.5 shadow-lg md:inset-x-auto md:left-0 md:w-80"
        >
          {hidden.map((item) => {
            const name = item.title.trim() || UNTITLED_CHAT;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                title={name}
                onClick={() => {
                  setOpen(false);
                  onSelect(item.id);
                }}
                className="glow-ring block w-full truncate rounded-xl px-3 py-1.5 text-left text-ink transition-colors hover:bg-user max-md:min-h-11"
              >
                {name}
              </button>
            );
          })}
        </div>
      )}
    </nav>
  );
}
