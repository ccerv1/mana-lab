import { describe, expect, it } from 'vitest';
import type { DecisionRequest, GameEvent } from '@mana-lab/domain';
import { currentStepKey, formatEvent, isSupportedDecision, lossReasonText, offeredOptions } from '../src/renderer/src/lib/play.js';

// Labelled unit-test fixtures: hand-written protocol shapes, not engine output.
const decision = (over: Partial<DecisionRequest>): DecisionRequest => ({
  decisionId: 'd1',
  gameId: 'g1',
  stateRevision: 3,
  playerId: 'p0',
  kind: 'priority',
  prompt: '',
  options: [],
  cancellable: false,
  interaction: 'prompt',
  metadata: {},
  ...over,
});
const event = (type: GameEvent['type'], over: Partial<GameEvent> = {}): GameEvent => ({
  gameId: 'g1',
  sequence: 1,
  turn: 2,
  phase: null,
  step: null,
  type,
  payload: {},
  forgeEvent: 'Fixture',
  ...over,
});

describe('battlefield helpers', () => {
  it('handles every prompt generically and only known dialog kinds; others are unsupported', () => {
    expect(isSupportedDecision({ interaction: 'prompt', kind: 'choose_option' })).toBe(true);
    for (const kind of ['choose_cards', 'choose_option', 'order_items', 'choose_number', 'confirm', 'input_text', 'assign_damage'] as const) {
      expect(isSupportedDecision({ interaction: 'dialog', kind })).toBe(true);
    }
    expect(isSupportedDecision({ interaction: 'dialog', kind: 'choose_targets' })).toBe(false);
    expect(isSupportedDecision({ interaction: 'dialog', kind: 'priority' })).toBe(false);
  });

  it('indexes the options Forge offered by what they point at', () => {
    const o = offeredOptions(
      decision({
        options: [
          { id: 'button:ok', label: 'OK' },
          { id: 'button:cancel', label: 'End Turn', disabled: true },
          { id: 'card:c12', label: 'play land: Island', cardInstanceId: 'c12' },
          { id: 'player:p1', label: 'Forge AI', playerId: 'p1' },
          { id: 'stack:s4', label: 'Fireball' },
          { id: 'mana:U', label: 'Use floating U mana' },
        ],
        metadata: { chosenIds: ['c12'] },
      }),
    );
    expect(o.buttons.map((b) => b.id)).toEqual(['button:ok', 'button:cancel']);
    expect(o.byCard.get('c12')?.label).toBe('play land: Island');
    expect(o.byPlayer.has('p1')).toBe(true);
    expect(o.byStack.has('s4')).toBe(true);
    expect(o.mana).toHaveLength(1);
    expect(o.chosen.has('c12')).toBe(true);
    expect(offeredOptions(null).byId.size).toBe(0);
  });

  it('writes the log from engine events only, without guessing hidden cards', () => {
    const names: Record<string, string> = { p0: 'You', p1: 'Forge AI' };
    const player = (id: string | null | undefined) => names[id ?? ''] ?? 'Player';
    const card = (id: string | null | undefined) => (id === 'c7' ? 'Serra Angel' : 'a card');
    expect(formatEvent(event('card_drawn', { playerId: 'p1' }), player, card)?.text).toBe('Forge AI draws a card');
    expect(formatEvent(event('land_played', { playerId: 'p0', payload: { cardName: 'Island' } }), player, card)?.text).toBe('You play Island');
    expect(formatEvent(event('damage_dealt', { sourceCardInstanceId: 'c7', targetIds: ['p0'], payload: { amount: 4, combat: true } }), player, card)?.text).toBe(
      'Serra Angel deals 4 damage to You (combat)',
    );
    expect(formatEvent(event('phase_changed'), player, card)).toBeNull();
    expect(formatEvent(event('attackers_declared', { playerId: 'p1', payload: { attacks: [] } }), player, card)).toBeNull();
  });

  it('maps Forge steps and loss reasons for display', () => {
    expect(currentStepKey({ step: 'main', phase: 'postcombat_main' } as never)).toBe('main2');
    expect(currentStepKey({ step: 'main', phase: 'precombat_main' } as never)).toBe('main1');
    expect(lossReasonText('Milled')).toBe('tried to draw from an empty library');
    expect(lossReasonText('SomethingNew')).toBe('SomethingNew');
  });
});
