import type { GameLog } from '@mana-lab/domain';

/** A recorded game ready for the replay viewer (spec 15.1). */
export interface ReplayData {
  kind: 'played' | 'simulation';
  id: string;
  title: string;
  /** "player" when recorded from one player's view (their opponent's hand stays hidden). */
  perspective: 'player' | 'both_hands';
  engineCommit: string;
  seats: Array<{ seat: number; playerId: string; name: string; deckName: string; versionNumber: number; deckId: string; controller: 'human' | 'ai' }>;
  outcome: { outcome: string; winnerSeat: number | null; reason: string | null; turns: number | null };
  log: GameLog;
}
