// Round scoring, ported from the user's reference counter app (hilo-counter).

export interface RoundComputation {
  /** Points per player after the ender multiplier. */
  eff: number[];
  /** True when the round ender was doubled. */
  doubled: boolean;
  /** Reference reason for the ender's multiplier decision. */
  reason: string;
}

export const REASON_NOT_LOWEST = 'nicht die niedrigste Summe';
export const REASON_TIED_LOWEST = 'Gleichstand bei der niedrigsten Summe';
export const REASON_SOLE_LOWEST = 'allein die niedrigste Summe';
export const REASON_NEGATIVE = 'negatives Ergebnis';

/**
 * Round scoring:
 * - The ender doubles their sum unless they are the only player with the
 *   lowest sum, or their sum is negative.
 * - A tie for the lowest sum still doubles the ender's sum.
 */
export function computeRound(raw: number[], ender: number | null): RoundComputation {
  const eff = raw.slice();
  let doubled = false;
  let reason = '';
  if (ender !== null && ender >= 0 && ender < raw.length) {
    const v = raw[ender];
    if (v >= 0) {
      const min = Math.min.apply(null, raw);
      let minCount = 0;
      let i = 0;
      for (i = 0; i < raw.length; i++) {
        if (raw[i] === min) minCount++;
      }
      if (v > min || (v === min && minCount > 1)) {
        eff[ender] = v * 2;
        doubled = true;
        reason = v > min ? REASON_NOT_LOWEST : REASON_TIED_LOWEST;
      } else {
        reason = REASON_SOLE_LOWEST;
      }
    } else {
      reason = REASON_NEGATIVE;
    }
  }
  return { eff: eff, doubled: doubled, reason: reason };
}
