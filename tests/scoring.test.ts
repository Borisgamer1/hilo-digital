import { describe, expect, it } from 'vitest';
import {
  REASON_NEGATIVE,
  REASON_NOT_LOWEST,
  REASON_SOLE_LOWEST,
  REASON_TIED_LOWEST,
  computeRound,
} from '../src/shared/scoring';

describe('computeRound (reference scoring)', () => {
  it('does not double the ender when they alone have the lowest sum', () => {
    const c = computeRound([10, 20, 30], 0);
    expect(c.eff).toEqual([10, 20, 30]);
    expect(c.doubled).toBe(false);
    expect(c.reason).toBe(REASON_SOLE_LOWEST);
  });

  it('doubles the ender when they are not the lowest', () => {
    const c = computeRound([10, 20, 30], 1);
    expect(c.eff).toEqual([10, 40, 30]);
    expect(c.doubled).toBe(true);
    expect(c.reason).toBe(REASON_NOT_LOWEST);
  });

  it('doubles the ender when they are not the lowest with a negative sum elsewhere', () => {
    const c = computeRound([-5, 10, 30], 1);
    expect(c.eff).toEqual([-5, 20, 30]);
    expect(c.doubled).toBe(true);
    expect(c.reason).toBe(REASON_NOT_LOWEST);
  });

  it('doubles the ender on a tie for the lowest sum', () => {
    const c = computeRound([10, 10, 30], 0);
    expect(c.eff).toEqual([20, 10, 30]);
    expect(c.doubled).toBe(true);
    expect(c.reason).toBe(REASON_TIED_LOWEST);

    const late = computeRound([10, 10, 30], 1);
    expect(late.eff).toEqual([10, 20, 30]);
    expect(late.doubled).toBe(true);
    expect(late.reason).toBe(REASON_TIED_LOWEST);
  });

  it('does not double a negative ender even when they are not the lowest', () => {
    const c = computeRound([-1, -3, 5], 0);
    expect(c.eff).toEqual([-1, -3, 5]);
    expect(c.doubled).toBe(false);
    expect(c.reason).toBe(REASON_NEGATIVE);
  });

  it('does not double a negative ender even on a tie', () => {
    const c = computeRound([-2, -2, 3], 0);
    expect(c.eff).toEqual([-2, -2, 3]);
    expect(c.doubled).toBe(false);
    expect(c.reason).toBe(REASON_NEGATIVE);
  });

  it('handles a zero ender correctly (sole lowest vs. tie)', () => {
    const sole = computeRound([0, 5, 10], 0);
    expect(sole.eff).toEqual([0, 5, 10]);
    expect(sole.doubled).toBe(false);
    expect(sole.reason).toBe(REASON_SOLE_LOWEST);

    const tied = computeRound([0, 0, 5], 0);
    expect(tied.eff).toEqual([0, 0, 5]);
    expect(tied.doubled).toBe(true);
    expect(tied.reason).toBe(REASON_TIED_LOWEST);
  });

  it('doubles a zero ender behind negative sums (0 is not negative, so it can be doubled)', () => {
    const c = computeRound([-3, -1, 0], 2);
    expect(c.eff).toEqual([-3, -1, 0]);
    expect(c.doubled).toBe(true);
    expect(c.reason).toBe(REASON_NOT_LOWEST);
  });

  it('handles three-way ties and two players', () => {
    const three = computeRound([7, 7, 7], 2);
    expect(three.eff).toEqual([7, 7, 14]);
    expect(three.doubled).toBe(true);
    expect(three.reason).toBe(REASON_TIED_LOWEST);

    const two = computeRound([4, 9], 1);
    expect(two.eff).toEqual([4, 18]);
    expect(two.doubled).toBe(true);
  });

  it('does not mutate raw input arrays and ignores null/invalid enders', () => {
    const raw = [10, 20, 30];
    computeRound(raw, 1);
    expect(raw).toEqual([10, 20, 30]);
    const none = computeRound(raw, null);
    expect(none.eff).toEqual(raw);
    expect(none.doubled).toBe(false);
    expect(computeRound(raw, 5).doubled).toBe(false);
    expect(computeRound(raw, -1).doubled).toBe(false);
  });
});
