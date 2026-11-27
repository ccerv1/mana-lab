import type { CatalogCard } from '@mana-lab/domain';

/** Functional role tags (spec 10.4). A card may have several. Descriptive only. */
export const CARD_ROLES = [
  'threat',
  'removal',
  'countermagic',
  'card_draw',
  'card_selection',
  'mana_acceleration',
  'mana_denial',
  'discard',
  'finisher',
  'combat_trick',
  'board_control',
  'combo_piece',
  'utility',
] as const;
export type CardRole = (typeof CARD_ROLES)[number];

export const ROLE_LABELS: Record<CardRole, string> = {
  threat: 'Threat',
  removal: 'Removal',
  countermagic: 'Countermagic',
  card_draw: 'Card draw',
  card_selection: 'Card selection',
  mana_acceleration: 'Mana acceleration',
  mana_denial: 'Mana denial',
  discard: 'Discard',
  finisher: 'Finisher',
  combat_trick: 'Combat trick',
  board_control: 'Board control',
  combo_piece: 'Combo piece',
  utility: 'Utility',
};

type RoleInput = Pick<CatalogCard, 'apis' | 'typeLine' | 'isLand' | 'isCreature' | 'power' | 'manaValue' | 'mana' | 'oracleText'>;

const has = (apis: readonly string[], ...names: string[]) => names.some((n) => apis.includes(n));
const hasPrefix = (apis: readonly string[], prefix: string) => apis.some((a) => a.startsWith(prefix));

/**
 * Rules-based roles from Forge's script data (ability types, card types, stats). Intentionally
 * simple and explainable; curated tags and the user's overrides refine them.
 */
export function classifyRoles(c: RoleInput): CardRole[] {
  const roles = new Set<CardRole>();
  const apis = c.apis;
  const type = c.typeLine ?? '';
  const power = Number.parseInt(c.power ?? '', 10);

  if (has(apis, 'Counter')) roles.add('countermagic');
  if (
    has(apis, 'Destroy', 'DealDamage', 'GainControl', 'Sacrifice') ||
    hasPrefix(apis, 'ChangeZone:Battlefield>Exile') ||
    hasPrefix(apis, 'ChangeZone:Battlefield>Hand') ||
    hasPrefix(apis, 'ChangeZone:Battlefield>Library') ||
    hasPrefix(apis, 'ChangeZone:Battlefield>Graveyard')
  ) {
    roles.add('removal');
  }
  if (has(apis, 'DestroyAll', 'DamageAll', 'ChangeZoneAll', 'TapAll') || (has(apis, 'Tap') && !c.isCreature)) {
    roles.add('board_control');
  }
  if (has(apis, 'Draw')) roles.add('card_draw');
  if (has(apis, 'Dig', 'Scry', 'Surveil', 'RearrangeTopOfLibrary') || hasPrefix(apis, 'ChangeZone:Library>Hand')) {
    roles.add('card_selection');
  }
  if (has(apis, 'Discard') && /target (player|opponent)|each opponent/i.test(c.oracleText ?? '')) roles.add('discard');
  if (!c.isLand && (c.mana.ritual || (c.mana.tapAbility && c.mana.produces !== ''))) roles.add('mana_acceleration');
  if (/\bInstant\b/.test(type) && has(apis, 'Pump', 'PumpAll')) roles.add('combat_trick');
  if (c.isCreature && Number.isFinite(power)) {
    if (power >= 5) roles.add('finisher');
    if (power >= 3 || c.manaValue >= 4) roles.add('threat');
  }
  return [...roles];
}

/**
 * Hand-curated tags for the cards of the bundled decks, where script data alone is not enough
 * (repeatable damage engines, tempo bounce, symmetric draw, combo pieces). Users can override any tag.
 */
export const CURATED_ROLES: Record<string, CardRole[]> = {
  'Psychic Venom': ['threat', 'mana_denial'],
  'Power Sink': ['countermagic', 'mana_denial'],
  'Mana Short': ['mana_denial'],
  'Icy Manipulator': ['board_control', 'mana_denial'],
  Twiddle: ['utility', 'mana_denial'],
  'Phantasmal Terrain': ['utility', 'mana_denial'],
  'Prodigal Sorcerer': ['removal', 'threat'],
  'Pirate Ship': ['threat', 'removal'],
  'Unstable Mutation': ['threat', 'combat_trick'],
  Unsummon: ['removal'],
  'Ray of Command': ['removal', 'combat_trick'],
  Flood: ['board_control'],
  'Maze of Ith': ['board_control'],
  'Howling Mine': ['card_draw'],
  'Wheel of Fortune': ['card_draw', 'combo_piece'],
  'Underworld Dreams': ['threat', 'combo_piece'],
  'Mirror Universe': ['finisher', 'combo_piece'],
  'Ivory Tower': ['utility'],
  Fork: ['utility', 'combo_piece'],
  'Copy Artifact': ['utility'],
  Recall: ['card_selection'],
  "Lim-Dûl's Vault": ['card_selection'],
  'Demonic Tutor': ['card_selection'],
  'Mystical Tutor': ['card_selection'],
  Brainstorm: ['card_draw', 'card_selection'],
  Fireball: ['removal', 'finisher'],
  'Hymn to Tourach': ['discard'],
  'Mind Twist': ['discard'],
  'Psychic Purge': ['removal'],
  'Zephyr Falcon': ['threat'],
  'Azure Drake': ['threat'],
  'Bazaar of Baghdad': ['card_selection'],
};

/** Final roles: rules + curated, then the user's explicit additions and removals. */
export function effectiveRoles(rules: readonly string[], curated: readonly string[], overrides: ReadonlyArray<{ role: string; present: boolean }>): CardRole[] {
  const set = new Set<string>([...rules, ...curated]);
  for (const o of overrides) {
    if (o.present) set.add(o.role);
    else set.delete(o.role);
  }
  return CARD_ROLES.filter((r) => set.has(r));
}
