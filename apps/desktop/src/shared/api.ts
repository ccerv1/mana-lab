/**
 * The typed contract between renderer, preload and main (spec 17.2).
 *
 * The renderer can only reach these channels; every input is validated with Zod in the main
 * process. Output types are TypeScript-only (type imports are erased from the renderer bundle).
 */
import { z } from 'zod';
import { SearchConstraintsSchema } from '@mana-lab/domain';
import type { CardPerformance, MatchupSummary } from '@mana-lab/analytics';
import type {
  AllocationConflict,
  CardDetail,
  CardSummary,
  CatalogCardRow,
  CatalogStatus,
  CollectionEntryRow,
  CollectionSummary,
  DeckAvailabilityLine,
  DeckCardRow,
  DeckRow,
  DeckSummary,
  DeckVersionRow,
  ExperimentListRow,
  ExperimentRow,
  ImportOutcome,
  LocationSummary,
  ResultRow,
  StoredEntry,
} from '@mana-lab/database';
import type { DeckValidation, EngineCapabilities, SimulationOutcome } from '@mana-lab/domain';
import { AppSettingsSchema, type AppSettings } from './settings.js';
import type { PlayEvent, PlaySnapshot } from './play.js';
import type { ReplayData } from './replay.js';
import type { OptimizationDetail, OptimizationListRow, OptimizationProgress, OptimizationStatus } from './optimizer.js';
import type { PlayedGameRow } from '@mana-lab/database';
import type { GameEvent } from '@mana-lab/domain';

export type { AppSettings };
export type { PlayEvent, PlaySnapshot, PlayedGameRow, ReplayData };
export type { PlayMessage, PlaySeat, GameMode } from './play.js';
export type { AllocationConflict, CardDetail, CardSummary, CatalogCardRow, CatalogStatus, CollectionEntryRow, CollectionSummary, DeckAvailabilityLine, ImportOutcome, LocationSummary, StoredEntry };
export type { CardPerformance, MatchupSummary, DeckCardRow, DeckRow, DeckSummary, DeckVersionRow, ExperimentListRow, ExperimentRow, ResultRow, DeckValidation, EngineCapabilities, SimulationOutcome };

const id = z.string().min(1).max(200);

/** Forge PhaseType names, used for priority stops. */
export const FORGE_PHASES = [
  'UPKEEP',
  'DRAW',
  'MAIN1',
  'COMBAT_BEGIN',
  'COMBAT_DECLARE_ATTACKERS',
  'COMBAT_DECLARE_BLOCKERS',
  'COMBAT_FIRST_STRIKE_DAMAGE',
  'COMBAT_DAMAGE',
  'COMBAT_END',
  'MAIN2',
  'END_OF_TURN',
] as const;
const ForgePhaseSchema = z.enum(FORGE_PHASES);
const PlaySeatSchema = z.object({
  deckVersionId: id,
  controller: z.enum(['human', 'ai']),
  aiProfile: z.string().max(60).nullable().optional(),
  name: z.string().max(60).optional(),
});

export const Inputs = {
  'decks:get': z.object({ deckId: id }),
  'decks:version': z.object({ versionId: id }),
  'decks:importText': z.object({
    text: z.string().min(1).max(200_000),
    fileName: z.string().max(260).optional(),
    name: z.string().min(1).max(200).optional(),
  }),
  'decks:saveVersion': z.object({ deckId: id, text: z.string().min(1).max(200_000), notes: z.string().max(2000).optional() }),
  'decks:duplicate': z.object({ versionId: id, name: z.string().min(1).max(200) }),
  'decks:updateMeta': z.object({
    deckId: id,
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(4000).nullable().optional(),
    archetype: z.string().max(200).nullable().optional(),
    tags: z.array(z.string().max(60)).max(30).optional(),
  }),
  'decks:archive': z.object({ deckId: id, archived: z.boolean() }),
  'decks:export': z.object({ versionId: id }),
  'decks:validate': z.object({ versionId: id }),
  'experiments:get': z.object({ experimentId: id }),
  'experiments:create': z.object({
    name: z.string().min(1).max(200),
    /**
     * head_to_head: deck A vs deck B. round_robin: every pair of `deckVersionIds`.
     * variant_comparison: each of `deckVersionIds` (your variants) against each of `opponentVersionIds`.
     */
    mode: z.enum(['head_to_head', 'round_robin', 'variant_comparison']).default('head_to_head'),
    deckVersionAId: id.optional(),
    deckVersionBId: id.optional(),
    deckVersionIds: z.array(id).max(12).optional(),
    opponentVersionIds: z.array(id).max(12).optional(),
    games: z.number().int().min(1).max(100_000),
    startingPlayer: z.enum(['alternating', 'random']),
    /** Recorded for reproducibility; generated when omitted. */
    baseSeed: z.number().int().min(0).max(2 ** 31 - 1).optional(),
    maxTurns: z.number().int().min(4).max(500).nullable(),
    gameTimeoutMs: z.number().int().min(5_000).max(3_600_000),
    workers: z.number().int().min(1).max(32),
    aiProfiles: z.tuple([z.string().max(60), z.string().max(60)]),
    /** Full logs for replay: none, every tenth game, or every game. */
    logging: z.enum(['summary', 'sampled', 'full']).default('sampled'),
    start: z.boolean().default(true),
  }),
  'experiments:start': z.object({ experimentId: id }),
  'experiments:rerun': z.object({ experimentId: id }),
  'experiments:fromTemplate': z.object({
    templateId: z.string().min(1).max(100),
    fillCard: z.string().min(1).max(200).optional(),
    opponentVersionIds: z.array(id).max(20),
    games: z.number().int().min(1).max(100_000),
  }),
  'experiments:cancel': z.object({ experimentId: id }),
  'experiments:delete': z.object({ experimentId: id }),
  'experiments:results': z.object({
    experimentId: id,
    limit: z.number().int().min(1).max(1000).default(100),
    offset: z.number().int().min(0).default(0),
    outcome: z.enum(['win', 'draw', 'turn_limit', 'timeout', 'error']).optional(),
  }),
  'experiments:export': z.object({ experimentId: id, format: z.enum(['csv', 'json']) }),
  'cards:search': z.object({
    text: z.string().max(200).optional(),
    textIn: z.enum(['name', 'all']).optional(),
    colors: z.array(z.enum(['W', 'U', 'B', 'R', 'G', 'C'])).max(6).optional(),
    colorMode: z.enum(['subset', 'exact', 'any']).optional(),
    type: z.enum(['Creature', 'Instant', 'Sorcery', 'Enchantment', 'Artifact', 'Planeswalker', 'Land', 'Legendary']).optional(),
    setCode: z.string().max(10).optional(),
    rarity: z.string().max(30).optional(),
    manaValue: z.object({ min: z.number().int().min(0).max(30).optional(), max: z.number().int().min(0).max(30).optional() }).optional(),
    role: z.enum(['threat', 'removal', 'countermagic', 'card_draw', 'card_selection', 'mana_acceleration', 'mana_denial', 'discard', 'finisher', 'combat_trick', 'board_control', 'combo_piece', 'utility']).optional(),
    ownership: z.enum(['all', 'owned', 'available', 'missing']).optional(),
    sort: z.enum(['name', 'manaValue', 'owned']).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  'cards:get': z.object({ name: z.string().min(1).max(200) }),
  'cards:lookup': z.object({ names: z.array(z.string().min(1).max(200)).max(1000) }),
  'cards:setRole': z.object({
    name: z.string().min(1).max(200),
    role: z.enum(['threat', 'removal', 'countermagic', 'card_draw', 'card_selection', 'mana_acceleration', 'mana_denial', 'discard', 'finisher', 'combat_trick', 'board_control', 'combo_piece', 'utility']),
    present: z.boolean().nullable(),
  }),
  'collection:entries': z.object({
    text: z.string().max(200).optional(),
    location: z.string().max(200).optional(),
    setCode: z.string().max(10).optional(),
    cardName: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  'collection:add': z.object({
    name: z.string().min(1).max(200),
    setCode: z.string().max(10).optional(),
    collectorNumber: z.string().max(20).optional(),
    quantity: z.number().int().min(1).max(10_000),
    condition: z.string().max(40).nullable().optional(),
    location: z.string().max(200).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  }),
  'collection:update': z.object({
    id: id,
    quantity: z.number().int().min(0).max(10_000).optional(),
    condition: z.string().max(40).nullable().optional(),
    location: z.string().max(200).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  }),
  'collection:remove': z.object({ id: id }),
  'collection:removeMany': z.object({ ids: z.array(id).min(1).max(10_000) }),
  // Undo of removeMany: the entries exactly as removeMany returned them.
  'collection:restore': z.object({
    entries: z
      .array(
        z.object({
          id,
          printingId: z.string().min(1).max(400),
          quantity: z.number().int().min(1).max(10_000),
          condition: z.string().max(40).nullable(),
          location: z.string().max(200).nullable(),
          notes: z.string().max(2000).nullable(),
          createdAt: z.string().max(40),
          updatedAt: z.string().max(40),
        }),
      )
      .max(10_000),
  }),
  'collection:updateMany': z.object({
    ids: z.array(id).min(1).max(10_000),
    location: z.string().max(200).nullable().optional(),
    condition: z.string().max(40).nullable().optional(),
  }),
  'collection:importText': z.object({
    text: z.string().min(1).max(2_000_000),
    fileName: z.string().max(260).optional(),
    location: z.string().max(200).optional(),
    condition: z.string().max(40).optional(),
  }),
  'collection:deckAvailability': z.object({ versionId: id }),
  'collection:draftAvailability': z.object({
    deckId: id.nullable(),
    cards: z.array(z.object({ name: z.string().min(1).max(200), quantity: z.number().int().min(1).max(10_000) })).max(1000),
  }),
  'play:start': z.object({
    mode: z.enum(['human_vs_ai', 'ai_vs_ai', 'hotseat']),
    seats: z.tuple([PlaySeatSchema, PlaySeatSchema]),
    startingSeat: z.union([z.literal(0), z.literal(1)]).nullable().optional(),
    seed: z.number().int().min(0).max(2 ** 31 - 1).nullable().optional(),
    revealHands: z.boolean().optional(),
  }),
  'play:submit': z.object({
    decisionId: z.string().min(1).max(100),
    stateRevision: z.number().int(),
    selectedOptionIds: z.array(z.string().max(100)).max(100).optional(),
    numberValue: z.number().int().optional(),
    textValue: z.string().max(1000).optional(),
    confirmed: z.boolean().optional(),
    cancelled: z.boolean().optional(),
    assignments: z.record(z.string().max(100), z.number().int().min(0)).optional(),
  }),
  'play:concede': z.object({ playerId: z.string().max(50).optional() }),
  'play:setStops': z.object({
    playerId: z.string().min(1).max(50),
    ownTurn: z.array(ForgePhaseSchema).max(20),
    opponentTurn: z.array(ForgePhaseSchema).max(20),
  }),
  'play:setPlayback': z.object({ paused: z.boolean().optional(), delayMs: z.number().int().min(0).max(10_000).optional(), step: z.boolean().optional() }),
  'play:gameLog': z.object({ gameId: id }),
  'replay:get': z.object({ kind: z.enum(['played', 'simulation']), id }),
  'replay:export': z.object({ fileName: z.string().min(1).max(200), text: z.string().max(5_000_000) }),
  'settings:update': AppSettingsSchema.partial(),
  // The config itself is checked against OptimizationConfigSchema in the main process.
  'optimizer:preview': z.object({
    baselineVersionId: id,
    constraints: SearchConstraintsSchema,
    collection: z.enum(['owned', 'unassigned', 'any']),
    basicLandsUnlimited: z.boolean(),
  }),
  'optimizer:create': z.object({ config: z.record(z.string(), z.unknown()), start: z.boolean().optional() }),
  'optimizer:get': z.object({ optimizationId: id }),
  'optimizer:start': z.object({ optimizationId: id }),
  'optimizer:cancel': z.object({ optimizationId: id }),
  'optimizer:save': z.object({ optimizationId: id }),
} as const;

export type InputOf<C extends keyof typeof Inputs> = z.input<(typeof Inputs)[C]>;

export interface EngineStatus {
  state: 'stopped' | 'starting' | 'ready' | 'error';
  message: string | null;
  capabilities: EngineCapabilities | null;
  activeWorkers: number;
}

export interface AppInfo {
  appVersion: string;
  versions: { electron: string; chrome: string; node: string };
  platform: string;
  cpuCount: number;
  dataDir: string;
  databasePath: string;
  engine: { bridgeJar: string; forgeAssetsDir: string; missing: string[]; forgeTag: string; forgeCommit: string };
  /** The Java executable the engine runs on and whether it is the runtime bundled with the app. */
  java: { path: string; bundled: boolean };
  bundledDecks: string[];
  /** How this session started: whether the previous one quit cleanly, and what it left interrupted. */
  startup: StartupStatus;
}

/** Licenses and notices of everything the build contains (spec 19.4). */
export interface ThirdPartyNotices {
  manaLab: { license: string; text: string | null };
  forge: { tag: string; commit: string; license: string; text: string | null; source: string };
  javaRuntime: { bundled: boolean; legalDir: string | null; modules: string[] };
  /** Null in development builds (written by engine:stage). */
  java: Array<{ group: string; artifact: string; version: string; licenses: string[]; url: string | null }> | null;
  npm: Array<{ name: string; version: string; license: string; text: string | null }>;
}

export interface StartupStatus {
  uncleanShutdown: boolean;
  previousStartedAt: string | null;
  interrupted: { experiments: number; optimizations: number; games: number };
}

export interface RestoreResult {
  /** False when the user cancelled; on success the app restarts and never returns. */
  restored: boolean;
}

export interface DeckDetail {
  deck: DeckRow;
  versions: DeckVersionRow[];
  usedByExperiments: Record<string, number>;
}

export interface DeckVersionDetail {
  version: DeckVersionRow;
  deck: DeckRow;
  cards: DeckCardRow[];
}

export interface ImportResult {
  imported: Array<{ deck: DeckRow; version: DeckVersionRow; validation: DeckValidation | null }>;
  errors: Array<{ source: string; message: string }>;
  cancelled: boolean;
}

export interface SaveVersionResult {
  version: DeckVersionRow;
  created: boolean;
  validation: DeckValidation | null;
}

export interface DeckRef {
  deckId: string;
  versionId: string;
  name: string;
  versionNumber: number;
}

export interface MatchupReport {
  matchupId: string;
  deckA: DeckRef;
  deckB: DeckRef;
  gamesRequested: number;
  summary: MatchupSummary;
  cardsA: CardPerformance[];
  cardsB: CardPerformance[];
}

export interface ExperimentProgress {
  experimentId: string;
  status: ExperimentRow['status'];
  totalGames: number;
  recordedGames: number;
  outcomes: Partial<Record<SimulationOutcome, number>>;
  winsA: number;
  winsB: number;
  activeWorkers: number;
  gamesPerMinute: number | null;
  etaSeconds: number | null;
  message: string | null;
}

export interface ExperimentDetail {
  experiment: ExperimentRow;
  matchups: MatchupReport[];
  engineCommits: string[];
  progress: ExperimentProgress | null;
  /** For a re-run: how many games came out the same as in the original (paired by game index). */
  reproduction: { originalId: string; originalName: string; compared: number; sameOutcome: number; sameWinner: number; identical: number } | null;
}

export interface ExportResult {
  saved: boolean;
  path: string | null;
}

export interface CatalogBuildStatus {
  state: 'missing' | 'building' | 'ready' | 'error';
  done: number;
  total: number;
  message: string | null;
  catalog: CatalogStatus;
}

export interface CollectionImportResult extends ImportOutcome {
  cancelled: boolean;
  format: 'csv' | 'text' | null;
  parseErrors: Array<{ line: number; message: string }>;
}

export type CardSearchInput = InputOf<'cards:search'>;

export type AppEvent =
  | { type: 'engine.status'; status: EngineStatus }
  | { type: 'experiment.progress'; progress: ExperimentProgress }
  | { type: 'experiment.finished'; experimentId: string; status: ExperimentRow['status']; error: string | null }
  | { type: 'decks.changed' }
  | { type: 'navigate'; route: 'settings' | 'home' }
  | { type: 'catalog.status'; status: CatalogBuildStatus }
  | { type: 'collection.changed' }
  | { type: 'images.prefetch'; done: number; total: number; downloaded: number; failed: number }
  | { type: 'optimization.progress'; progress: OptimizationProgress }
  | { type: 'optimization.finished'; optimizationId: string; status: OptimizationStatus; error: string | null }
  | PlayEvent;

export interface OptimizerPreview {
  /** Substitutions the constraints allow (before Forge and house-rule checks). */
  possible: number;
  /** Cards that may be added. */
  poolSize: number;
  skipped: Record<string, number>;
  first: Array<{ remove: string; add: string; copies?: number }>;
}

/** Everything the renderer can call. Implemented by preload via ipcRenderer.invoke. */
export interface ManaLabApi {
  app: { info(): Promise<AppInfo>; notices(): Promise<ThirdPartyNotices>; exportNotices(): Promise<ExportResult> };
  engine: { status(): Promise<EngineStatus>; start(): Promise<EngineStatus> };
  decks: {
    list(): Promise<DeckSummary[]>;
    get(input: InputOf<'decks:get'>): Promise<DeckDetail>;
    version(input: InputOf<'decks:version'>): Promise<DeckVersionDetail>;
    importFiles(): Promise<ImportResult>;
    importBundled(): Promise<ImportResult>;
    importText(input: InputOf<'decks:importText'>): Promise<ImportResult>;
    saveVersion(input: InputOf<'decks:saveVersion'>): Promise<SaveVersionResult>;
    duplicate(input: InputOf<'decks:duplicate'>): Promise<DeckVersionDetail>;
    updateMeta(input: InputOf<'decks:updateMeta'>): Promise<DeckRow>;
    archive(input: InputOf<'decks:archive'>): Promise<void>;
    exportDck(input: InputOf<'decks:export'>): Promise<ExportResult>;
    validate(input: InputOf<'decks:validate'>): Promise<DeckValidation>;
  };
  experiments: {
    list(): Promise<ExperimentListRow[]>;
    get(input: InputOf<'experiments:get'>): Promise<ExperimentDetail>;
    create(input: InputOf<'experiments:create'>): Promise<ExperimentRow>;
    start(input: InputOf<'experiments:start'>): Promise<void>;
    rerun(input: InputOf<'experiments:rerun'>): Promise<ExperimentRow>;
    fromTemplate(input: InputOf<'experiments:fromTemplate'>): Promise<ExperimentRow>;
    cancel(input: InputOf<'experiments:cancel'>): Promise<void>;
    delete(input: InputOf<'experiments:delete'>): Promise<void>;
    results(input: InputOf<'experiments:results'>): Promise<ResultRow[]>;
    exportResults(input: InputOf<'experiments:export'>): Promise<ExportResult>;
  };
  optimizer: {
    list(): Promise<OptimizationListRow[]>;
    get(input: InputOf<'optimizer:get'>): Promise<OptimizationDetail>;
    preview(input: InputOf<'optimizer:preview'>): Promise<OptimizerPreview>;
    create(input: InputOf<'optimizer:create'>): Promise<{ id: string }>;
    start(input: InputOf<'optimizer:start'>): Promise<void>;
    cancel(input: InputOf<'optimizer:cancel'>): Promise<void>;
    save(input: InputOf<'optimizer:save'>): Promise<{ versionId: string; versionNumber: number }>;
  };
  catalog: { status(): Promise<CatalogBuildStatus>; rebuild(): Promise<CatalogBuildStatus> };
  cards: {
    search(input: CardSearchInput): Promise<{ total: number; rows: CatalogCardRow[] }>;
    get(input: InputOf<'cards:get'>): Promise<CardDetail | null>;
    lookup(input: InputOf<'cards:lookup'>): Promise<Record<string, CardSummary>>;
    setRole(input: InputOf<'cards:setRole'>): Promise<CardDetail | null>;
    sets(): Promise<Array<{ code: string; name: string; releaseDate: string | null; type: string | null }>>;
  };
  collection: {
    entries(input: InputOf<'collection:entries'>): Promise<{ total: number; rows: CollectionEntryRow[] }>;
    summary(): Promise<CollectionSummary>;
    add(input: InputOf<'collection:add'>): Promise<{ id: string }>;
    update(input: InputOf<'collection:update'>): Promise<void>;
    remove(input: InputOf<'collection:remove'>): Promise<void>;
    removeMany(input: InputOf<'collection:removeMany'>): Promise<StoredEntry[]>;
    restore(input: InputOf<'collection:restore'>): Promise<void>;
    updateMany(input: InputOf<'collection:updateMany'>): Promise<number>;
    locations(): Promise<LocationSummary[]>;
    importFile(): Promise<CollectionImportResult>;
    importText(input: InputOf<'collection:importText'>): Promise<CollectionImportResult>;
    exportCsv(): Promise<ExportResult>;
    conflicts(): Promise<AllocationConflict[]>;
    deckAvailability(input: InputOf<'collection:deckAvailability'>): Promise<DeckAvailabilityLine[]>;
    draftAvailability(input: InputOf<'collection:draftAvailability'>): Promise<DeckAvailabilityLine[]>;
  };
  images: {
    clear(): Promise<{ files: number; bytes: number }>;
    /** Downloads images of every printing in the user's decks and collection for offline use. */
    prefetch(): Promise<{ total: number; cached: number; downloaded: number; failed: number }>;
  };
  play: {
    start(input: InputOf<'play:start'>): Promise<PlaySnapshot>;
    snapshot(): Promise<PlaySnapshot | null>;
    submit(input: InputOf<'play:submit'>): Promise<{ accepted: boolean }>;
    concede(input: InputOf<'play:concede'>): Promise<void>;
    cancel(): Promise<void>;
    close(): Promise<void>;
    setStops(input: InputOf<'play:setStops'>): Promise<PlaySnapshot['priorityStops']>;
    setPlayback(input: InputOf<'play:setPlayback'>): Promise<{ paused: boolean; delayMs: number }>;
    history(): Promise<PlayedGameRow[]>;
    gameLog(input: InputOf<'play:gameLog'>): Promise<GameEvent[]>;
  };
  replay: {
    get(input: InputOf<'replay:get'>): Promise<ReplayData | null>;
    exportText(input: InputOf<'replay:export'>): Promise<ExportResult>;
  };
  data: {
    backup(): Promise<ExportResult & { sizeBytes: number | null }>;
    restore(): Promise<RestoreResult>;
  };
  settings: { get(): Promise<AppSettings>; update(input: InputOf<'settings:update'>): Promise<AppSettings> };
  onEvent(listener: (event: AppEvent) => void): () => void;
}

export { Channels } from './channels.js';
