/**
 * Fast deterministic Monte Carlo crafting pipeline simulator.
 * Models multi-stage PoE 2 crafting pipelines with geometric retries, branch-on-fail restarts,
 * and Omen-protected recovery loops to produce accurate Mean, P50 (Median), P90 (Unlucky),
 * Brick %, and per-consumable expected + P90 shopping quantities.
 */

export interface SimConsumableCost {
  id: string;
  qtyPerAttempt: number;
  unitPriceDiv: number;
}

export interface SimStage {
  /** Probability of advancing from this stage on a single attempt (clamped to [0.0005, 1]). */
  successProb: number;
  /** Consumables spent on EACH attempt of this stage. */
  attemptCosts: SimConsumableCost[];
  /**
   * What happens on a failed attempt:
   * - 'retry': stay on this stage and retry (e.g. Chaos spam, Transmute/Aug on fresh base, Omen of Light + Bone retry)
   * - 'reset_to_stage': item bricks / loses prior progress and must restart from stage index `resetStageIndex`
   */
  onFail: 'retry' | 'reset_to_stage';
  resetStageIndex?: number;
  /** Extra consumables paid ONLY when an attempt fails before retrying (e.g. Omen of Light + Annul to clean a failed desecrate!). */
  failRecoveryCosts?: SimConsumableCost[];
  /** Optional extra probability that a failed recovery itself bricks and resets to resetStageIndex (e.g. 50% Annul miss). */
  recoveryBrickProb?: number;
}

export interface SimResult {
  trials: number;
  meanCostDiv: number;
  medianCostDiv: number;
  p90CostDiv: number;
  meanAttempts: number;
  brickRatePct: number;
  consumableStats: Record<string, { meanQty: number; p90Qty: number }>;
}

/** Fast deterministic PRNG (Mulberry32) so strategy comparisons stay stable across clicks. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

export function runPipelineSimulation(
  stages: SimStage[],
  trials = 3000,
  seed = 1337,
): SimResult {
  if (stages.length === 0) {
    return {
      trials,
      meanCostDiv: 0,
      medianCostDiv: 0,
      p90CostDiv: 0,
      meanAttempts: 0,
      brickRatePct: 0,
      consumableStats: {},
    };
  }

  const rand = mulberry32(seed);
  const clampedTrials = Math.max(200, Math.min(10_000, Math.floor(trials)));
  const maxStepsPerTrial = 4000;

  const trialCosts = new Array<number>(clampedTrials);
  const consumableIds = new Set<string>();
  for (const st of stages) {
    for (const c of st.attemptCosts) consumableIds.add(c.id);
    for (const c of st.failRecoveryCosts ?? []) consumableIds.add(c.id);
  }
  const perTrialQty: Record<string, number[]> = {};
  for (const id of consumableIds) perTrialQty[id] = new Array<number>(clampedTrials).fill(0);

  let totalAttempts = 0;
  let trialsWithBrick = 0;

  for (let t = 0; t < clampedTrials; t++) {
    let stageIdx = 0;
    let cost = 0;
    let attempts = 0;
    let brickedThisTrial = false;

    while (stageIdx < stages.length && attempts < maxStepsPerTrial) {
      const st = stages[stageIdx];
      attempts++;

      for (const c of st.attemptCosts) {
        cost += c.qtyPerAttempt * c.unitPriceDiv;
        perTrialQty[c.id][t] += c.qtyPerAttempt;
      }

      const p = Math.min(1, Math.max(0.0005, st.successProb));
      if (rand() < p) {
        stageIdx++;
      } else {
        if (st.failRecoveryCosts && st.failRecoveryCosts.length > 0) {
          for (const c of st.failRecoveryCosts) {
            cost += c.qtyPerAttempt * c.unitPriceDiv;
            perTrialQty[c.id][t] += c.qtyPerAttempt;
          }
        }
        if (st.onFail === 'reset_to_stage') {
          brickedThisTrial = true;
          stageIdx = Math.max(0, Math.min(stageIdx, st.resetStageIndex ?? 0));
        } else if (st.recoveryBrickProb && st.recoveryBrickProb > 0 && rand() < st.recoveryBrickProb) {
          brickedThisTrial = true;
          stageIdx = Math.max(0, Math.min(stageIdx, st.resetStageIndex ?? 0));
        }
      }
    }

    // If an ultra-low-probability craft hit the safety step cap, scale remaining expectation analytically
    if (stageIdx < stages.length) {
      let remExpected = 0;
      for (let k = stageIdx; k < stages.length; k++) {
        const st = stages[k];
        const p = Math.min(1, Math.max(0.0005, st.successProb));
        const stepCost = st.attemptCosts.reduce((s, c) => s + c.qtyPerAttempt * c.unitPriceDiv, 0);
        remExpected += stepCost / p;
      }
      cost += remExpected;
    }

    trialCosts[t] = cost;
    totalAttempts += attempts;
    if (brickedThisTrial) trialsWithBrick++;
  }

  trialCosts.sort((a, b) => a - b);
  const sumCost = trialCosts.reduce((s, v) => s + v, 0);

  const consumableStats: Record<string, { meanQty: number; p90Qty: number }> = {};
  for (const [id, arr] of Object.entries(perTrialQty)) {
    const sum = arr.reduce((s, v) => s + v, 0);
    arr.sort((a, b) => a - b);
    consumableStats[id] = {
      meanQty: sum / clampedTrials,
      p90Qty: percentile(arr, 0.9),
    };
  }

  return {
    trials: clampedTrials,
    meanCostDiv: sumCost / clampedTrials,
    medianCostDiv: percentile(trialCosts, 0.5),
    p90CostDiv: percentile(trialCosts, 0.9),
    meanAttempts: totalAttempts / clampedTrials,
    brickRatePct: (trialsWithBrick / clampedTrials) * 100,
    consumableStats,
  };
}
