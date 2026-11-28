import { describe, expect, it } from 'vitest';
import {
  hypergeometricAtLeast,
  hypergeometricPmf,
  median,
  openingHandLandDistribution,
  probabilityByTurn,
  wilsonInterval,
} from '../src/index.js';

describe('wilsonInterval', () => {
  it('matches the spec example: 462 wins of 1000 decisive games', () => {
    const ci = wilsonInterval(462, 1000);
    expect(ci.point).toBeCloseTo(0.462, 6);
    expect(ci.low).toBeCloseTo(0.431, 3);
    expect(ci.high).toBeCloseTo(0.493, 3);
  });

  it('stays within [0, 1] at the extremes', () => {
    const none = wilsonInterval(0, 10);
    expect(none.low).toBe(0);
    expect(none.high).toBeGreaterThan(0.25);
    const all = wilsonInterval(10, 10);
    expect(all.high).toBe(1);
    expect(all.low).toBeLessThan(0.75);
  });

  it('is undefined without observations', () => {
    expect(Number.isNaN(wilsonInterval(0, 0).point)).toBe(true);
  });

  it('rejects impossible counts', () => {
    expect(() => wilsonInterval(11, 10)).toThrow(RangeError);
  });
});

describe('hypergeometric', () => {
  it('reproduces the spec table for 22 lands in 60 cards (spec 10.3)', () => {
    const d = openingHandLandDistribution(60, 22, 7).map((p) => Math.round(p * 1000) / 10);
    expect(d).toEqual([3.3, 15.7, 30.0, 29.4, 16.0, 4.8, 0.7, 0.0]);
  });

  it('sums to one', () => {
    const total = openingHandLandDistribution(60, 24, 7).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 12);
  });

  it('handles impossible draws', () => {
    expect(hypergeometricPmf(60, 4, 7, 5)).toBe(0);
    expect(hypergeometricPmf(10, 9, 7, 0)).toBe(0);
  });

  it('computes at-least probabilities', () => {
    // P(at least one of 4 copies in 7 cards from 60) ~ 39.95%
    expect(hypergeometricAtLeast(60, 4, 7, 1)).toBeCloseTo(0.3995, 4);
  });

  it('models seeing a card by a given turn (documented simplification)', () => {
    // On the draw, turn 2 => 9 cards seen.
    expect(probabilityByTurn(60, 4, 2, { onThePlay: false })).toBeCloseTo(hypergeometricAtLeast(60, 4, 9, 1), 12);
    // On the play, turn 1 => no draw yet.
    expect(probabilityByTurn(60, 4, 1, { onThePlay: true })).toBeCloseTo(hypergeometricAtLeast(60, 4, 7, 1), 12);
  });
});

describe('median', () => {
  it('handles odd and even lengths', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});
