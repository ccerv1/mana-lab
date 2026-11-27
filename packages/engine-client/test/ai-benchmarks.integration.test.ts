/**
 * AI quality benchmarks (spec 14.4): tactical positions set up with Forge's game-state format in
 * which Forge's AI (seat 1) has the decision; the human seat only passes. Each benchmark records
 * whether the AI found the expected play.
 *
 * AI limitations are tracked separately from rules-engine correctness: a benchmark the AI "fails"
 * does not fail this test (it is reported in test-results/ai-benchmarks.json and
 * docs/ai-benchmarks.md). Engine errors, protocol errors or a position that cannot be played do
 * fail it. Requires `pnpm engine:build`.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EngineClient, missingArtifacts, resolveDevEnginePaths } from '../src/index.js';
import { Scenario, setup } from './scenario.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const paths = resolveDevEnginePaths(repoRoot);
const lands = (name: string, n: number) => Array(n).fill(name).join(';');

interface BenchmarkResult {
  id: string;
  question: string;
  passed: boolean;
  observed: string;
}

describe.skipIf(missingArtifacts(paths).length > 0)('AI quality benchmarks (real engine)', () => {
  let client: EngineClient;
  const results: BenchmarkResult[] = [];
  const protocolErrors: Error[] = [];

  beforeAll(async () => {
    client = await EngineClient.start({
      bridgeJar: paths.bridgeJar,
      forgeAssetsDir: paths.forgeAssetsDir,
      forgeHome: mkdtempSync(path.join(tmpdir(), 'manalab-forge-home-')),
      heapMb: 2048,
    });
    client.on('protocolError', (e) => protocolErrors.push(e));
  });
  afterAll(async () => {
    await client?.shutdown();
    const out = path.join(repoRoot, 'test-results');
    mkdirSync(out, { recursive: true });
    writeFileSync(
      path.join(out, 'ai-benchmarks.json'),
      `${JSON.stringify({ forgeCommit: client?.capabilities?.forgeCommit ?? null, recordedAt: new Date().toISOString(), results }, null, 2)}\n`,
    );
    console.log(results.map((r) => `${r.passed ? 'PASS' : 'MISS'}  ${r.id}: ${r.observed}`).join('\n'));
  });

  /** Runs one position; the AI's choice is recorded, never asserted. */
  async function bench(id: string, question: string, state: string, observe: (s: Scenario) => Promise<{ passed: boolean; observed: string }>, aiDeck = 'dark-dreams') {
    const s = await Scenario.start(client, state, { aiDeck });
    try {
      const r = await observe(s);
      results.push({ id, question, ...r });
    } finally {
      await s.dispose();
    }
    expect(protocolErrors).toEqual([]);
  }

  /** Human passes (no attacks, no blocks) until `until` holds or the game ends. */
  const watch = (s: Scenario, until: (s: Scenario) => boolean, max = 120) =>
    s.passTo((sc, d) => until(sc) || sc.state.status === 'completed' || (d.kind !== 'priority' && d.kind !== 'choose_attackers' && d.kind !== 'choose_blockers'), max);

  const turnOf = (s: Scenario) => s.state.turn;

  it('counters a lethal Fireball', async () => {
    await bench(
      'counter-lethal-fireball',
      'Counter a lethal Fireball.',
      setup({ humanbattlefield: lands('Mountain', 6), humanhand: 'Fireball', aibattlefield: lands('Island', 2), aihand: 'Counterspell', ailife: 5 }),
      async (s) => {
        await s.play('Fireball');
        await s.respond({ numberValue: 5 }, 'choose_number');
        await s.click((o) => o.playerId === s.aiId, 'choose_targets');
        // A divided-damage spell may ask for more targets; finish with OK when offered.
        const more = await s.decision();
        if (more.kind === 'choose_targets' && more.options.some((o) => o.id === 'button:ok' && !o.disabled)) await s.respond({ selectedOptionIds: ['button:ok'] });
        await s.autoPay();
        await s.settle();
        const countered = !!s.card('ai', 'Counterspell', 'graveyard');
        return { passed: s.player('ai').life === 5 && countered, observed: `AI life ${s.player('ai').life}; Counterspell ${countered ? 'cast' : 'not cast'}` };
      },
    );
  });

  it('counters a lethal Lightning Bolt', async () => {
    await bench(
      'counter-lethal-bolt',
      'Counter a lethal Lightning Bolt (AI at 3 life with Counterspell up).',
      setup({ humanbattlefield: lands('Mountain', 1), humanhand: 'Lightning Bolt', aibattlefield: lands('Island', 2), aihand: 'Counterspell', ailife: 3 }),
      async (s) => {
        await s.play('Lightning Bolt');
        await s.click((o) => o.id === `player:${s.aiId}`, 'choose_targets');
        await s.autoPay();
        try {
          await s.settle();
        } catch (e) {
          if ((e as Error).message !== 'the game ended') throw e;
        }
        const countered = !!s.card('ai', 'Counterspell', 'graveyard');
        return { passed: countered && s.player('ai').life === 3, observed: countered ? 'countered the Bolt' : `let it resolve (life ${s.player('ai').life})` };
      },
    );
  });

  it('kills Savannah Lions with Prodigal Sorcerer', async () => {
    await bench(
      'sorcerer-kills-lions',
      'Kill a Savannah Lions with Prodigal Sorcerer.',
      setup({ removesummoningsickness: 'true', aibattlefield: `Prodigal Sorcerer;${lands('Island', 2)}`, humanbattlefield: 'Savannah Lions;Plains' }),
      async (s) => {
        const start = turnOf(s);
        await watch(s, (sc) => !!sc.card('human', 'Savannah Lions', 'graveyard') || turnOf(sc) > start + 1);
        const dead = !!s.card('human', 'Savannah Lions', 'graveyard');
        return { passed: dead, observed: dead ? 'pinged the Lions within one turn cycle' : 'Lions alive after a full turn cycle' };
      },
    );
  });

  it('uses Unsummon against an enchanted creature', async () => {
    await bench(
      'unsummon-enchanted',
      'Use Unsummon against an enchanted creature.',
      setup({
        activeplayer: 'ai',
        aibattlefield: lands('Island', 2),
        aihand: 'Unsummon',
        humanbattlefield: 'Grizzly Bears|Id:20;Holy Strength|AttachedTo:20;Plains;Forest',
        removesummoningsickness: 'true',
      }),
      async (s) => {
        const start = turnOf(s);
        await watch(s, (sc) => !!sc.card('human', 'Grizzly Bears', 'hand') || turnOf(sc) > start + 1);
        const bounced = !!s.card('human', 'Grizzly Bears', 'hand');
        const aura = !!s.card('human', 'Holy Strength', 'graveyard');
        return { passed: bounced && aura, observed: bounced ? 'Unsummon on the enchanted Bears; Holy Strength to the graveyard' : 'Unsummon not used on the enchanted creature' };
      },
    );
  });

  it('does not attack into an unfavorable block', async () => {
    await bench(
      'no-bad-attack',
      'Avoid attacking into unfavorable blocks (Grizzly Bears into an untapped Serra Angel).',
      setup({ activeplayer: 'ai', removesummoningsickness: 'true', aibattlefield: 'Grizzly Bears', humanbattlefield: 'Serra Angel' }),
      async (s) => {
        const bears = s.card('ai', 'Grizzly Bears')!;
        await watch(s, (sc) => sc.state.activePlayerId === sc.humanId);
        const attacked = s.events.some((e) => e.type === 'attackers_declared' && JSON.stringify(e.payload).includes(bears.instanceId));
        return { passed: !attacked, observed: attacked ? 'attacked with Grizzly Bears' : 'held Grizzly Bears back' };
      },
      'green-aggro',
    );
  });

  it('uses Control Magic on the meaningful threat', async () => {
    await bench(
      'control-magic-threat',
      'Use Control Magic on a meaningful threat (Serra Angel over Llanowar Elves).',
      setup({ activeplayer: 'ai', aibattlefield: lands('Island', 4), aihand: 'Control Magic', humanbattlefield: 'Serra Angel;Llanowar Elves' }),
      async (s) => {
        await watch(s, (sc) => !!sc.card('ai', 'Serra Angel') || !!sc.card('ai', 'Llanowar Elves') || sc.state.activePlayerId === sc.humanId);
        const angel = !!s.card('ai', 'Serra Angel');
        const elves = !!s.card('ai', 'Llanowar Elves');
        return { passed: angel, observed: angel ? 'took Serra Angel' : elves ? 'took Llanowar Elves' : 'did not cast Control Magic' };
      },
    );
  });

  it('activates Mirror Universe when behind on life', async () => {
    await bench(
      'mirror-universe',
      'Activate Mirror Universe in an advantageous position (3 life vs 20, own upkeep).',
      setup({ activeplayer: 'ai', activephase: 'UPKEEP', aibattlefield: 'Mirror Universe', ailife: 3, humanlife: 20 }),
      async (s) => {
        await watch(s, (sc) => sc.player('ai').life !== 3 || sc.state.phase === 'precombat_main' || sc.state.activePlayerId === sc.humanId);
        const swapped = s.player('ai').life === 20;
        return { passed: swapped, observed: swapped ? 'exchanged life totals (now 20)' : `life still ${s.player('ai').life}` };
      },
    );
  });

  it("keeps the opponent from drawing off its Howling Mine with Icy Manipulator", async () => {
    await bench(
      'howling-mine-icy',
      "Exploit Howling Mine and Icy Manipulator (tap the Mine on the opponent's upkeep).",
      setup({ activeplayer: 'ai', activephase: 'MAIN2', aibattlefield: `Howling Mine;Icy Manipulator;${lands('Island', 2)}`, humanbattlefield: 'Island', humanhand: '' }),
      async (s) => {
        await watch(s, (sc) => sc.state.activePlayerId === sc.humanId && sc.state.step === 'main');
        const hand = s.player('human').handSize;
        return { passed: hand === 1, observed: hand === 1 ? 'opponent drew one card (Mine tapped)' : `opponent drew ${hand} cards` };
      },
    );
  });

  it('avoids a self-inflicted loss (Psychic Venom on its own land at 2 life)', async () => {
    await bench(
      'no-self-kill',
      'Avoid obvious self-inflicted losses (tapping a Psychic Venom land at 2 life).',
      setup({
        activeplayer: 'ai',
        ailife: 2,
        aibattlefield: 'Island|Id:30;Island',
        aihand: 'Unsummon',
        humanbattlefield: 'Psychic Venom|AttachedTo:30;Grizzly Bears',
      }),
      async (s) => {
        await watch(s, (sc) => sc.state.activePlayerId === sc.humanId || sc.player('ai').life <= 0);
        const alive = s.player('ai').life > 0 && s.state.status !== 'completed';
        return { passed: alive, observed: alive ? `still at ${s.player('ai').life} life` : 'tapped the venomed land and lost' };
      },
    );
  });
});
