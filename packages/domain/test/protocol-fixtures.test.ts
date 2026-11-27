/**
 * Contract tests: messages captured from the real engine (scripts/spike-report.ts) must satisfy
 * the shared schemas. Runs without Java, so schema drift is caught in every unit run.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DecisionRequestSchema,
  DecisionResponseSchema,
  EngineCapabilitiesSchema,
  GameStateSchema,
  SimulationGameResultSchema,
} from '../src/index.js';

const dir = path.resolve(import.meta.dirname, '../../../fixtures/protocol');
const load = (f: string): unknown => JSON.parse(readFileSync(path.join(dir, f), 'utf8'));

describe('captured engine messages', () => {
  it('capabilities', () => {
    const caps = EngineCapabilitiesSchema.parse(load('capabilities.json'));
    expect(caps.features.interactivePlay).toBe(true);
    expect(caps.decisionKinds).toContain('priority');
  });

  it('player-perspective game state hides the opponent hand', () => {
    const state = GameStateSchema.parse(load('game-state-player.json'));
    const me = state.players.find((p) => p.id === state.perspective);
    const opp = state.players.find((p) => p.id !== state.perspective);
    expect(me?.hand?.length).toBe(me?.handSize);
    expect(me?.hand?.every((c) => c.visible && c.name)).toBe(true);
    expect(opp?.hand).toBeUndefined();
    expect(opp?.handSize).toBeGreaterThan(0);
  });

  it('priority decision lists Forge-computed actions', () => {
    const d = DecisionRequestSchema.parse(load('decision-priority.json'));
    expect(d.kind).toBe('priority');
    expect(d.interaction).toBe('prompt');
    expect(d.options.map((o) => o.id)).toContain('button:ok');
    expect(d.options.some((o) => o.id.startsWith('card:') && o.cardInstanceId)).toBe(true);
    // A response built from the request is schema-valid.
    const resp = DecisionResponseSchema.parse({
      decisionId: d.decisionId,
      stateRevision: d.stateRevision,
      selectedOptionIds: ['button:ok'],
    });
    expect(resp.decisionId).toBe(d.decisionId);
  });

  it('first decision of a game', () => {
    const d = DecisionRequestSchema.parse(load('decision-first.json'));
    expect(['confirm', 'mulligan']).toContain(d.kind);
  });

  it('simulation game result', () => {
    const r = SimulationGameResultSchema.parse(load('simulation-game-result.json'));
    expect(r.players).toHaveLength(2);
    expect(r.players.every((p) => p.cards && Object.keys(p.cards).length > 0)).toBe(true);
  });
});
