import { UNTITLED_CHAT } from "./ChatsMenu";
import type { AncestryItem } from "./types";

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
  return (
    <nav aria-label="Thread ancestry" className="w-full min-w-0 text-[13px]">
      <ol className="flex w-full min-w-0 flex-nowrap items-center gap-1">
        {ancestry.map((item, index) => {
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
              {index > 0 && (
                <span aria-hidden="true" className="shrink-0 text-muted">
                  ›
                </span>
              )}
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
    </nav>
  );
}
