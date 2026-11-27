import { z } from 'zod';
import { DecisionKindSchema } from './protocol.js';

/**
 * Mana Lab's projection of a Forge game (spec 6). Produced by the bridge from Forge's own view
 * objects, already filtered for hidden information. Nothing here is computed in TypeScript.
 */

export const ZoneSchema = z.enum(['library', 'hand', 'battlefield', 'graveyard', 'exile', 'stack', 'command']);
export type Zone = z.infer<typeof ZoneSchema>;

export const ManaColorSchema = z.enum(['W', 'U', 'B', 'R', 'G', 'C']);
export type ManaColor = z.infer<typeof ManaColorSchema>;

export const CardInstanceViewSchema = z.object({
  instanceId: z.string(),
  ownerId: z.string().nullable(),
  controllerId: z.string().nullable(),
  zone: z.string().nullable(),
  faceDown: z.boolean(),
  tapped: z.boolean(),
  token: z.boolean(),
  /** False when the card's identity is hidden from this perspective. */
  visible: z.boolean(),
  name: z.string().optional(),
  typeLine: z.string().nullable().optional(),
  manaCost: z.string().nullable().optional(),
  oracleText: z.string().nullable().optional(),
  setCode: z.string().nullable().optional(),
  power: z.number().optional(),
  toughness: z.number().optional(),
  markedDamage: z.number().optional(),
  summoningSick: z.boolean().optional(),
  counters: z.record(z.string(), z.number()).optional(),
  attachedTo: z.string().optional(),
  attacking: z.boolean().optional(),
  attackingId: z.string().nullable().optional(),
  blocking: z.array(z.string()).optional(),
});
export type CardInstanceView = z.infer<typeof CardInstanceViewSchema>;

export const PlayerViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  life: z.number(),
  poison: z.number(),
  handSize: z.number(),
  librarySize: z.number(),
  manaPool: z.record(z.string(), z.number()),
  battlefield: z.array(CardInstanceViewSchema),
  graveyard: z.array(CardInstanceViewSchema),
  exile: z.array(CardInstanceViewSchema),
  command: z.array(CardInstanceViewSchema),
  /** Present only when this perspective may see the hand. */
  hand: z.array(CardInstanceViewSchema).optional(),
  /** Individually revealed cards of a hidden hand. */
  revealedHand: z.array(CardInstanceViewSchema).optional(),
});
export type PlayerView = z.infer<typeof PlayerViewSchema>;

export const StackItemViewSchema = z.object({
  id: z.string(),
  sourceCardId: z.string().nullable(),
  controllerId: z.string().nullable(),
  description: z.string().nullable(),
  isAbility: z.boolean(),
  isTrigger: z.boolean(),
  targets: z.array(z.string()),
});
export type StackItemView = z.infer<typeof StackItemViewSchema>;

export const GameStatusSchema = z.enum([
  'initializing',
  'running',
  'awaiting_decision',
  'completed',
  'cancelled',
  'failed',
]);
export type GameStatus = z.infer<typeof GameStatusSchema>;

export const CombatAssignmentSchema = z.object({
  attackerId: z.string().nullable(),
  defenderId: z.string().nullable(),
  blockerIds: z.array(z.string()),
});

export const GameStateSchema = z.object({
  gameId: z.string(),
  revision: z.number().int(),
  turn: z.number().int(),
  activePlayerId: z.string().nullable(),
  priorityPlayerId: z.string().nullable(),
  phase: z.string().nullable(),
  step: z.string().nullable(),
  forgePhase: z.string().nullable(),
  status: GameStatusSchema,
  /** Player id this state was projected for, or spectator / spectator_revealed. */
  perspective: z.string(),
  players: z.array(PlayerViewSchema),
  stack: z.array(StackItemViewSchema),
  combat: z.array(CombatAssignmentSchema).optional(),
});
export type GameState = z.infer<typeof GameStateSchema>;

export const DecisionOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  cardInstanceId: z.string().optional(),
  playerId: z.string().optional(),
  disabled: z.boolean().optional(),
});
export type DecisionOption = z.infer<typeof DecisionOptionSchema>;

export const DecisionRequestSchema = z.object({
  decisionId: z.string(),
  gameId: z.string(),
  stateRevision: z.number().int(),
  playerId: z.string(),
  kind: DecisionKindSchema,
  prompt: z.string(),
  options: z.array(DecisionOptionSchema),
  minSelections: z.number().int().optional(),
  maxSelections: z.number().int().optional(),
  minValue: z.number().int().optional(),
  maxValue: z.number().int().optional(),
  cancellable: z.boolean(),
  /**
   * "prompt": an interactive Forge prompt; selectedOptionIds are replayed as clicks in order
   * (e.g. ["card:c12", "card:c14", "button:ok"] declares two attackers and confirms).
   * "dialog": a one-shot question answered by a single response.
   */
  interaction: z.enum(['prompt', 'dialog']),
  metadata: z.record(z.string(), z.unknown()),
});
export type DecisionRequest = z.infer<typeof DecisionRequestSchema>;

export const DecisionResponseSchema = z.object({
  decisionId: z.string(),
  stateRevision: z.number().int(),
  playerId: z.string().optional(),
  selectedOptionIds: z.array(z.string()).optional(),
  numberValue: z.number().int().optional(),
  textValue: z.string().optional(),
  confirmed: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  /** For "divide an amount" questions: optionId -> amount. */
  assignments: z.record(z.string(), z.number().int()).optional(),
});
export type DecisionResponse = z.infer<typeof DecisionResponseSchema>;

export const DecisionAckSchema = z.object({ accepted: z.boolean(), decisionId: z.string() });

export const GameEventTypeSchema = z.enum([
  'game_started',
  'turn_started',
  'phase_changed',
  'card_drawn',
  'card_discarded_or_moved',
  'zone_changed',
  'land_played',
  'spell_cast',
  'spell_resolved',
  'spell_fizzled',
  'ability_activated',
  'ability_triggered',
  'attackers_declared',
  'blockers_declared',
  'damage_dealt',
  'life_changed',
  'permanent_tapped',
  'mulligan_taken',
  'counters_changed',
  'attachment_changed',
  'card_sacrificed',
  'library_shuffled',
  'game_completed',
]);
export type GameEventType = z.infer<typeof GameEventTypeSchema>;

export const GameEventSchema = z.object({
  gameId: z.string(),
  sequence: z.number().int(),
  turn: z.number().int(),
  phase: z.string().nullable(),
  step: z.string().nullable(),
  type: GameEventTypeSchema,
  playerId: z.string().optional(),
  sourceCardInstanceId: z.string().nullable().optional(),
  targetIds: z.array(z.string().nullable()).optional(),
  payload: z.record(z.string(), z.unknown()),
  forgeEvent: z.string(),
});
export type GameEvent = z.infer<typeof GameEventSchema>;

export const GamePlayerConfigSchema = z.object({
  name: z.string().optional(),
  controller: z.enum(['human', 'ai']),
  /** Forge .dck text of an immutable deck version. */
  deck: z.string(),
  aiProfile: z.string().nullable().optional(),
});
export type GamePlayerConfig = z.infer<typeof GamePlayerConfigSchema>;

export const CreateGameInputSchema = z.object({
  gameId: z.string().optional(),
  players: z.array(GamePlayerConfigSchema).length(2),
  perspective: z
    .union([
      z.object({ type: z.literal('player'), seat: z.number().int().min(0).max(1) }),
      z.object({ type: z.literal('spectator'), revealHands: z.boolean().optional() }),
      z.object({ type: z.literal('decider') }),
    ])
    .optional(),
  startingSeat: z.number().int().min(0).max(1).nullable().optional(),
  seed: z.number().int().nullable().optional(),
  playback: z.object({ paused: z.boolean().optional(), delayMs: z.number().int().optional() }).optional(),
});
export type CreateGameInput = z.infer<typeof CreateGameInputSchema>;

export const GameDescriptionSchema = z.object({
  gameId: z.string(),
  status: z.string(),
  players: z.array(
    z.object({
      seat: z.number().int(),
      playerId: z.string(),
      name: z.string(),
      controller: z.enum(['human', 'ai']),
      deckName: z.string(),
      priorityStops: z.object({ ownTurn: z.array(z.string()), opponentTurn: z.array(z.string()) }).optional(),
    }),
  ),
  perspective: z.string(),
  seed: z.string().nullable(),
});
export type GameDescription = z.infer<typeof GameDescriptionSchema>;

export const GameCompletedSchema = z.object({
  gameId: z.string(),
  status: z.string(),
  outcome: z.enum(['win', 'draw', 'cancelled', 'error']),
  winnerSeat: z.number().int().nullable(),
  winnerPlayerId: z.string().nullable(),
  reason: z.string().nullable(),
  turns: z.number().int(),
  durationMs: z.number(),
  error: z.string().nullable(),
  players: z.array(
    z.object({
      seat: z.number().int(),
      playerId: z.string(),
      life: z.number(),
      mulligans: z.number().int().nullable(),
      lossReason: z.string().nullable(),
    }),
  ),
});
export type GameCompleted = z.infer<typeof GameCompletedSchema>;

export const GameStateChangedSchema = z.object({ gameId: z.string(), state: GameStateSchema });
export const DecisionRejectedSchema = z.object({
  gameId: z.string(),
  decisionId: z.string(),
  playerId: z.string(),
  reason: z.string(),
});
/** Forge showing cards to one player (e.g. a tutor's reveal); already limited to that player. */
export const GameRevealSchema = z.object({
  gameId: z.string(),
  playerId: z.string().nullable(),
  message: z.string().nullable(),
  items: z.array(z.string()),
  cardInstanceIds: z.array(z.string()),
});
export type GameReveal = z.infer<typeof GameRevealSchema>;

export const GameMessageSchema = z.object({
  gameId: z.string(),
  playerId: z.string().nullable(),
  title: z.string().nullable(),
  message: z.string().nullable(),
  level: z.string(),
});
