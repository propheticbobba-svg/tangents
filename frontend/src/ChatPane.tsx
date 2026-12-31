import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Breadcrumb } from "./Breadcrumb";
import type { ScrollSpot } from "./branchState";
import { Composer } from "./Composer";
import type { Draft } from "./draft";
import type { DictationPhase } from "./MicButton";
import { outsideMath, selectionText } from "./mathText";
import { MessageView, StreamingMessage } from "./Message";
import { PinnedGoal } from "./PinnedGoal";
import { SelectionPopover } from "./SelectionPopover";
import { messageText, type StreamingTurn, type ThreadView } from "./types";

export function forkPreview(text: string): string {
  const prose = text.split("```")[0] ?? text;
  return outsideMath(prose, (part) => part.replace(/[*_`>#]/g, "")).replace(/\s+/g, " ").trim();
}

/** Remembers where each branch's message list was scrolled. */
export type ScrollMemory = {
  get(conversationId: string, threadId: string): ScrollSpot | null;
  set(conversationId: string, threadId: string, spot: ScrollSpot | null): void;
  /** Writes recorded places to storage now (the page is going away). */
  flush?(): void;
};

/** Within this many pixels of the end counts as "at the latest message". */
const BOTTOM_SLACK = 4;
const SCROLL_SAVE_MS = 150;
const SETTLE_MS = 2000;

type Selection = {
  messageId: string;
  text: string;
  x: number;
  y: number;
};

export function ChatPane({
  view,
  goal,
  streaming,
  sending,
  error,
  draft,
  prefillKey,
  draftKey = "",
  onDraft,
  onSend,
  onFork,
  onForkSelection,
  onSelectThread,
  onSaveGoal,
  controls,
  mic,
  dictationPhase,
  formulaMic,
  onFormulaMic,
  onComposerError,
  onContinue,
  onToggleBookmark,
  jump = null,
  scrollMemory,
}: {
  scrollMemory?: ScrollMemory;
  onToggleBookmark?: (messageId: string, bookmarked: boolean) => void;
  jump?: { messageId: string; nonce: number } | null;
  view: ThreadView | null;
  goal: string | null;
  streaming: StreamingTurn | null;
  sending: boolean;
  error: string | null;
  draft: Draft;
  prefillKey: number;
  /** Which branch the draft belongs to; a change resets the undo history. */
  draftKey?: string;
  onDraft: (value: Draft) => void;
  onSend: () => void;
  onFork: (messageId: string) => void;
  onForkSelection: (messageId: string, text: string, mode: "quote" | "explain") => void;
  onSelectThread: (threadId: string) => void;
  onSaveGoal: (goal: string) => Promise<void>;
  controls: ReactNode;
  mic: ReactNode;
  dictationPhase: DictationPhase;
  formulaMic: string | null;
  onFormulaMic: (update: (current: string | null) => string | null) => void;
  onComposerError: (message: string) => void;
  onContinue: () => void;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const sideNode = view !== null && view.thread.parent_thread_id !== null;
  const scrollRef = useRef<HTMLDivElement>(null);
  const handledJump = useRef<number | null>(null);
  const [jumpNote, setJumpNote] = useState<string | null>(null);
  const jumpPending = jump !== null && handledJump.current !== jump.nonce;

  const memory = useRef(scrollMemory);
  memory.current = scrollMemory;
  const viewKey = view ? `${view.thread.conversation_id}\n${view.thread.id}` : null;
  // The branch whose messages are on screen and already placed; only its place is ever recorded.
  const placed = useRef<{ key: string; conv: string; thread: string } | null>(null);
  // After a restore, late-rendering content (formulas, code, charts) can move the anchor:
  // re-apply it until the user takes over or the window runs out.
  const settling = useRef<{ spot: ScrollSpot; until: number } | null>(null);
  const throttle = useRef<{ last: number; timer: number | null }>({ last: 0, timer: null });

  function capture() {
    const list = scrollRef.current;
    const at = placed.current;
    if (!list || !at || settling.current || !memory.current) return;
    if (list.scrollHeight - list.scrollTop - list.clientHeight < BOTTOM_SLACK) {
      memory.current.set(at.conv, at.thread, null);
      return;
    }
    const top = list.getBoundingClientRect().top;
    const anchor = Array.from(list.querySelectorAll<HTMLElement>("[data-message-id]")).find(
      (el) => el.getBoundingClientRect().bottom > top,
    );
    if (!anchor?.dataset.messageId) return;
    memory.current.set(at.conv, at.thread, {
      id: anchor.dataset.messageId,
      offset: Math.round(top - anchor.getBoundingClientRect().top),
      top: Math.round(list.scrollTop),
    });
  }

  function applySpot(spot: ScrollSpot) {
    const list = scrollRef.current;
    if (!list) return;
    const anchor = Array.from(list.querySelectorAll<HTMLElement>("[data-message-id]")).find(
      (el) => el.dataset.messageId === spot.id,
    );
    if (!anchor) {
      list.scrollTop = spot.top;
      return;
    }
    const delta = anchor.getBoundingClientRect().top - list.getBoundingClientRect().top + spot.offset;
    if (Math.abs(delta) >= 1) list.scrollTop = list.scrollTop + delta;
  }

  function endSettling() {
    settling.current = null;
  }

  function onListScroll() {
    if (settling.current) {
      if (Date.now() < settling.current.until) return;
      settling.current = null;
    }
    const state = throttle.current;
    const now = Date.now();
    const key = placed.current?.key;
    if (now - state.last >= SCROLL_SAVE_MS) {
      state.last = now;
      capture();
      return;
    }
    if (state.timer !== null) return;
    state.timer = window.setTimeout(() => {
      state.timer = null;
      state.last = Date.now();
      if (placed.current?.key === key) capture();
    }, SCROLL_SAVE_MS - (now - state.last));
  }

  useLayoutEffect(() => {
    if (!viewKey || !view) {
      placed.current = null;
      return;
    }
    if (placed.current?.key !== viewKey) {
      // A different branch's messages just rendered: put it back where it was left.
      placed.current = { key: viewKey, conv: view.thread.conversation_id, thread: view.thread.id };
      settling.current = null;
      if (throttle.current.timer !== null) {
        window.clearTimeout(throttle.current.timer);
        throttle.current.timer = null;
      }
      if (jumpPending) return;
      const spot = memory.current?.get(view.thread.conversation_id, view.thread.id) ?? null;
      if (spot) {
        applySpot(spot);
        settling.current = { spot, until: Date.now() + SETTLE_MS };
        return;
      }
      bottomRef.current?.scrollIntoView({ block: "end" });
      return;
    }
    if (jumpPending) return;
    // Same branch, new message or more of the reply: follow the latest, as always.
    settling.current = null;
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [
    viewKey,
    view?.messages.length,
    streaming?.text,
    streaming?.summaries.length,
    streaming?.activity.length,
    streaming?.thinking,
  ]);

  useEffect(() => {
    const column = columnRef.current;
    if (!column || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const current = settling.current;
      if (!current) return;
      if (Date.now() >= current.until) {
        settling.current = null;
        return;
      }
      applySpot(current.spot);
    });
    observer.observe(column);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    // Every way of leaving a branch starts with a press or a key: record the place first.
    function beforeLeaving() {
      endSettling();
      capture();
    }
    function onHide() {
      if (document.visibilityState !== "hidden") return;
      capture();
      memory.current?.flush?.();
    }
    function onPageHide() {
      capture();
      memory.current?.flush?.();
    }
    const list = scrollRef.current;
    document.addEventListener("pointerdown", beforeLeaving, true);
    document.addEventListener("keydown", beforeLeaving, true);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    list?.addEventListener("wheel", endSettling, { passive: true });
    list?.addEventListener("touchstart", endSettling, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", beforeLeaving, true);
      document.removeEventListener("keydown", beforeLeaving, true);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      list?.removeEventListener("wheel", endSettling);
      list?.removeEventListener("touchstart", endSettling);
      if (throttle.current.timer !== null) window.clearTimeout(throttle.current.timer);
    };
  }, []);

  useEffect(() => {
    if (!jump || !view || handledJump.current === jump.nonce) return;
    handledJump.current = jump.nonce;
    endSettling();
    const target = Array.from(
      scrollRef.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? [],
    ).find((el) => el.dataset.messageId === jump.messageId);
    if (!target) {
      setJumpNote("That message couldn't be found. It may have been deleted.");
      return;
    }
    setJumpNote(null);
    target.scrollIntoView({ block: "center" });
    target.classList.remove("jump-highlight");
    void target.offsetWidth;
    target.classList.add("jump-highlight");
    const timer = window.setTimeout(() => target.classList.remove("jump-highlight"), 2200);
    return () => {
      window.clearTimeout(timer);
      target.classList.remove("jump-highlight");
    };
  }, [jump, view]);

  const noteThread = useRef(view?.thread.id);
  useEffect(() => {
    if (noteThread.current === view?.thread.id) return;
    noteThread.current = view?.thread.id;
    setJumpNote(null);
  }, [view?.thread.id]);

  function captureSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    if (sel.rangeCount === 0) return;
    const text = (selectionText(sel.getRangeAt(0)) ?? sel.toString()).trim();
    if (!text) return;
    const node = sel.anchorNode;
    const element = node instanceof Element ? node : node?.parentElement;
    const message = element?.closest("[data-message-id]");
    if (!(message instanceof HTMLElement) || message.dataset.role !== "assistant") return;
    const messageId = message.dataset.messageId;
    if (!messageId) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    setSelection({
      messageId,
      text,
      x: Math.min(Math.max(8, rect.left), window.innerWidth - 220),
      y: Math.min(rect.bottom + 8, window.innerHeight - 48),
    });
  }

  return (
    <section className="flex h-[70dvh] min-h-0 min-w-0 shrink-0 flex-col overflow-hidden md:h-auto md:flex-1 md:shrink">
      <PinnedGoal goal={goal} onSave={onSaveGoal} />
      <div className="border-b border-line px-4 py-2.5">
        <div className="mx-auto flex min-w-0 max-w-3xl items-center gap-3">
          {view && (
            <Breadcrumb
              ancestry={view.ancestry}
              currentId={view.thread.id}
              onSelect={onSelectThread}
              disabled={sending}
            />
          )}
        </div>
      </div>
      <div
        ref={scrollRef}
        data-scroll-list=""
        className="min-h-0 flex-1 overflow-y-auto"
        onMouseUp={captureSelection}
        onScroll={onListScroll}
      >
        {jumpNote && (
          <p className="mx-auto w-full max-w-3xl px-4 pt-4 text-sm text-muted sm:px-8" role="status">
            {jumpNote}
          </p>
        )}
       <div ref={columnRef} className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-8">
        {view?.forked_from && (
          <blockquote className="mb-10 rounded-2xl border-l-2 border-accent bg-user px-4 py-3 text-sm text-muted">
            <div className="label">Forked from</div>
            <p className="mt-1 line-clamp-3">{forkPreview(messageText(view.forked_from.content))}</p>
          </blockquote>
        )}
        {view && view.messages.length === 0 && !streaming && (
          <p className="text-[15px] leading-7 text-muted">
            {sideNode
              ? "This side node inherits the path up to the fork, and nothing written here is added to the parent thread."
              : "This is the center node. The main thread stays here."}
          </p>
        )}
        <div className="flex flex-col gap-10">
          {view?.messages.map((message, index) => (
            <MessageView
              key={message.id}
              message={message}
              onFork={onFork}
              forkDisabled={sending}
              onToggleBookmark={onToggleBookmark}
              onContinue={
                !streaming && index === view.messages.length - 1 ? onContinue : undefined
              }
            />
          ))}
          {streaming && (
            <StreamingMessage
              text={streaming.text}
              summaries={streaming.summaries}
              activity={streaming.activity}
              thinking={streaming.thinking}
              thinkingStartedAt={streaming.thinkingStartedAt}
              thinkingEndedAt={streaming.thinkingEndedAt}
            />
          )}
          <div ref={bottomRef} />
        </div>
       </div>
      </div>
      {error && (
        <p className="text-danger mx-auto w-full max-w-3xl px-4 pb-2 text-sm md:px-6" role="alert">
          {error}
        </p>
      )}
      <Composer
        value={draft}
        onChange={onDraft}
        onSend={onSend}
        disabled={sending || !view}
        prefillKey={prefillKey}
        resetKey={draftKey}
        controls={controls}
        mic={mic}
        dictationPhase={dictationPhase}
        formulaMic={formulaMic}
        onFormulaMic={onFormulaMic}
        onError={onComposerError}
        placeholder={sideNode ? "Continue this side node" : "Message the center node"}
      />
      {selection && !sending && (
        <SelectionPopover
          x={selection.x}
          y={selection.y}
          onClose={() => setSelection(null)}
          onFork={() => {
            const chosen = selection;
            setSelection(null);
            window.getSelection()?.removeAllRanges();
            onForkSelection(chosen.messageId, chosen.text, "quote");
          }}
          onExplain={() => {
            const chosen = selection;
            setSelection(null);
            window.getSelection()?.removeAllRanges();
            onForkSelection(chosen.messageId, chosen.text, "explain");
          }}
        />
      )}
    </section>
  );
}
