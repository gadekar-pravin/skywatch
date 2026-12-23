import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BaseEdge,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type EdgeTypes,
  type Node,
  type NodeProps,
  type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import type { TraceStep } from '../types';
import { stepHumanTitle, stepLook, stepStatusLabel, stepTitle } from './stepLook';

/* ------------------------------------------------------------------ */
/* Pure derivation: steps + run status -> React Flow nodes and edges.  */
/* ------------------------------------------------------------------ */

const NODE_W = 172;
const NODE_H = 46;
/** Steps run top to bottom, one node per row. */
const PITCH = NODE_H + 20;
/** Arcs leave and enter this far from a node's vertical centre, so incoming
 *  and outgoing arcs on one node don't share a point. */
const ARC_OFFSET = NODE_H * 0.2;

/** seq: step N -> step N+1. artifact: producer -> later step whose args name
 *  the artifact. evidence: step cited in the final answer's evidence_refs ->
 *  final step. retry: failed step -> the step that retried it. */
export type FlowEdgeKind = 'seq' | 'artifact' | 'evidence' | 'retry';

export type FlowEdgeData = {
  kind: FlowEdgeKind;
  /** How far the arc bows out sideways, in flow units (0 for straight
   *  sequence edges). */
  lift: number;
  /** Label size in flow units, see graphTextSize. */
  textSize?: number;
};

export type StepNodeData = { step: TraceStep; index: number; active: boolean };
export type StepNode = Node<StepNodeData, 'step'>;
export type PendingNode = Node<{ index: number }, 'pending'>;
/** Invisible 1x1 nodes at the arcs' left and right reach: fitView only
 *  measures nodes, so without these the arcs and their labels would be clipped. */
export type BoundsNode = Node<Record<string, never>, 'bounds'>;
export type GraphNode = StepNode | PendingNode | BoundsNode;
export type FlowEdge = Edge<FlowEdgeData, 'flow'>;

// Marker colours mirror the theme tokens in index.css (--color-control, --color-beam,
// --color-sig-final, --color-sig-err). React Flow builds marker element ids from
// the colour string, so plain hex values are used here instead of var().
const MARKER_COLOR: Record<FlowEdgeKind, string> = {
  seq: '#6d838a',
  artifact: '#5db0e9',
  evidence: '#9a9ee6',
  retry: '#f67b73',
};

/** Arcs over longer spans bow out further, so overlapping arcs and their
 *  labels separate. Capped so very long runs don't get a wide, tiny graph. */
function arcLift(kind: FlowEdgeKind, span: number): number {
  const s = Math.min(Math.max(span, 1), 6);
  if (kind === 'artifact') return 42 + 18 * (s - 1);
  if (kind === 'evidence') return 40 + 11 * (s - 1);
  if (kind === 'retry') return 36 + 8 * (s - 1);
  return 0;
}

/** Half the width of an edge label at its largest (14px mono, see graphTextSize),
 *  plus its background padding. */
function labelHalfWidth(label: string): number {
  return label.length * 4.2 + 5;
}

/** Every string anywhere in a tool-argument value (nested objects/arrays too). */
function collectStrings(value: unknown, out: string[]): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === 'object') {
    Object.values(value).forEach((v) => collectStrings(v, out));
  }
  return out;
}

function stepAriaLabel(s: TraceStep, index: number): string {
  const human = stepHumanTitle(s);
  const raw = stepTitle(s);
  const detail = raw && raw !== human ? ` (${raw})` : '';
  return `Step ${String(index + 1).padStart(2, '0')}: ${human}${detail}, ${stepStatusLabel(s)}`;
}

export function deriveStepGraph(
  steps: TraceStep[],
  status: 'idle' | 'running' | 'completed' | 'failed'
): { nodes: GraphNode[]; edges: FlowEdge[]; size: { w: number; h: number } } {
  const nodes: GraphNode[] = steps.map((step, index) => ({
    id: step.stepId,
    type: 'step',
    position: { x: 0, y: index * PITCH },
    data: { step, index, active: false },
    width: NODE_W,
    height: NODE_H,
    ariaRole: 'group',
  }));

  const pending = status === 'running';
  if (pending) {
    nodes.push({
      id: '__pending',
      type: 'pending',
      position: { x: 0, y: steps.length * PITCH },
      data: { index: steps.length },
      width: NODE_W,
      height: NODE_H,
      domAttributes: { 'aria-hidden': true },
    });
  }

  const edges: FlowEdge[] = [];
  const addEdge = (
    kind: FlowEdgeKind,
    from: number,
    to: number,
    target: string,
    label?: string,
    animated = false
  ) => {
    const source = steps[from].stepId;
    const side = kind === 'artifact' ? 'right' : kind === 'seq' ? '' : 'left';
    edges.push({
      id: `${kind}:${source}->${target}`,
      type: 'flow',
      source,
      target,
      sourceHandle: side ? `${side}-out` : 'bottom',
      targetHandle: side ? `${side}-in` : 'top',
      label,
      animated,
      data: { kind, lift: arcLift(kind, to - from) },
      markerEnd: { type: 'arrowclosed', color: MARKER_COLOR[kind], width: 14, height: 14 },
      zIndex: kind === 'seq' ? 0 : 1,
    });
  };

  // Sequence: each step to the next; while running, the last one points at the
  // pending "reasoning" node and is animated.
  steps.forEach((_, i) => {
    if (i + 1 < steps.length) addEdge('seq', i, i + 1, steps[i + 1].stepId);
    else if (pending) addEdge('seq', i, i + 1, '__pending', undefined, true);
  });

  // Self-correction. The server sets self_corrected on the first success of a
  // tool after an earlier tool_error on that same tool (SPEC.md loop rule 9),
  // so link every ERROR of that tool since its previous success. A format
  // error is followed by the LLM's retried turn, i.e. the next step.
  steps.forEach((s, i) => {
    if (s.kind === 'format_error' && i + 1 < steps.length) {
      addEdge('retry', i, i + 1, steps[i + 1].stepId, 'retry');
    }
    if (!s.selfCorrected) return;
    for (let j = i - 1; j >= 0; j--) {
      const prev = steps[j];
      if (prev.kind !== 'tool' || prev.toolName !== s.toolName) continue;
      if (prev.status === 'ERROR') addEdge('retry', j, i, s.stepId, 'retry');
      else if (prev.status === 'OK' || prev.status === 'SELF-CORRECTED') break;
    }
  });

  // Artifact flow: producer -> each later step whose args name the artifact.
  // One edge per (producer, consumer) pair, labelled with the artifact IDs.
  const producer = new Map<string, number>();
  const stepIndex = new Map<string, number>();
  steps.forEach((s, i) => {
    const used = new Map<number, Set<string>>();
    for (const value of collectStrings(s.args ?? {}, [])) {
      const from = producer.get(value);
      if (from === undefined) continue;
      if (!used.has(from)) used.set(from, new Set());
      used.get(from)!.add(value);
    }
    [...used.keys()]
      .sort((a, b) => a - b)
      .forEach((from) =>
        addEdge('artifact', from, i, s.stepId, [...used.get(from)!].join(', '))
      );
    for (const id of s.artifactIds ?? []) {
      if (!producer.has(id)) producer.set(id, i);
    }
    stepIndex.set(s.stepId, i);
  });

  // Evidence: the final answer cites step IDs (and the backend drops unknown
  // ones). Accept an artifact ID too, mapped to the step that produced it.
  steps.forEach((s, i) => {
    if (s.kind !== 'final' || !s.evidenceRefs) return;
    const sources = new Set<number>();
    for (const ref of s.evidenceRefs) {
      const from = stepIndex.get(ref) ?? producer.get(ref);
      if (from !== undefined && from < i) sources.add(from);
    }
    [...sources]
      .sort((a, b) => a - b)
      .forEach((from) => {
        const made = steps[from].artifactIds ?? [];
        addEdge('evidence', from, i, s.stepId, made.length ? made.join(', ') : undefined);
      });
  });

  // Keep arcs and labels inside the fitted view. An arc's label is centred on
  // its outermost point, 0.75 * lift from the node's side.
  let right = 0;
  let left = 0;
  for (const e of edges) {
    if (e.data?.kind === 'seq') continue;
    const label = typeof e.label === 'string' ? e.label : '';
    const reach = (e.data?.lift ?? 0) * 0.75 + (label ? labelHalfWidth(label) : 4);
    if (e.data?.kind === 'artifact') right = Math.max(right, reach);
    else left = Math.max(left, reach);
  }
  if (right > 0) {
    nodes.push(boundsNode('__bounds_right', NODE_W + right));
  }
  if (left > 0) {
    nodes.push(boundsNode('__bounds_left', -left));
  }

  const rows = steps.length + (pending ? 1 : 0);
  return {
    nodes,
    edges,
    size: { w: left + NODE_W + right, h: Math.max(rows - 1, 0) * PITCH + NODE_H },
  };
}

function boundsNode(id: string, x: number): BoundsNode {
  return {
    id,
    type: 'bounds',
    position: { x, y: 0 },
    data: {},
    width: 1,
    height: 1,
    domAttributes: { 'aria-hidden': true },
  };
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

/** Invisible anchor points: sequence edges run top -> bottom, artifact arcs
 *  leave and enter on the right, evidence and retry arcs on the left. */
function Handles() {
  return (
    <>
      <Handle type="target" id="top" position={Position.Top} isConnectable={false} className="step-graph-handle" />
      <Handle type="source" id="bottom" position={Position.Bottom} isConnectable={false} className="step-graph-handle" />
      <Handle type="source" id="right-out" position={Position.Right} isConnectable={false} className="step-graph-handle" />
      <Handle type="target" id="right-in" position={Position.Right} isConnectable={false} className="step-graph-handle" />
      <Handle type="source" id="left-out" position={Position.Left} isConnectable={false} className="step-graph-handle" />
      <Handle type="target" id="left-in" position={Position.Left} isConnectable={false} className="step-graph-handle" />
    </>
  );
}

function StepNodeView({ data }: NodeProps<StepNode>) {
  const { step, index, active } = data;
  const look = stepLook(step);
  const human = stepHumanTitle(step);
  const raw = stepTitle(step);
  const statusLabel = stepStatusLabel(step);
  return (
    <>
      <Handles />
      {/* A real link, like the strip chips: Tab reaches it, Enter or a click
          scrolls the step card into view. `nopan` stops a click from panning. */}
      {/* Opaque panel behind the translucent status tint, so arcs never show through */}
      {/* `active`: this step's card is the one in view in the trace beside. */}
      <div className={`bg-panel ${active ? 'outline-2 outline-offset-2 outline-beam' : ''}`}>
        <a
          href={`#trace-${step.stepId}`}
          aria-label={stepAriaLabel(step, index)}
          aria-current={active ? 'step' : undefined}
          title={`${step.stepId} · ${human}${raw && raw !== human ? ` (${raw})` : ''} · ${statusLabel}`}
          style={{ width: NODE_W, height: NODE_H }}
          className={`nopan pointer-events-auto block border border-t-[3px] px-2 py-1 hover:brightness-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-beam text-[length:var(--graph-text)] leading-[1.2] ${look.strip}`}
        >
          <span className="flex items-baseline justify-between gap-2 font-mono font-bold">
            <span>{String(index + 1).padStart(2, '0')}</span>
            <span className="truncate">{statusLabel}</span>
          </span>
          <span className="block truncate font-mono text-body">
            {human}
          </span>
        </a>
      </div>
    </>
  );
}

function PendingNodeView({ data }: NodeProps<PendingNode>) {
  return (
    <>
      <Handles />
      <div
        style={{ width: NODE_W, height: NODE_H }}
        className="blink border border-t-[3px] border-dashed border-dim px-2 py-1 font-mono text-[length:var(--graph-text)] leading-[1.2] text-dim"
      >
        <div className="font-bold">
          {String(data.index + 1).padStart(2, '0')}
        </div>
        <div className="truncate">reasoning</div>
      </div>
    </>
  );
}

function BoundsNodeView() {
  return <div style={{ width: 1, height: 1 }} />;
}

const EDGE_LOOK: Record<FlowEdgeKind, { stroke: string; width: number; dash?: string; opacity: number }> = {
  seq: { stroke: 'var(--color-control)', width: 1.5, opacity: 1 },
  artifact: { stroke: 'var(--color-beam)', width: 1.25, opacity: 0.85 },
  evidence: { stroke: 'var(--color-sig-final)', width: 1, dash: '2 3', opacity: 0.6 },
  retry: { stroke: 'var(--color-sig-err)', width: 1.5, dash: '5 3', opacity: 0.95 },
};

function FlowEdgeView({
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
  label,
  animated,
  markerEnd,
}: EdgeProps<FlowEdge>) {
  const kind = data?.kind ?? 'seq';
  const look = EDGE_LOOK[kind];
  let path: string;
  let labelX = (sourceX + targetX) / 2;
  let labelY = (sourceY + targetY) / 2;

  if (kind === 'seq') {
    path = `M ${sourceX} ${sourceY} L ${targetX} ${targetY}`;
  } else {
    // Leave from the lower half of the source's side and arrive on the upper
    // half of the target's, so incoming and outgoing arcs don't share a point.
    const dir = kind === 'artifact' ? 1 : -1;
    const lift = (data?.lift ?? 36) * dir;
    const sy = sourceY + ARC_OFFSET;
    const ty = targetY - ARC_OFFSET;
    path = `M ${sourceX} ${sy} C ${sourceX + lift} ${sy}, ${targetX + lift} ${ty}, ${targetX} ${ty}`;
    labelX = sourceX + lift * 0.75;
    labelY = (sy + ty) / 2;
  }

  const stroke = animated ? 'var(--color-beam)' : look.stroke;
  return (
    <BaseEdge
      // React Flow measures a label only once, so remount when its size changes
      key={data?.textSize}
      path={path}
      markerEnd={markerEnd}
      interactionWidth={0}
      label={label}
      labelX={labelX}
      labelY={labelY}
      labelStyle={{
        fill: look.stroke,
        fontFamily: 'var(--font-mono)',
        fontSize: data?.textSize,
        fontWeight: 500,
      }}
      labelShowBg
      labelBgStyle={{ fill: 'var(--color-panel)', stroke: look.stroke, strokeOpacity: 0.5 }}
      labelBgPadding={[4, 2]}
      labelBgBorderRadius={0}
      style={{
        stroke,
        strokeWidth: look.width,
        strokeDasharray: animated ? undefined : look.dash,
        opacity: look.opacity,
      }}
    />
  );
}

const nodeTypes: NodeTypes = {
  step: StepNodeView,
  pending: PendingNodeView,
  bounds: BoundsNodeView,
};

const edgeTypes: EdgeTypes = { flow: FlowEdgeView };

const FIT = { padding: 0.03, maxZoom: 1, minZoom: 0.2 };
// Hide the "React Flow" corner link over the graph
const PRO_OPTIONS = { hideAttribution: true };

/** fitView on the <ReactFlow> prop only runs once, so refit whenever a step,
 *  the pending node or a wider arc is added, or the pane is resized. */
function RefitOnChange({ signature }: { signature: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Next frame: React Flow picks up a new pane size from its own observer.
    const id = window.requestAnimationFrame(() => {
      void fitView({ ...FIT, duration: reduce ? 0 : 250 });
    });
    return () => window.cancelAnimationFrame(id);
  }, [signature, fitView]);
  return null;
}

/** The step being read: the last step card whose top has crossed a reading
 *  line just below the sticky header (the first step before any has). The line
 *  sits high enough that a card jumped to from the graph counts as read.
 *  Checked on scroll, so a fast scroll can't skip a card. */
function useStepInView(stepIds: string[]): string | null {
  const [inView, setInView] = useState<string | null>(null);
  const key = stepIds.join('|');
  useEffect(() => {
    const ids = key ? key.split('|') : [];
    // A dozen rect reads per scroll event is cheap, so no frame throttling.
    const check = () => {
      const header =
        parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')) || 0;
      const line = header + Math.min(160, (window.innerHeight - header) * 0.3);
      let current = ids[0] ?? null;
      for (const id of ids) {
        const el = document.getElementById(`trace-${id}`);
        if (el && el.getBoundingClientRect().top <= line) current = id;
      }
      setInView(current);
    };
    check();
    window.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      window.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, [key]);
  // A step from an earlier run can't be in view in this one.
  return inView && stepIds.includes(inView) ? inView : null;
}

/** Node and label text in flow units. fitView shrinks the whole graph to fit the
 *  pane, so undo that to keep the text at 11px on screen. Capped at the largest
 *  size a node has room for. */
function graphTextSize(size: { w: number; h: number }, pane: { w: number; h: number }): number {
  if (!pane.w || !pane.h) return 11;
  const pad = 1 + FIT.padding;
  const zoom = Math.min(FIT.maxZoom, pane.w / (size.w * pad), pane.h / (size.h * pad));
  return Math.min(14, Math.round((11 / zoom) * 2) / 2);
}

/** The pane's height: the graph's own height at the zoom its width allows
 *  (never above 1), so short runs don't leave an empty pane. The column caps it
 *  to the viewport, and fitView zooms out further if it has to. */
function paneHeight(size: { w: number; h: number }, paneWidth: number): number {
  const pad = 1 + 2 * FIT.padding;
  const zoom = paneWidth > 0 ? Math.min(FIT.maxZoom, paneWidth / (size.w * pad)) : FIT.maxZoom;
  return Math.max(160, Math.ceil(size.h * pad * zoom) + 40);
}

interface StepGraphProps {
  steps: TraceStep[];
  status: 'idle' | 'running' | 'completed' | 'failed';
}

export default function StepGraph({ steps, status }: StepGraphProps) {
  // App re-renders every second (UTC clock); only rebuild when the run changes.
  const graph = useMemo(() => deriveStepGraph(steps, status), [steps, status]);
  const stepIds = useMemo(() => steps.map((s) => s.stepId), [steps]);
  const inView = useStepInView(stepIds);
  const nodes = useMemo(
    () =>
      graph.nodes.map((n) =>
        n.type === 'step' && n.id === inView ? { ...n, data: { ...n.data, active: true } } : n
      ),
    [graph.nodes, inView]
  );

  const paneRef = useRef<HTMLDivElement | null>(null);
  const [pane, setPane] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setPane((p) =>
        p.w === Math.round(width) && p.h === Math.round(height)
          ? p
          : { w: Math.round(width), h: Math.round(height) }
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const textSize = graphTextSize(graph.size, pane);
  const edges = useMemo(
    () => graph.edges.map((e) => (e.data ? { ...e, data: { ...e.data, textSize } } : e)),
    [graph.edges, textSize]
  );

  const signature =
    graph.nodes.map((n) => `${n.id}@${n.position.x},${n.position.y}`).join('|') +
    `#${pane.w}x${pane.h}`;

  return (
    <nav aria-label="Agent flow graph" className="hud flex min-h-0 flex-col border-beam/40">
      <div className="space-y-1.5 border-b border-line px-3.5 py-2 text-xs">
        <div>
          <span className="hud-title">Agent flow</span>
          <p className="mt-0.5 text-mute">
            Click a step to jump to its details. The step you are reading is outlined.
          </p>
        </div>
        <ul className="grid grid-cols-2 gap-x-3 gap-y-1 text-2xs text-mute">
          <li className="inline-flex items-center gap-1.5">
            <svg width="18" height="8" aria-hidden="true">
              <line x1="0" y1="4" x2="18" y2="4" stroke="#6d838a" strokeWidth="1.5" />
            </svg>
            Next step
          </li>
          <li className="inline-flex items-center gap-1.5">
            <svg width="18" height="8" aria-hidden="true">
              <line x1="0" y1="4" x2="18" y2="4" stroke="#5db0e9" strokeWidth="1.5" />
            </svg>
            Data passed (right)
          </li>
          <li className="inline-flex items-center gap-1.5">
            <svg width="18" height="8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="18"
                y2="4"
                stroke="#f67b73"
                strokeWidth="1.5"
                strokeDasharray="4 2"
              />
            </svg>
            Retry (left)
          </li>
          <li className="inline-flex items-center gap-1.5">
            <svg width="18" height="8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="18"
                y2="4"
                stroke="#9a9ee6"
                strokeWidth="1.5"
                strokeDasharray="2 2"
              />
            </svg>
            Cited in answer (left)
          </li>
        </ul>
      </div>
      <div
        ref={paneRef}
        style={{ height: paneHeight(graph.size, pane.w), ['--graph-text' as string]: `${textSize}px` }}
        className="step-graph min-h-0 shrink px-1.5"
      >
        <ReactFlow<GraphNode, FlowEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={FIT}
          minZoom={0.2}
          maxZoom={2}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          disableKeyboardA11y
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          proOptions={PRO_OPTIONS}
        >
          <Controls
            showInteractive={false}
            fitViewOptions={FIT}
            orientation="horizontal"
            position="bottom-left"
            aria-label="Graph zoom controls"
          />
          <RefitOnChange signature={signature} />
        </ReactFlow>
      </div>
    </nav>
  );
}
