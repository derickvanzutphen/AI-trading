/**
 * The risk manager. It sits between every strategy and the broker, and it can only make
 * positions smaller.
 */

export interface Limits {
  /** Largest share of the account in one position, and the most that all positions together may tie up. */
  single: number;
  gross: number;
  /** Go to cash for the rest of the day after losing this much since its start. */
  dailyLoss: number;
  /** Close everything and stop for good at this drawdown. */
  stop: number;
  /** Shrink positions between two drawdowns, down to `floor` of their size. Null for never. */
  brake: { from: number; to: number; floor: number } | null;
}

export interface RiskState {
  day: string;
  dayStart: number;
  peak: number;
  /** The day on which the daily loss limit was hit, if it is still in force. */
  benched: string | null;
  stopped: boolean;
}

export interface Ruling {
  state: RiskState;
  /** Multiplier for every target weight. Zero means close everything. */
  size: number;
  drawdown: number;
  dayReturn: number;
  /** What changed since the last check, in plain words. */
  events: string[];
}

export const opening = (day: string, equity: number): RiskState => ({
  day, dayStart: equity, peak: equity, benched: null, stopped: false,
});

export function assess(before: RiskState, day: string, equity: number, limits: Limits): Ruling {
  const state = { ...before };
  const events: string[] = [];
  if (state.day !== day) {
    state.day = day;
    state.dayStart = equity;
    if (state.benched) {
      state.benched = null;
      events.push("New day: trading resumes after the daily loss limit");
    }
  }
  state.peak = Math.max(state.peak, equity);
  const drawdown = equity / state.peak - 1;
  const dayReturn = equity / state.dayStart - 1;

  if (!state.stopped && drawdown <= -limits.stop) {
    state.stopped = true;
    events.push(`Hard stop: down ${percent(drawdown)} from the peak, everything is being sold`);
  }
  if (!state.stopped && !state.benched && dayReturn <= -limits.dailyLoss) {
    state.benched = day;
    events.push(`Daily loss limit: down ${percent(dayReturn)} today, in cash until tomorrow`);
  }
  const size = state.stopped || state.benched ? 0 : slowdown(-drawdown, limits.brake);
  return { state, size, drawdown, dayReturn, events };
}

function slowdown(fall: number, brake: Limits["brake"]): number {
  if (!brake) return 1;
  const depth = Math.min(1, Math.max(0, (fall - brake.from) / (brake.to - brake.from)));
  return 1 - depth * (1 - brake.floor);
}

const percent = (x: number): string => `${Math.abs(100 * x).toFixed(1)}%`;

/**
 * Apply the size multiplier and the position limits to a set of target weights. Room is handed out
 * by `turn`, lowest first, so a later symbol can never force an earlier one out. `margin` is how much
 * of its size a position ties up.
 */
export function constrain(
  targets: ReadonlyMap<string, number>, size: number, limits: Limits,
  turn: (symbol: string) => number = () => 0, margin: (symbol: string) => number = () => 1,
): Map<string, number> {
  const out = new Map<string, number>();
  let room = limits.gross * size;
  for (const now of [...new Set([...targets.keys()].map(turn))].sort()) {
    const group = [...targets].filter(([s]) => turn(s) === now)
      .map(([s, w]) => [s, Math.min(limits.single, Math.max(0, w)) * size] as const);
    const wanted = group.reduce((sum, [s, w]) => sum + w * margin(s), 0);
    const scale = wanted > room ? room / wanted : 1;
    for (const [s, w] of group) out.set(s, w * scale);
    room -= wanted * scale;
  }
  return out;
}
