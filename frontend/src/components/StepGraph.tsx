import { useEffect, useMemo } from 'react';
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

const NODE_W = 150;
const NODE_H = 46;
const PITCH = NODE_W + 40;
/** Room kept above/below the arcs so their labels are inside the fitted view */
const LABEL_ROOM = 14;

/** seq: step N -> step N+1. artifact: producer -> later step whose args name
 *  the artifact. evidence: step cited in the final answer's evidence_refs ->
 *  final step. retry: failed step -> the step that retried it. */
export type FlowEdgeKind = 'seq' | 'artifact' | 'evidence' | 'retry';

export type FlowEdgeData = {
  kind: FlowEdgeKind;
  /** Arc height in flow units (0 for straight sequence edges). */
  lift: number;
};

export type StepNodeData = { step: TraceStep; index: number };
export type StepNode = Node<StepNodeData, 'step'>;
export type PendingNode = Node<{ index: number }, 'pending'>;
/** Invisible 1x1 nodes at the arcs' top and bottom: fitView only measures
 *  nodes, so without these the arcs and their labels would be clipped. */
export type BoundsNode = Node<Record<string, never>, 'bounds'>;
export type GraphNode = StepNode | PendingNode | BoundsNode;
export type FlowEdge = Edge<FlowEdgeData, 'flow'>;

// Marker colours mirror the theme tokens in index.css (--color-control, --color-beam,
// --color-sig-final, --color-sig-err). React Flow builds marker element ids from
// the colour string, so plain hex values are used here instead of var().
const MARKER_COLOR: Record<FlowEdgeKind, string> = {
  seq: '#526a81',
  artifact: '#5ad7ff',
  evidence: '#c59bff',
  retry: '#ff6a55',
};

/** Arcs over longer spans rise higher, so overlapping arcs and their labels
 *  separate. Capped so very long runs don't get a tall, flat graph. */
function arcLift(kind: FlowEdgeKind, span: number): number {
  const s = Math.min(Math.max(span, 1), 6);
  if (kind === 'artifact') return 26 + 17 * (s - 1);
  if (kind === 'evidence') return 22 + 13 * (s - 1);
  if (kind === 'retry') return 20 + 10 * (s - 1);
  return 0;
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
): { nodes: GraphNode[]; edges: FlowEdge[] } {
  const nodes: GraphNode[] = steps.map((step, index) => ({
    id: step.stepId,
    type: 'step',
    position: { x: index * PITCH, y: 0 },
    data: { step, index },
    width: NODE_W,
    height: NODE_H,
    ariaRole: 'group',
  }));

  const pending = status === 'running';
  if (pending) {
    nodes.push({
      id: '__pending',
      type: 'pending',
      position: { x: steps.length * PITCH, y: 0 },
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
    const vertical = kind === 'artifact' ? 'top' : kind === 'seq' ? '' : 'bottom';
    edges.push({
      id: `${kind}:${source}->${target}`,
      type: 'flow',
      source,
      target,
      sourceHandle: vertical ? `${vertical}-out` : 'right',
      targetHandle: vertical ? `${vertical}-in` : 'left',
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

  // Keep arcs and labels inside the fitted view.
  let up = 0;
  let down = 0;
  for (const e of edges) {
    const reach = (e.data?.lift ?? 0) * 0.75 + (e.label ? LABEL_ROOM : 4);
    if (e.data?.kind === 'artifact') up = Math.max(up, reach);
    else if (e.data?.kind !== 'seq') down = Math.max(down, reach);
  }
  if (up > 0) {
    nodes.push(boundsNode('__bounds_top', -up));
  }
  if (down > 0) {
    nodes.push(boundsNode('__bounds_bottom', NODE_H + down));
  }

  return { nodes, edges };
}

function boundsNode(id: string, y: number): BoundsNode {
  return {
    id,
    type: 'bounds',
    position: { x: 0, y },
    data: {},
    width: 1,
    height: 1,
    domAttributes: { 'aria-hidden': true },
  };
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

/** Invisible anchor points: sequence edges run left -> right, artifact arcs
 *  leave and enter through the top, evidence and retry arcs through the bottom. */
function Handles() {
  return (
    <>
      <Handle type="target" id="left" position={Position.Left} isConnectable={false} className="step-graph-handle" />
      <Handle type="source" id="right" position={Position.Right} isConnectable={false} className="step-graph-handle" />
      <Handle type="source" id="top-out" position={Position.Top} isConnectable={false} className="step-graph-handle" />
      <Handle type="target" id="top-in" position={Position.Top} isConnectable={false} className="step-graph-handle" />
      <Handle type="source" id="bottom-out" position={Position.Bottom} isConnectable={false} className="step-graph-handle" />
      <Handle type="target" id="bottom-in" position={Position.Bottom} isConnectable={false} className="step-graph-handle" />
    </>
  );
}

function StepNodeView({ data }: NodeProps<StepNode>) {
  const { step, index } = data;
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
      <div className="bg-panel">
        <a
          href={`#trace-${step.stepId}`}
          aria-label={stepAriaLabel(step, index)}
          title={`${step.stepId} · ${human}${raw && raw !== human ? ` (${raw})` : ''} · ${statusLabel}`}
          style={{ width: NODE_W, height: NODE_H }}
          className={`nopan pointer-events-auto block border border-t-[3px] px-2 py-1 hover:brightness-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-beam ${look.strip}`}
        >
          <span className="flex items-baseline justify-between gap-2 font-mono text-[11px] font-bold">
            <span>{String(index + 1).padStart(2, '0')}</span>
            <span className="truncate text-[9px] tracking-[0.1em]">{statusLabel}</span>
          </span>
          <span className="block truncate font-mono text-[11px] text-body">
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
        className="blink border border-t-[3px] border-dashed border-dim px-2 py-1"
      >
        <div className="font-mono text-[11px] font-bold text-dim">
          {String(data.index + 1).padStart(2, '0')}
        </div>
        <div className="truncate font-mono text-[11px] text-dim">reasoning</div>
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
    // Leave from the right half of the source and arrive on the left half of
    // the target, so incoming and outgoing arcs on one node don't share a point.
    const dir = kind === 'artifact' ? -1 : 1;
    const lift = (data?.lift ?? 24) * dir;
    const sx = sourceX + NODE_W * 0.22;
    const tx = targetX - NODE_W * 0.22;
    path = `M ${sx} ${sourceY} C ${sx} ${sourceY + lift}, ${tx} ${targetY + lift}, ${tx} ${targetY}`;
    labelX = (sx + tx) / 2;
    labelY = sourceY + lift * 0.75;
  }

  const stroke = animated ? 'var(--color-beam)' : look.stroke;
  return (
    <BaseEdge
      path={path}
      markerEnd={markerEnd}
      interactionWidth={0}
      label={label}
      labelX={labelX}
      labelY={labelY}
      labelStyle={{
        fill: look.stroke,
        fontFamily: 'var(--font-mono)',
        fontSize: 10,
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

const FIT = { padding: 0.06, maxZoom: 1, minZoom: 0.2 };

/** fitView on the <ReactFlow> prop only runs once, so refit whenever a step,
 *  the pending node or a taller arc is added. */
function RefitOnChange({ signature }: { signature: string }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    void fitView({ ...FIT, duration: reduce ? 0 : 250 });
  }, [signature, fitView]);
  return null;
}

interface StepGraphProps {
  steps: TraceStep[];
  status: 'idle' | 'running' | 'completed' | 'failed';
}

export default function StepGraph({ steps, status }: StepGraphProps) {
  // App re-renders every second (UTC clock); only rebuild when the run changes.
  const { nodes, edges } = useMemo(
    () => deriveStepGraph(steps, status),
    [steps, status]
  );
  const signature = nodes
    .map((n) => `${n.id}@${n.position.y}`)
    .join('|');

  return (
    <nav aria-label="Agent flow graph" className="border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-line px-3.5 py-2 text-xs">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <span className="hud-title text-[12px]">Agent Flow</span>
          <span className="text-mute">Click any step to jump to its details</span>
        </div>
        <ul className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-mute">
          <li className="inline-flex items-center gap-1.5">
            <svg width="18" height="8" aria-hidden="true">
              <line x1="0" y1="4" x2="18" y2="4" stroke="#526a81" strokeWidth="1.5" />
            </svg>
            Next step
          </li>
          <li className="inline-flex items-center gap-1.5">
            <svg width="18" height="8" aria-hidden="true">
              <line x1="0" y1="4" x2="18" y2="4" stroke="#5ad7ff" strokeWidth="1.5" />
            </svg>
            Data passed (top)
          </li>
          <li className="inline-flex items-center gap-1.5">
            <svg width="18" height="8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="18"
                y2="4"
                stroke="#ff6a55"
                strokeWidth="1.5"
                strokeDasharray="4 2"
              />
            </svg>
            Retry (bottom)
          </li>
          <li className="inline-flex items-center gap-1.5">
            <svg width="18" height="8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="18"
                y2="4"
                stroke="#c59bff"
                strokeWidth="1.5"
                strokeDasharray="2 2"
              />
            </svg>
            Cited in answer (bottom)
          </li>
        </ul>
      </div>
      <div className="step-graph h-[220px] px-3">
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
          attributionPosition="bottom-right"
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
