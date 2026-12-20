import type {
  BareLlmResult,
  LlmCall,
  LocationArtifact,
  PassesArtifact,
  ScoreArtifact,
  SseEnvelope,
  TleArtifact,
  TraceStep,
  WeatherArtifact,
} from '../types';

export interface RunState {
  mode: 'idle' | 'live' | 'replay';
  runId: string | null;
  prompt: string;
  model: string;
  utcNow: string | null;
  compareBareLlm: boolean;
  status: 'idle' | 'running' | 'completed' | 'failed';
  iteration: number;
  maxIterations: number;
  steps: TraceStep[];
  location: LocationArtifact | null;
  tle: TleArtifact | null;
  passesById: Record<string, PassesArtifact>;
  weatherByPassId: Record<string, WeatherArtifact>;
  scoreByPassId: Record<string, ScoreArtifact>;
  scoreStepByPassId: Record<string, string>;
  passes: PassesArtifact | null;
  weather: WeatherArtifact | null;
  score: ScoreArtifact | null;
  scoreStepId: string | null;
  selectedPassId: string | null;
  bareResult: BareLlmResult | null;
  llmCalls: LlmCall[];
  totalMs: number | null;
  selfCorrections: number;
  errorMessage: string | null;
}

export const INITIAL_RUN_STATE: RunState = {
  mode: 'idle',
  runId: null,
  prompt: '',
  model: '',
  utcNow: null,
  compareBareLlm: false,
  status: 'idle',
  iteration: 0,
  maxIterations: 12,
  steps: [],
  location: null,
  tle: null,
  passesById: {},
  weatherByPassId: {},
  scoreByPassId: {},
  scoreStepByPassId: {},
  passes: null,
  weather: null,
  score: null,
  scoreStepId: null,
  selectedPassId: null,
  bareResult: null,
  llmCalls: [],
  totalMs: null,
  selfCorrections: 0,
  errorMessage: null,
};

export type RunAction =
  | { type: 'RESET'; mode: 'idle' | 'live' | 'replay'; runId: string | null }
  | { type: 'SSE_EVENT'; event: SseEnvelope }
  | { type: 'SELECT_PASS'; passId: string }
  | { type: 'STREAM_ERROR'; message: string }
  | { type: 'REPLAY_FINISHED' };

function upsertStep(
  steps: TraceStep[],
  stepId: string,
  patch: Partial<TraceStep> & { kind?: TraceStep['kind'] }
): TraceStep[] {
  const idx = steps.findIndex((s) => s.stepId === stepId);
  if (idx === -1) {
    return [
      ...steps,
      {
        stepId,
        kind: patch.kind ?? 'tool',
        status: patch.status ?? 'RUNNING',
        ...patch,
      },
    ];
  }
  const copy = [...steps];
  copy[idx] = { ...copy[idx], ...patch };
  return copy;
}

export function runReducer(state: RunState, action: RunAction): RunState {
  if (action.type === 'RESET') {
    return {
      ...INITIAL_RUN_STATE,
      mode: action.mode,
      runId: action.runId,
      status: action.mode === 'idle' ? 'idle' : 'running',
    };
  }

  if (action.type === 'SELECT_PASS') {
    return { ...state, selectedPassId: action.passId };
  }

  if (action.type === 'STREAM_ERROR') {
    if (state.status === 'completed' || state.status === 'failed') return state;
    return { ...state, status: 'failed', errorMessage: action.message };
  }

  if (action.type === 'REPLAY_FINISHED') {
    if (state.mode === 'replay' && state.status === 'running') {
      return { ...state, status: 'completed' };
    }
    return state;
  }

  const ev = action.event;
  if (state.runId !== null && ev.run_id && ev.run_id !== state.runId) {
    return state;
  }
  const p = ev.payload;

  switch (ev.type) {
    case 'run_started':
      return {
        ...state,
        runId: ev.run_id,
        prompt: String(p.prompt ?? ''),
        model: String(p.model ?? ''),
        utcNow: typeof p.utc_now === 'string' ? p.utc_now : null,
        compareBareLlm: Boolean(p.compare_bare_llm),
        status: 'running',
        errorMessage: null,
      };

    case 'iteration_started':
      return {
        ...state,
        iteration: Number(p.iteration ?? state.iteration),
        maxIterations: Number(p.max_iterations ?? state.maxIterations),
      };

    case 'thought': {
      const stepId = String(p.step_id ?? ev.step_id ?? `step_${state.steps.length + 1}`);
      return {
        ...state,
        steps: upsertStep(state.steps, stepId, {
          iteration: typeof p.iteration === 'number' ? p.iteration : undefined,
          thought: String(p.thought ?? ''),
          thoughtSummary:
            typeof p.thought_summary === 'string' && p.thought_summary
              ? p.thought_summary
              : undefined,
        }),
      };
    }

    case 'format_error': {
      const iter = Number(p.iteration ?? state.iteration);
      const stepId = `format_error_${iter}_${ev.seq}`;
      return {
        ...state,
        steps: upsertStep(state.steps, stepId, {
          kind: 'format_error',
          iteration: iter,
          status: 'FORMAT_ERROR',
          summary: String(p.reason ?? 'Malformed JSON envelope'),
        }),
      };
    }

    case 'tool_call': {
      const stepId = String(p.step_id ?? ev.step_id ?? '');
      return {
        ...state,
        steps: upsertStep(state.steps, stepId, {
          kind: 'tool',
          iteration: typeof p.iteration === 'number' ? p.iteration : undefined,
          toolName: String(p.tool_name ?? ''),
          args: (p.args as Record<string, unknown>) ?? {},
          status: 'RUNNING',
        }),
      };
    }

    case 'tool_result': {
      const stepId = String(p.step_id ?? ev.step_id ?? '');
      const selfCorrected = Boolean(p.self_corrected);
      return {
        ...state,
        selfCorrections: state.selfCorrections + (selfCorrected ? 1 : 0),
        steps: upsertStep(state.steps, stepId, {
          kind: 'tool',
          toolName: String(p.tool_name ?? ''),
          status: selfCorrected ? 'SELF-CORRECTED' : 'OK',
          summary: String(p.summary ?? ''),
          observation: p.observation,
          latencyMs: typeof p.latency_ms === 'number' ? p.latency_ms : undefined,
          selfCorrected,
          artifactIds: Array.isArray(p.artifact_ids)
            ? (p.artifact_ids as string[])
            : [],
        }),
      };
    }

    case 'tool_error': {
      const stepId = String(p.step_id ?? ev.step_id ?? '');
      return {
        ...state,
        steps: upsertStep(state.steps, stepId, {
          kind: 'tool',
          toolName: String(p.tool_name ?? ''),
          status: 'ERROR',
          summary: String(p.summary ?? ''),
          observation: p.observation,
          latencyMs: typeof p.latency_ms === 'number' ? p.latency_ms : undefined,
          selfCorrected: false,
        }),
      };
    }

    case 'artifact_update': {
      const kind = String(p.kind ?? '');
      const payload = p.payload as Record<string, unknown>;
      if (kind === 'location') {
        return { ...state, location: payload as unknown as LocationArtifact };
      }
      if (kind === 'tle') {
        return { ...state, tle: payload as unknown as TleArtifact };
      }
      if (kind === 'passes') {
        const passesArt = payload as unknown as PassesArtifact;
        const pid = passesArt.pass_artifact_id;
        const nextPassesById = { ...state.passesById, [pid]: passesArt };
        const matchedWeather = state.weatherByPassId[pid] ?? null;
        const matchedScore = state.scoreByPassId[pid] ?? null;
        const matchedScoreStep = state.scoreStepByPassId[pid] ?? null;
        const firstId =
          matchedScore?.ranked[0]?.pass_id ?? passesArt.passes[0]?.pass_id ?? null;
        return {
          ...state,
          passesById: nextPassesById,
          passes: passesArt,
          weather: matchedWeather,
          score: matchedScore,
          scoreStepId: matchedScoreStep,
          selectedPassId: firstId,
        };
      }
      if (kind === 'weather') {
        const wxArt = payload as unknown as WeatherArtifact;
        const pid = wxArt.pass_artifact_id;
        const nextWeatherByPassId = { ...state.weatherByPassId, [pid]: wxArt };
        const isActive = state.passes?.pass_artifact_id === pid;
        return {
          ...state,
          weatherByPassId: nextWeatherByPassId,
          weather: isActive ? wxArt : state.weather,
        };
      }
      if (kind === 'score') {
        const scoreArt = payload as unknown as ScoreArtifact;
        const pid = scoreArt.pass_artifact_id;
        const nextScoreByPassId = { ...state.scoreByPassId, [pid]: scoreArt };
        const nextStepByPassId = ev.step_id
          ? { ...state.scoreStepByPassId, [pid]: ev.step_id }
          : state.scoreStepByPassId;
        const targetPasses = state.passesById[pid] ?? state.passes;
        const targetWeather = state.weatherByPassId[pid] ?? (targetPasses?.pass_artifact_id === pid ? state.weather : null);
        const bestId =
          scoreArt.ranked[0]?.pass_id ??
          targetPasses?.passes[0]?.pass_id ??
          state.selectedPassId;
        return {
          ...state,
          scoreByPassId: nextScoreByPassId,
          scoreStepByPassId: nextStepByPassId,
          passes: targetPasses,
          weather: targetWeather,
          score: scoreArt,
          scoreStepId: ev.step_id ?? nextStepByPassId[pid] ?? null,
          selectedPassId: bestId,
        };
      }
      return state;
    }

    case 'bare_llm_result':
      return {
        ...state,
        bareResult: {
          status: p.status === 'ok' ? 'ok' : 'error',
          text: String(p.text ?? ''),
          latency_ms: Number(p.latency_ms ?? 0),
          error: typeof p.error === 'string' ? p.error : undefined,
        },
      };

    case 'llm_request': {
      const callId = String(p.call_id ?? `llm_seq_${ev.seq}`);
      const call: LlmCall = {
        callId,
        call: p.call === 'bare' ? 'bare' : 'agent',
        iteration: typeof p.iteration === 'number' ? p.iteration : undefined,
        model: String(p.model ?? state.model),
        systemInstruction:
          typeof p.system_instruction === 'string' ? p.system_instruction : undefined,
        newMessages: Array.isArray(p.new_messages)
          ? (p.new_messages as Array<Record<string, unknown>>).map((m) => ({
              role: String(m.role ?? ''),
              text: String(m.text ?? ''),
            }))
          : [],
        messageCount: Number(p.message_count ?? 0),
      };
      const rest = state.llmCalls.filter((c) => c.callId !== callId);
      return { ...state, llmCalls: [...rest, call] };
    }

    case 'llm_response': {
      const callId = String(p.call_id ?? '');
      const idx = state.llmCalls.findIndex((c) => c.callId === callId);
      if (idx === -1) return state;
      const usage =
        p.usage && typeof p.usage === 'object'
          ? (p.usage as NonNullable<LlmCall['response']>['usage'])
          : undefined;
      const llmCalls = [...state.llmCalls];
      llmCalls[idx] = {
        ...llmCalls[idx],
        response: {
          status: p.status === 'error' ? 'error' : 'ok',
          text: String(p.text ?? ''),
          thoughtSummary:
            typeof p.thought_summary === 'string' && p.thought_summary
              ? p.thought_summary
              : undefined,
          latencyMs: typeof p.latency_ms === 'number' ? p.latency_ms : undefined,
          usage,
          error: typeof p.error === 'string' ? p.error : undefined,
        },
      };
      return { ...state, llmCalls };
    }

    case 'final_answer': {
      const stepId = String(p.step_id ?? ev.step_id ?? `step_${state.steps.length + 1}`);
      return {
        ...state,
        steps: upsertStep(state.steps, stepId, {
          kind: 'final',
          status: 'FINAL',
          answer: String(p.answer ?? ''),
          evidenceRefs: Array.isArray(p.evidence_refs)
            ? (p.evidence_refs as string[])
            : [],
          droppedRefs: Array.isArray(p.dropped_refs)
            ? (p.dropped_refs as string[])
            : [],
        }),
      };
    }

    case 'run_completed':
      return {
        ...state,
        status: 'completed',
        totalMs: typeof p.total_ms === 'number' ? p.total_ms : state.totalMs,
        selfCorrections:
          typeof p.self_corrections === 'number'
            ? p.self_corrections
            : state.selfCorrections,
      };

    case 'run_failed':
      return {
        ...state,
        status: 'failed',
        errorMessage: String(p.message ?? p.code ?? 'Run failed.'),
      };

    default:
      return state;
  }
}
