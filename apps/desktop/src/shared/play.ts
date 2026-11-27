/**
 * Types shared by the main-process GameService and the renderer's battlefield. Game content comes
 * from Forge through the bridge (already filtered for the recorded perspective).
 */
import type { GameMode } from '@mana-lab/database';
import type { DecisionRequest, GameCompleted, GameEvent, GameReveal, GameState } from '@mana-lab/domain';

export type { GameMode };

export interface PlaySeatInput {
  deckVersionId: string;
  controller: 'human' | 'ai';
  aiProfile?: string | null;
  name?: string;
}

export interface StartPlayInput {
  mode: GameMode;
  seats: [PlaySeatInput, PlaySeatInput];
  /** null lets Forge decide (coin flip). */
  startingSeat?: 0 | 1 | null;
  seed?: number | null;
  /** AI vs AI only: show both hands to the spectator. */
  revealHands?: boolean;
}

export interface PlaySeat {
  seat: 0 | 1;
  playerId: string;
  name: string;
  controller: 'human' | 'ai';
  aiProfile: string | null;
  deckVersionId: string;
  deckId: string;
  deckName: string;
  versionNumber: number;
}

export interface PlayMessage {
  playerId: string | null;
  title: string | null;
  message: string | null;
  level: string;
  at: number;
}

/** Everything the battlefield needs to (re)draw itself. */
export interface PlaySnapshot {
  gameId: string;
  mode: GameMode;
  seats: PlaySeat[];
  perspective: string;
  engineCommit: string;
  priorityStops: Record<string, { ownTurn: string[]; opponentTurn: string[] }>;
  state: GameState | null;
  decision: DecisionRequest | null;
  events: GameEvent[];
  messages: PlayMessage[];
  reveals: GameReveal[];
  completed: GameCompleted | null;
  error: string | null;
  playback: { paused: boolean; delayMs: number } | null;
}

export type PlayEvent =
  | { type: 'play.started'; snapshot: PlaySnapshot }
  | { type: 'play.state'; gameId: string; state: GameState }
  | { type: 'play.decision'; gameId: string; decision: DecisionRequest | null }
  | { type: 'play.events'; gameId: string; events: GameEvent[] }
  | { type: 'play.message'; gameId: string; message: PlayMessage }
  | { type: 'play.reveal'; gameId: string; reveal: GameReveal }
  | { type: 'play.completed'; gameId: string; completed: GameCompleted }
  | { type: 'play.failed'; gameId: string; error: string }
  | { type: 'play.closed'; gameId: string };

