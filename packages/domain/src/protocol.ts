import { z } from 'zod';

/**
 * JSON-RPC 2.0 envelopes used on the newline-delimited stdio channel between the Electron main
 * process and the Java bridge (spec 5.2). Every message crossing the boundary is validated.
 */

export const PROTOCOL_VERSION = '0.1.0';

export const JsonRpcIdSchema = z.union([z.string(), z.number()]);
export type JsonRpcId = z.infer<typeof JsonRpcIdSchema>;

export const EngineErrorSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type EngineError = z.infer<typeof EngineErrorSchema>;

export const EngineRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: JsonRpcIdSchema,
  method: z.string(),
  params: z.unknown().optional(),
});
export type EngineRequest = z.infer<typeof EngineRequestSchema>;

export const EngineResponseSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: JsonRpcIdSchema.nullable(),
  result: z.unknown().optional(),
  error: EngineErrorSchema.optional(),
});
export type EngineResponse = z.infer<typeof EngineResponseSchema>;

export const EngineNotificationSchema = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string(),
  params: z.unknown(),
});
export type EngineNotification = z.infer<typeof EngineNotificationSchema>;

/** Application error codes returned by the bridge (see RpcException.java). */
export const EngineErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  NotInitialized: -32000,
  NotFound: -32001,
  StaleDecision: -32002,
  InvalidDecision: -32003,
  Unsupported: -32004,
  Busy: -32005,
  DeckInvalid: -32006,
} as const;

export const DecisionKindSchema = z.enum([
  'priority',
  'mulligan',
  'choose_cards',
  'choose_targets',
  'choose_number',
  'choose_option',
  'choose_attackers',
  'choose_blockers',
  'assign_damage',
  'order_items',
  'pay_cost',
  'confirm',
  'input_text',
]);
export type DecisionKind = z.infer<typeof DecisionKindSchema>;

export const EngineCapabilitiesSchema = z.object({
  protocolVersion: z.string(),
  bridgeVersion: z.string(),
  forgeVersion: z.string(),
  forgeCommit: z.string(),
  javaVersion: z.string(),
  initialized: z.boolean(),
  initMillis: z.number(),
  features: z.object({
    batchSimulation: z.boolean(),
    interactivePlay: z.boolean(),
    spectatorMode: z.boolean(),
    structuredEvents: z.boolean(),
    seededRandomness: z.boolean(),
    decisionExplanations: z.boolean(),
    gameStateSnapshots: z.boolean(),
    cardTelemetry: z.boolean(),
    manualDamageAssignment: z.boolean(),
    liveUndo: z.boolean(),
    cardSearch: z.boolean(),
    cardCatalog: z.boolean().optional(),
    /** game.setupState: Forge game-state setup for regression scenarios. */
    stateSetup: z.boolean().optional(),
  }),
  /** Kinds this engine may emit; the UI must fail visibly on anything else. */
  decisionKinds: z.array(z.string()),
  /** AI profiles that actually exist in the pinned Forge build. */
  aiProfiles: z.array(z.string()),
});
export type EngineCapabilities = z.infer<typeof EngineCapabilitiesSchema>;

export const EngineHealthSchema = z.object({
  ready: z.boolean(),
  heapUsedMb: z.number(),
  heapMaxMb: z.number(),
  activeGames: z.number(),
  activeSimulations: z.number(),
});
export type EngineHealth = z.infer<typeof EngineHealthSchema>;

export const DeckValidationSchema = z.object({
  name: z.string(),
  valid: z.boolean(),
  mainCount: z.number().int(),
  sideboardCount: z.number().int(),
  problems: z.array(z.string()),
  unsupportedCards: z.array(z.string()),
  format: z.string(),
  cards: z.array(
    z.object({
      section: z.string(),
      quantity: z.number().int(),
      name: z.string(),
      setCode: z.string().nullable(),
      collectorNumber: z.string().nullable(),
      supported: z.boolean(),
    }),
  ),
});
export type DeckValidation = z.infer<typeof DeckValidationSchema>;

export const CardResolutionSchema = z.object({
  query: z.string(),
  found: z.boolean(),
  forgeName: z.string().optional(),
  supported: z.boolean().optional(),
  defaultSetCode: z.string().nullable().optional(),
  manaCost: z.string().nullable().optional(),
  /** Forge's converted mana cost (X counts as 0). Descriptive only. */
  manaValue: z.number().nullable().optional(),
  /** Card colors in WUBRG order, '' for colorless. */
  colors: z.string().nullable().optional(),
  typeLine: z.string().nullable().optional(),
  oracleText: z.string().nullable().optional(),
});
export type CardResolution = z.infer<typeof CardResolutionSchema>;
