import { describe, expect, it } from 'vitest';
import { experimentPairs } from '../src/main/experiment-pairs.js';

describe('experiment matchups', () => {
  it('plays one pair head to head', () => {
    expect(experimentPairs({ mode: 'head_to_head', deckVersionAId: 'a', deckVersionBId: 'b' })).toEqual([['a', 'b']]);
    expect(() => experimentPairs({ mode: 'head_to_head', deckVersionAId: 'a' })).toThrow(/two decks/);
  });

  it('plays every pair once in a round robin', () => {
    expect(experimentPairs({ mode: 'round_robin', deckVersionIds: ['a', 'b', 'c', 'c'] })).toEqual([
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'c'],
    ]);
    expect(() => experimentPairs({ mode: 'round_robin', deckVersionIds: ['a', 'b'] })).toThrow(/three decks/);
  });

  it('plays each variant against each opponent, never against itself', () => {
    expect(experimentPairs({ mode: 'variant_comparison', deckVersionIds: ['v1', 'v2'], opponentVersionIds: ['x', 'y', 'v1'] })).toEqual([
      ['v1', 'x'],
      ['v1', 'y'],
      ['v2', 'x'],
      ['v2', 'y'],
    ]);
  });
});
