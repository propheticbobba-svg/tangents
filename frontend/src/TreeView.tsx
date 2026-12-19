import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  useStoreApi,
  useUpdateNodeInternals,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import type { Thread } from "./types";

const NODE_H = 72;
const GAP_X = 36;
const GAP_Y = 64;
// Keep these in sync with ThreadNode: px-3.5 padding, a 1px border, text-sm font-semibold title,
// and the .label kind line (Nunito, 0.75rem = 12px, weight 600, normal case, no tracking).
// The extra 8px keeps subpixel rounding from clipping the last letter.
const CARD_CHROME = 14 * 2 + 2 + 8;
const TITLE_FONT = '600 14px "Nunito", ui-rounded, ui-sans-serif, system-ui, sans-serif';
const KIND_FONT = '600 12px "Nunito", ui-rounded, ui-sans-serif, system-ui, sans-serif';
const KIND_TRACKING = 0;

let measureCanvas: HTMLCanvasElement | null = null;

function labelWidth(text: string, font: string, trackingPx = 0): number {
  if (typeof document === "undefined" || text.length === 0) return text.length * 8;
  measureCanvas ??= document.createElement("canvas");
  const context = measureCanvas.getContext("2d");
  if (!context) return text.length * 8;
  context.font = font;
  const width = context.measureText(text).width;
  // CSS letter-spacing is also added after the last character.
  return width + trackingPx * text.length;
}

function cardWidth(title: string, kind: string): number {
  const titleWidth = labelWidth(title, TITLE_FONT);
  // The kind line is the soft .label caption.
  const kindWidth = labelWidth(kind, KIND_FONT, KIND_TRACKING);
  return Math.ceil(Math.max(titleWidth, kindWidth) + CARD_CHROME);
}

type ThreadCard = {
  title: string;
  kind: string;
  forkSnippet: string | null;
  sketch: string | null;
  active: boolean;
  hasChildren: boolean;
  isCenter: boolean;
};

type ThreadNodeData = ThreadCard & {
  onDelete: (threadId: string) => void;
};

function childrenOf(threads: Thread[], parentId: string | null): Thread[] {
  return threads
    .filter((thread) => thread.parent_thread_id === parentId)
    .sort((a, b) => {
      const position = (a.fork_position ?? -1) - (b.fork_position ?? -1);
      if (position !== 0) return position;
      return a.created_at.localeCompare(b.created_at);
    });
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const update = () => setReduced(query.matches);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return reduced;
}

const EDGE_STYLE = { stroke: "color-mix(in srgb, var(--muted) 45%, transparent)", strokeWidth: 1.5 };
const ACTIVE_EDGE_STYLE = { stroke: "var(--accent)", strokeWidth: 2 };

function layout(
  threads: Thread[],
  activeThreadId: string | null,
  reducedMotion: boolean,
): { nodes: Node<ThreadCard>[]; edges: Edge[] } {
  const root = threads.find((thread) => thread.parent_thread_id === null);
  if (!root) return { nodes: [], edges: [] };

  const cards = new Map<string, number>();
  for (const thread of threads) {
    const kind = thread.parent_thread_id ? "Side node" : "Center";
    cards.set(thread.id, cardWidth(thread.title, kind));
  }

  const widths = new Map<string, number>();
  function measure(id: string): number {
    const own = cards.get(id) ?? cardWidth("", "Center");
    const kids = childrenOf(threads, id);
    if (kids.length === 0) {
      widths.set(id, own);
      return own;
    }
    const total = kids.reduce((sum, kid, index) => sum + measure(kid.id) + (index ? GAP_X : 0), 0);
    const width = Math.max(own, total);
    widths.set(id, width);
    return width;
  }
  measure(root.id);

  const nodes: Node<ThreadCard>[] = [];
  const edges: Edge[] = [];

  function place(thread: Thread, left: number, top: number) {
    const kids = childrenOf(threads, thread.id);
    const subtree = widths.get(thread.id) ?? cards.get(thread.id) ?? 0;
    const card = cards.get(thread.id) ?? subtree;
    nodes.push({
      id: thread.id,
      type: "thread",
      position: { x: left + subtree / 2 - card / 2, y: top },
      draggable: false,
      connectable: false,
      className: "hover:!z-50",
      style: { width: card, overflow: "visible" },
      data: {
        title: thread.title,
        kind: thread.parent_thread_id ? "Side node" : "Center",
        forkSnippet: thread.fork_snippet ?? null,
        sketch: thread.sketch ?? null,
        active: thread.id === activeThreadId,
        hasChildren: kids.length > 0,
        isCenter: thread.parent_thread_id === null,
      },
    });
    const kidsWidth = kids.reduce((sum, kid, index) => sum + (widths.get(kid.id) ?? 0) + (index ? GAP_X : 0), 0);
    let cursor = left + (subtree - kidsWidth) / 2;
    for (const kid of kids) {
      const intoActive = kid.id === activeThreadId;
      edges.push({
        id: `${thread.id}-${kid.id}`,
        source: thread.id,
        target: kid.id,
        type: "smoothstep",
        animated: intoActive && !reducedMotion,
        style: intoActive ? ACTIVE_EDGE_STYLE : EDGE_STYLE,
      });
      place(kid, cursor, top + NODE_H + GAP_Y);
      cursor += (widths.get(kid.id) ?? 0) + GAP_X;
    }
  }

  place(root, 0, 0);
  return { nodes, edges };
}

// Trees that only fit below FIT_FLOOR are not shrunk to fit: they show at
// READABLE_ZOOM and open on the open branch instead. Trees that fit at FIT_FLOOR
// or more are fitted whole, as before. 90% keeps card text easy to read and
// safely above 80% of a small tree's full size.
export const FIT_FLOOR = 0.8;
export const READABLE_ZOOM = 0.9;
// The open branch's card may go below READABLE_ZOOM only if it is wider than the
// panel itself (a very long title on a phone), and never below this.
const MIN_FOCUS_ZOOM = 0.5;
// How far "Fit View" and "Zoom Out" may shrink the tree (React Flow's default, 0.5,
// left a big tree cut off even after Fit View).
const USER_MIN_ZOOM = 0.1;
const FIT_PADDING = 0.25;
// Space kept between the open branch's card and the panel edge, in screen px.
const EDGE_MARGIN = 12;
// A card's rendered height: py-2.5, the kind line, the title and the border.
// Rows are NODE_H apart; the card itself is a little shorter.
const CARD_H = 60;

type Box = { x: number; y: number; width: number; height: number };
type Size = { width: number; height: number };
type ViewportLike = { x: number; y: number; zoom: number };
type LaidOutNode = Pick<Node, "id" | "position" | "style">;
type LaidOutEdge = Pick<Edge, "source" | "target">;

export type ViewPlan = { kind: "fit" } | { kind: "center"; x: number; y: number; zoom: number };

function boxOf(node: LaidOutNode): Box {
  const width = typeof node.style?.width === "number" ? node.style.width : 0;
  return { x: node.position.x, y: node.position.y, width, height: CARD_H };
}

function boundsOf(boxes: Box[]): Box {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The zoom React Flow's fitView({ padding: 0.25, maxZoom: 1 }) would pick. */
export function fitZoom(nodes: LaidOutNode[], pane: Size): number {
  if (nodes.length === 0) return 1;
  const bounds = boundsOf(nodes.map(boxOf));
  const usableWidth = pane.width / (1 + FIT_PADDING);
  const usableHeight = pane.height / (1 + FIT_PADDING);
  return Math.min(usableWidth / Math.max(bounds.width, 1), usableHeight / Math.max(bounds.height, 1), 1);
}

/**
 * How to show the tree in a pane: fit it whole when it fits at a readable size
 * (small trees, as before), otherwise centre the open branch at a readable zoom,
 * with its parent too when both fit.
 */
export function planView(
  nodes: LaidOutNode[],
  edges: LaidOutEdge[],
  activeId: string | null,
  pane: Size,
): ViewPlan {
  if (nodes.length === 0 || fitZoom(nodes, pane) >= FIT_FLOOR) return { kind: "fit" };
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const active = (activeId && byId.get(activeId)) || nodes[0]!;
  const activeBox = boxOf(active);
  const roomX = Math.max(pane.width - EDGE_MARGIN * 2, 1);
  const roomY = Math.max(pane.height - EDGE_MARGIN * 2, 1);
  const zoom = Math.max(
    MIN_FOCUS_ZOOM,
    Math.min(READABLE_ZOOM, roomX / Math.max(activeBox.width, 1), roomY / activeBox.height),
  );
  const parentId = edges.find((edge) => edge.target === active.id)?.source;
  const parent = parentId ? byId.get(parentId) : undefined;
  let focus = activeBox;
  if (parent) {
    const both = boundsOf([activeBox, boxOf(parent)]);
    if (both.width * zoom <= roomX && both.height * zoom <= roomY) focus = both;
  }
  const tree = boundsOf(nodes.map(boxOf));
  const centreOn = tree.height * zoom <= roomY ? tree : focus;
  return {
    kind: "center",
    x: focus.x + focus.width / 2,
    y: centreOn.y + centreOn.height / 2,
    zoom,
  };
}

/** Whether a node's card is fully inside the pane under this viewport. */
export function isNodeInView(node: LaidOutNode, viewport: ViewportLike, pane: Size): boolean {
  const box = boxOf(node);
  const left = box.x * viewport.zoom + viewport.x;
  const top = box.y * viewport.zoom + viewport.y;
  const right = left + box.width * viewport.zoom;
  const bottom = top + box.height * viewport.zoom;
  return left >= 0 && top >= 0 && right <= pane.width && bottom <= pane.height;
}

function handleClass(active: boolean): string {
  return `!h-[5px] !w-[5px] !min-h-0 !min-w-0 !border-0 ${active ? "!bg-accent" : "!bg-muted"}`;
}

const NO_DRAFTS: ReadonlySet<string> = new Set();
// Cards read which branches have drafts from here, not from node data, so a
// change re-renders only the cards: no re-layout, re-measure or re-fit.
const DraftsContext = createContext<ReadonlySet<string>>(NO_DRAFTS);

function ThreadNode({ id, data }: NodeProps<Node<ThreadNodeData>>) {
  const hasDraft = useContext(DraftsContext).has(id);
  const hover = [hasDraft ? "Unsent draft" : null, data.forkSnippet, data.sketch].filter(Boolean).join("\n\n");
  return (
    <div
      title={hover || undefined}
      className={`group relative w-full rounded-2xl border px-3.5 py-2.5 shadow-[var(--shadow)] transition-[border-color,box-shadow] ${
        data.active
          ? "border-accent bg-[color-mix(in_srgb,var(--accent)_10%,var(--panel))] ring-2 ring-accent/30"
          : "border-line bg-panel hover:border-accent/50"
      }`}
    >
      {!data.isCenter && <Handle type="target" position={Position.Top} className={handleClass(data.active)} />}
      {hasDraft && (
        <span
          role="img"
          aria-label="Unsent draft"
          className="draft-dot pointer-events-none absolute -left-1 -top-1 h-2.5 w-2.5 rounded-full bg-accent"
        />
      )}
      {!data.isCenter && (
        <button
          type="button"
          aria-label={`Delete ${data.title}`}
          className="nodrag nopan absolute -top-2.5 right-2 hidden rounded-full border border-line bg-panel px-2.5 py-1 text-xs font-semibold leading-none text-muted shadow-sm transition-colors hover:border-danger/50 hover:text-danger group-hover:block"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            data.onDelete(id);
          }}
        >
          Delete
        </button>
      )}
      <div className={`label whitespace-nowrap ${data.active ? "!text-accent" : ""}`}>{data.kind}</div>
      <div className="whitespace-nowrap text-sm font-semibold text-ink">{data.title}</div>
      {data.forkSnippet && (
        <div className="glass fade-in pointer-events-none absolute left-0 top-full z-20 mt-2 hidden w-[200px] rounded-xl p-2.5 text-xs leading-snug text-muted shadow-lg group-hover:block">
          {data.forkSnippet}
        </div>
      )}
      {data.hasChildren && <Handle type="source" position={Position.Bottom} className={handleClass(data.active)} />}
    </div>
  );
}

const nodeTypes = { thread: ThreadNode };

function Canvas({
  threads,
  activeThreadId,
  onSelect,
  onDelete,
  disabled,
  colorMode,
}: {
  threads: Thread[];
  activeThreadId: string | null;
  onSelect: (threadId: string) => void;
  onDelete: (threadId: string) => void;
  disabled: boolean;
  colorMode: "light" | "dark";
}) {
  const { fitView, setCenter, getViewport } = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();
  const onDeleteRef = useRef(onDelete);
  onDeleteRef.current = onDelete;
  const [fontsReady, setFontsReady] = useState(() => document.fonts?.status === "loaded");
  const reducedMotion = usePrefersReducedMotion();
  const graph = useMemo(
    () => layout(threads, activeThreadId, reducedMotion),
    [threads, activeThreadId, reducedMotion, fontsReady],
  );
  // onDelete stays out of this memo. A new function each render would replace the
  // nodes prop, and React Flow then forgets the measured size of every card.
  const nodes = useMemo(
    () =>
      graph.nodes.map((node) => ({
        ...node,
        data: {
          ...node.data,
          onDelete: (threadId: string) => onDeleteRef.current(threadId),
        },
      })),
    [graph],
  );

  useEffect(() => {
    const ready = document.fonts?.ready;
    if (!ready) return;
    let active = true;
    void ready.then(() => {
      if (active) setFontsReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  const paneWidth = useStore((state) => state.width);
  const paneHeight = useStore((state) => state.height);
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const activeRef = useRef(activeThreadId);
  activeRef.current = activeThreadId;
  const paneRef = useRef({ width: paneWidth, height: paneHeight });
  paneRef.current = { width: paneWidth, height: paneHeight };
  // What the view was last placed for, so a re-render that changes nothing about
  // the open branch (a refetch, a draft dot) leaves a hand pan alone.
  const placedRef = useRef<{ root: string; active: string | null; x: number; y: number; big: boolean } | null>(null);
  // Where the last centring is heading, while it animates: getViewport() would
  // give a point part-way there.
  const targetRef = useRef<{ viewport: ViewportLike; until: number } | null>(null);
  const retryRef = useRef(0);
  const store = useStoreApi();

  useEffect(() => () => cancelAnimationFrame(retryRef.current), []);

  const place = useCallback(
    (paneChanged: boolean, duration: number) => {
      const { nodes: laidOut, edges } = graphRef.current;
      const pane = paneRef.current;
      if (pane.width === 0 || pane.height === 0 || laidOut.length === 0) {
        void fitView({ padding: FIT_PADDING, maxZoom: 1, duration });
        return;
      }
      if (!store.getState().panZoom) {
        // React Flow can't move the view yet: try again next frame.
        cancelAnimationFrame(retryRef.current);
        retryRef.current = requestAnimationFrame(() => place(paneChanged, duration));
        return;
      }
      const plan = planView(laidOut, edges, activeRef.current, pane);
      const active = laidOut.find((node) => node.id === activeRef.current) ?? laidOut[0]!;
      const previous = placedRef.current;
      const current = {
        root: laidOut[0]!.id,
        active: activeRef.current,
        x: active.position.x,
        y: active.position.y,
        big: plan.kind === "center",
      };
      placedRef.current = current;
      if (plan.kind === "fit") {
        targetRef.current = null;
        void fitView({ padding: FIT_PADDING, maxZoom: 1, duration });
        return;
      }
      // React Flow runs a fit at the next card measurement (fonts loading, say),
      // not straight away. Drop any still waiting so it can't undo this view.
      if (store.getState().fitViewQueued) store.setState({ fitViewQueued: false, fitViewOptions: undefined });
      const fresh = !previous || previous.root !== current.root || !previous.big;
      const openBranchMoved =
        !!previous &&
        (previous.active !== current.active || previous.x !== current.x || previous.y !== current.y);
      if (!fresh && !openBranchMoved && !paneChanged) return;
      const target = targetRef.current;
      const now = performance.now();
      const viewport = target && now < target.until ? target.viewport : getViewport();
      if (!fresh && isNodeInView(active, viewport, pane)) return;
      const ms = reducedMotion ? 0 : duration;
      targetRef.current = {
        viewport: { x: pane.width / 2 - plan.x * plan.zoom, y: pane.height / 2 - plan.y * plan.zoom, zoom: plan.zoom },
        until: now + ms + 50,
      };
      void setCenter(plan.x, plan.y, { zoom: plan.zoom, duration: ms });
    },
    [fitView, getViewport, setCenter, reducedMotion, store],
  );

  useEffect(() => {
    // React Flow hides a node until it has measured it, and replaces of the
    // nodes prop clear that measurement. A card whose size did not change never
    // gets another ResizeObserver callback, so the center stays invisible after
    // a fork. Measure here, then place the view once those sizes are stored.
    updateNodeInternals(graph.nodes.map((node) => node.id));
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => place(false, 200));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [graph, place, updateNodeInternals]);

  useEffect(() => {
    if (paneWidth === 0) return;
    const frame = requestAnimationFrame(() => place(true, 0));
    return () => cancelAnimationFrame(frame);
  }, [paneWidth, paneHeight, place]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={graph.edges}
      nodeTypes={nodeTypes}
      colorMode={colorMode}
      fitView
      fitViewOptions={{ padding: FIT_PADDING, maxZoom: 1, minZoom: FIT_FLOOR }}
      // The view never shrinks a tree below READABLE_ZOOM by itself, but "Fit View"
      // and "Zoom Out" can show a big tree whole when you ask.
      minZoom={USER_MIN_ZOOM}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      panOnScroll
      onNodeClick={(_, node) => {
        if (!disabled) onSelect(node.id);
      }}
      proOptions={{ hideAttribution: false }}
    >
      <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--line)" bgColor="transparent" className="opacity-70" />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

export function TreeView(props: {
  threads: Thread[];
  activeThreadId: string | null;
  onSelect: (threadId: string) => void;
  onDelete: (threadId: string) => void;
  disabled: boolean;
  colorMode: "light" | "dark";
  /** Branches with an unsent draft. Pass a new set only when membership changes. */
  draftThreadIds?: ReadonlySet<string>;
}) {
  const { draftThreadIds = NO_DRAFTS, ...canvas } = props;
  return (
    <div className={`h-full ${props.disabled ? "pointer-events-none opacity-60" : ""}`}>
      <DraftsContext.Provider value={draftThreadIds}>
        <ReactFlowProvider>
          <Canvas {...canvas} />
        </ReactFlowProvider>
      </DraftsContext.Provider>
    </div>
  );
}
