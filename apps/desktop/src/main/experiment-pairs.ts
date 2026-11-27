/** The matchups an experiment plays (spec 11.1): one pair, every pair, or variants x opponents. */
export function experimentPairs(p: {
  mode: 'head_to_head' | 'round_robin' | 'variant_comparison';
  deckVersionAId?: string | undefined;
  deckVersionBId?: string | undefined;
  deckVersionIds?: string[] | undefined;
  opponentVersionIds?: string[] | undefined;
}): Array<[string, string]> {
  if (p.mode === 'head_to_head') {
    if (!p.deckVersionAId || !p.deckVersionBId) throw new Error('Choose two decks');
    return [[p.deckVersionAId, p.deckVersionBId]];
  }
  const decks = [...new Set(p.deckVersionIds ?? [])];
  if (p.mode === 'round_robin') {
    if (decks.length < 3) throw new Error('A round robin needs at least three decks');
    const out: Array<[string, string]> = [];
    for (let i = 0; i < decks.length; i++) for (let j = i + 1; j < decks.length; j++) out.push([decks[i]!, decks[j]!]);
    return out;
  }
  const opponents = [...new Set(p.opponentVersionIds ?? [])].filter((o) => !decks.includes(o));
  if (decks.length < 1 || opponents.length < 1) throw new Error('Choose at least one variant and one opponent');
  return decks.flatMap((v) => opponents.map((o) => [v, o] as [string, string]));
}
