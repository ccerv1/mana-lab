/**
 * Spec 20.2: card interactions from the owner's decks, driven through the bridge against the real
 * Forge engine. Each scenario sets up a board with Forge's game-state format, performs the human's
 * actions with options Forge offers, and checks Forge's result. Requires `pnpm engine:build`.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EngineClient, missingArtifacts, resolveDevEnginePaths } from '../src/index.js';
import { Scenario, setup } from './scenario.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const paths = resolveDevEnginePaths(repoRoot);
const lands = (name: string, n: number) => Array(n).fill(name).join(';');

describe.skipIf(missingArtifacts(paths).length > 0)('card interaction scenarios (real engine)', () => {
  let client: EngineClient;
  let s: Scenario | null = null;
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
  afterEach(async () => {
    await s?.dispose();
    s = null;
  });
  afterAll(async () => {
    await client?.shutdown();
  });

  it('Psychic Venom: tapping the enchanted land with Twiddle deals 2 damage to its controller', async () => {
    s = await Scenario.start(
      client,
      setup({
        humanbattlefield: `${lands('Island', 2)};Psychic Venom|AttachedTo:10`,
        aibattlefield: 'Island|Id:10',
        humanhand: 'Twiddle',
      }),
    );
    const venom = s.card('human', 'Psychic Venom')!;
    expect(venom.attachedTo).toBeDefined();
    await s.play('Twiddle');
    await s.click((o) => o.cardInstanceId === venom.attachedTo, 'choose_targets');
    await s.autoPay();
    await s.passUntil((sc, d) => d.kind !== 'priority' || sc.state.stack.length === 0);
    // Twiddle asks whether to tap or untap when it resolves.
    const d = await s.decision();
    if (d.kind !== 'priority') await s.click(/^tap$/i);
    await s.resolveStack();
    expect(s.state.players.find((p) => p.id === s!.aiId)!.battlefield.find((c) => c.instanceId === venom.attachedTo)?.tapped).toBe(true);
    expect(s.player('ai').life).toBe(18);
  });

  it('Underworld Dreams + Wheel of Fortune: the opponent takes 1 damage per card drawn', async () => {
    s = await Scenario.start(
      client,
      setup({
        humanbattlefield: `Underworld Dreams;${lands('Mountain', 3)}`,
        humanhand: 'Wheel of Fortune',
        aihand: lands('Swamp', 2),
      }),
    );
    await s.play('Wheel of Fortune');
    await s.autoPay();
    await s.resolveStack();
    expect(s.player('ai').handSize).toBe(7);
    expect(s.player('ai').life).toBe(13);
    expect(s.player('human').life).toBe(20); // Dreams only punishes opponents
  });

  it('Bazaar of Baghdad: draw two, then discard three; it produces no mana', async () => {
    s = await Scenario.start(
      client,
      setup({
        humanbattlefield: 'Bazaar of Baghdad',
        humanhand: 'Counterspell;Lightning Bolt;Brainstorm',
      }),
    );
    await s.play('Bazaar of Baghdad');
    // The ability resolves (draw two), then Forge asks for three cards to discard.
    await s.passUntil((_sc, d) => d.kind !== 'priority');
    for (let i = 0; i < 3; i++) {
      const pick = await s.decision();
      if (pick.interaction === 'dialog') {
        await s.respond({ selectedOptionIds: pick.options.slice(0, Math.max(1, pick.minSelections ?? 3)).map((o) => o.id) });
        break;
      }
      await s.click((o) => o.id.startsWith('card:') && !o.label.startsWith('unselect'));
    }
    let after = await s.decision();
    if (after.kind !== 'priority') {
      await s.click('button:ok');
      after = await s.decision();
    }
    await s.resolveStack();
    expect(s.player('human').handSize).toBe(2);
    expect(s.player('human').graveyard).toHaveLength(3);
    expect(Object.values(s.player('human').manaPool).every((n) => n === 0)).toBe(true);
  });

  it('Fork copies Lightning Bolt; the copy can keep or change targets', async () => {
    s = await Scenario.start(
      client,
      setup({
        humanbattlefield: lands('Mountain', 3),
        humanhand: 'Lightning Bolt;Fork',
      }),
    );
    await s.play('Lightning Bolt');
    await s.click((o) => o.id === `player:${s!.aiId}`, 'choose_targets');
    await s.autoPay();
    // The caster keeps priority: Fork the Bolt on the stack.
    await s.play('Fork');
    const target = await s.decision();
    if (target.interaction === 'dialog') await s.respond({ selectedOptionIds: [target.options.find((o) => o.label.includes('Lightning Bolt'))!.id] });
    else await s.click('Lightning Bolt', 'choose_targets');
    await s.autoPay();
    // Resolve, keeping the copy's target when Forge asks.
    for (let i = 0; i < 20; i++) {
      const d = await s.decision();
      if (d.kind === 'priority' && s.state.stack.length === 0) break;
      if (d.kind === 'priority') await s.click('button:ok');
      else if (d.kind === 'confirm') await s.respond(d.interaction === 'dialog' ? { confirmed: false } : { selectedOptionIds: ['button:cancel'] });
      else if (d.kind === 'choose_targets') await s.click((o) => o.id === `player:${s!.aiId}`);
      else await s.respond({ selectedOptionIds: [d.options[0]!.id] });
    }
    expect(s.player('ai').life).toBe(14);
  });

  it("Fork copying the opponent's Counterspell counters it, so the original spell resolves", async () => {
    // A lethal Fireball is a spell Forge's AI counters (docs/ai-benchmarks.md; it lets a lethal
    // Lightning Bolt resolve instead).
    s = await Scenario.start(
      client,
      setup({ humanbattlefield: lands('Mountain', 6), humanhand: 'Fireball;Fork', aibattlefield: lands('Island', 2), aihand: 'Counterspell', ailife: 3 }),
    );
    await s.play('Fireball');
    await s.respond({ numberValue: 3 }, 'choose_number');
    await s.click((o) => o.playerId === s!.aiId, 'choose_targets');
    const more = await s.decision();
    if (more.kind === 'choose_targets' && more.options.some((o) => o.id === 'button:ok' && !o.disabled)) await s.respond({ selectedOptionIds: ['button:ok'] });
    await s.autoPay();
    await s.passTo((sc, d) => d.kind === 'priority' && sc.state.stack.length >= 2);
    const counter = s.state.stack.find((i) => i.controllerId === s!.aiId && (i.description ?? '').includes('Counterspell'));
    expect(counter, 'the AI countered the lethal Fireball').toBeDefined();
    await s.play('Fork');
    const target = await s.decision();
    // The AI's Counterspell on the stack ("Counterspell (id) - Counter Fireball"), not Fork's own entry.
    const pick = (d: typeof target) => d.options.find((o) => !o.disabled && (o.id === `stack:${counter!.id}` || o.label.startsWith('Counterspell')));
    if (target.interaction === 'dialog') await s.respond({ selectedOptionIds: [pick(target)!.id] });
    else await s.click((o) => o === pick(target), 'choose_targets');
    await s.autoPay();
    // Resolve: the copy of Counterspell gets a new target, the AI's Counterspell.
    let retargeted = false;
    for (let i = 0; i < 30; i++) {
      let d;
      try {
        d = await s.decision();
      } catch (e) {
        if ((e as Error).message === 'the game ended') break;
        throw e;
      }
      if (d.kind === 'priority' && s.state.stack.length === 0) break;
      if (d.kind === 'priority') await s.click('button:ok');
      else if (d.kind === 'confirm') await s.respond(d.interaction === 'dialog' ? { confirmed: true } : { selectedOptionIds: ['button:ok'] });
      else if ((d.kind === 'choose_targets' || d.kind === 'choose_option') && pick(d)) {
        // Forge asks for the copy's new target ("Select target card" over the stack).
        retargeted = true;
        if (d.interaction === 'dialog') await s.respond({ selectedOptionIds: [pick(d)!.id] });
        else await s.click((o) => o === pick(d));
      } else await s.respond({ selectedOptionIds: [d.options[0]!.id] });
    }
    expect(retargeted, 'Forge offered a new target for the copy').toBe(true);
    // The AI's Counterspell was countered by the copy: the Fireball resolved for 3.
    expect(s.player('ai').life).toBeLessThanOrEqual(0);
    expect(s.card('ai', 'Counterspell', 'graveyard')).toBeDefined();
  });

  it('Control Magic: the enchanted creature changes controller', async () => {
    s = await Scenario.start(client, setup({ humanbattlefield: lands('Island', 4), humanhand: 'Control Magic', aibattlefield: 'Grizzly Bears' }));
    const bears = s.card('ai', 'Grizzly Bears')!;
    await s.play('Control Magic');
    await s.click((o) => o.cardInstanceId === bears.instanceId, 'choose_targets');
    await s.settle();
    expect(s.card('human', 'Grizzly Bears')?.controllerId).toBe(s.humanId);
    expect(s.card('ai', 'Grizzly Bears')).toBeUndefined();
  });

  it('Flood offers only creatures without flying as targets', async () => {
    s = await Scenario.start(client, setup({ humanbattlefield: `Flood;${lands('Island', 2)}`, aibattlefield: 'Grizzly Bears;Serra Angel' }));
    const bears = s.card('ai', 'Grizzly Bears')!;
    const angel = s.card('ai', 'Serra Angel')!;
    await s.play('Flood');
    const d = await s.decision();
    expect(d.kind).toBe('choose_targets');
    const targets = d.options.flatMap((o) => (o.cardInstanceId ? [o.cardInstanceId] : []));
    expect(targets).toContain(bears.instanceId);
    expect(targets).not.toContain(angel.instanceId);
    await s.click((o) => o.cardInstanceId === bears.instanceId);
    await s.settle();
    expect(s.card('ai', 'Grizzly Bears')?.tapped).toBe(true);
  });

  it('Mirror Universe exchanges life totals during its controller’s upkeep', async () => {
    s = await Scenario.start(client, setup({ activephase: 'UPKEEP', humanlife: 5, ailife: 20, humanbattlefield: 'Mirror Universe' }));
    await s.play('Mirror Universe');
    await s.settle();
    expect(s.player('human').life).toBe(20);
    expect(s.player('ai').life).toBe(5);
    expect(s.card('human', 'Mirror Universe', 'graveyard')).toBeDefined(); // sacrificed as a cost
  });

  it('Recall: discard X cards, return X cards from the graveyard, exile Recall', async () => {
    s = await Scenario.start(
      client,
      setup({ humanbattlefield: lands('Island', 4), humanhand: 'Recall;Lightning Bolt;Psychic Venom', humangraveyard: 'Counterspell;Fireball' }),
    );
    await s.play('Recall');
    await s.respond({ numberValue: 1 }, 'choose_number');
    await s.settle(async (d) => {
      const label = (o: { label: string }) => o.label;
      if (d.options.some((o) => /Lightning Bolt/.test(label(o))) && /discard/i.test(d.prompt)) {
        await s!.choose('Lightning Bolt');
        return true;
      }
      if (d.options.some((o) => /Counterspell/.test(label(o)))) {
        await s!.choose('Counterspell');
        return true;
      }
      if (d.kind === 'choose_cards' && d.interaction === 'prompt') {
        const ok = d.options.find((o) => o.id === 'button:ok' && !o.disabled);
        if (ok) await s!.click('button:ok');
        else await s!.click((o) => o.label.includes('Lightning Bolt') || o.label.includes('Counterspell'));
        return true;
      }
      return false;
    });
    const me = s.player('human');
    expect(me.exile.map((c) => c.name)).toContain('Recall');
    expect(me.hand?.map((c) => c.name).sort()).toEqual(['Counterspell', 'Psychic Venom']);
    expect(me.graveyard.map((c) => c.name).sort()).toEqual(['Fireball', 'Lightning Bolt']);
  });

  it('Copy Artifact enters as a copy of an artifact and is still an enchantment', async () => {
    s = await Scenario.start(client, setup({ humanbattlefield: lands('Island', 2), humanhand: 'Copy Artifact', aibattlefield: 'Sol Ring' }));
    await s.play('Copy Artifact');
    await s.settle(async (d) => {
      if (d.options.some((o) => o.label.includes('Sol Ring'))) {
        await s!.choose('Sol Ring');
        return true;
      }
      return false;
    });
    const copy = s.card('human', 'Sol Ring');
    expect(copy).toBeDefined();
    expect(copy?.typeLine).toMatch(/Enchantment/);
    expect(copy?.typeLine).toMatch(/Artifact/);
  });

  it('Maze of Ith untaps an attacking creature and prevents its combat damage; it makes no mana', async () => {
    s = await Scenario.start(client, setup({ removesummoningsickness: 'true', humanbattlefield: 'Grizzly Bears;Maze of Ith' }));
    const bears = s.card('human', 'Grizzly Bears')!;
    const attack = await s.passTo((_sc, d) => d.kind === 'choose_attackers');
    await s.respond({ selectedOptionIds: [`card:${bears.instanceId}`, 'button:ok'] });
    expect(attack.kind).toBe('choose_attackers');
    await s.passTo((sc, d) => d.kind === 'priority' && sc.state.step === 'declare_attackers');
    await s.play('Maze of Ith');
    await s.click((o) => o.cardInstanceId === bears.instanceId, 'choose_targets');
    await s.settle();
    expect(s.card('human', 'Grizzly Bears')?.tapped).toBe(false);
    await s.passTo((sc) => sc.state.phase === 'postcombat_main');
    expect(s.player('ai').life).toBe(20);
    expect(Object.values(s.player('human').manaPool).every((n) => n === 0)).toBe(true);
  });

  it('Pirate Ship cannot attack unless the defending player controls an Island', async () => {
    s = await Scenario.start(client, setup({ removesummoningsickness: 'true', humanbattlefield: `Pirate Ship;${lands('Island', 3)}`, aibattlefield: lands('Swamp', 2) }));
    const ship = s.card('human', 'Pirate Ship')!;
    const d = await s.passTo((sc, x) => x.kind === 'choose_attackers' || sc.state.phase === 'postcombat_main');
    if (d.kind === 'choose_attackers') expect(d.options.some((o) => o.cardInstanceId === ship.instanceId)).toBe(false);
    // Either way the ship never attacked.
    expect(s.events.some((e) => e.type === 'attackers_declared' && JSON.stringify(e.payload).includes(ship.instanceId))).toBe(false);
  });

  it('Phantasmal Terrain turning the opponent’s land into an Island lets Pirate Ship attack', async () => {
    s = await Scenario.start(
      client,
      setup({ removesummoningsickness: 'true', humanbattlefield: `Pirate Ship;${lands('Island', 3)}`, aibattlefield: lands('Swamp', 2), humanhand: 'Phantasmal Terrain' }),
    );
    const ship = s.card('human', 'Pirate Ship')!;
    const swamp = s.card('ai', 'Swamp')!;
    await s.play('Phantasmal Terrain');
    await s.click((o) => o.cardInstanceId === swamp.instanceId, 'choose_targets');
    await s.settle(async (d) => {
      if (d.options.some((o) => o.label === 'Island')) {
        await s!.choose((o) => o.label === 'Island');
        return true;
      }
      return false;
    });
    expect(s.state.players.find((p) => p.id === s!.aiId)!.battlefield.find((c) => c.instanceId === swamp.instanceId)?.typeLine).toMatch(/Island/);
    const d = await s.passTo((_sc, x) => x.kind === 'choose_attackers');
    expect(d.options.some((o) => o.cardInstanceId === ship.instanceId)).toBe(true);
  });

  it('Unstable Mutation puts a -1/-1 counter on the creature at its controller’s upkeep', async () => {
    s = await Scenario.start(
      client,
      setup({ activeplayer: 'ai', activephase: 'END_OF_TURN', humanbattlefield: 'Grizzly Bears|Id:1;Unstable Mutation|AttachedTo:1' }),
    );
    await s.passTo((sc) => sc.state.activePlayerId === sc.humanId && sc.state.step === 'main');
    const bears = s.card('human', 'Grizzly Bears')!;
    expect(Object.values(bears.counters ?? {})).toEqual([1]);
    expect([bears.power, bears.toughness]).toEqual([4, 4]); // 2/2 +3/+3 with one -1/-1 counter
  });

  it('Ray of Command: temporary control with haste, returned at end of turn', async () => {
    s = await Scenario.start(client, setup({ humanbattlefield: lands('Island', 4), humanhand: 'Ray of Command', aibattlefield: 'Grizzly Bears|Tapped' }));
    const bears = s.card('ai', 'Grizzly Bears')!;
    await s.play('Ray of Command');
    await s.click((o) => o.cardInstanceId === bears.instanceId, 'choose_targets');
    await s.settle();
    const stolen = s.card('human', 'Grizzly Bears')!;
    expect(stolen.controllerId).toBe(s.humanId);
    expect(stolen.tapped).toBe(false);
    await s.passTo((_sc, d) => d.kind === 'choose_attackers');
    await s.respond({ selectedOptionIds: [`card:${stolen.instanceId}`, 'button:ok'] });
    await s.passTo((sc) => sc.state.phase === 'postcombat_main');
    expect(s.player('ai').life).toBe(18);
    await s.passTo((sc) => sc.state.activePlayerId === sc.aiId);
    expect(s.card('ai', 'Grizzly Bears')).toBeDefined();
    expect(s.card('human', 'Grizzly Bears')).toBeUndefined();
  });

  it('Trample damage assignment: Forge rejects damage past a blocker without lethal, then applies a valid split', async () => {
    s = await Scenario.start(
      client,
      setup({ removesummoningsickness: 'true', humanbattlefield: 'Colossal Dreadmaw', aibattlefield: 'Grizzly Bears', ailife: 6 }),
      { aiDeck: 'green-aggro' },
    );
    const wurm = s.card('human', 'Colossal Dreadmaw')!;
    await s.passTo((_sc, d) => d.kind === 'choose_attackers');
    await s.respond({ selectedOptionIds: [`card:${wurm.instanceId}`, 'button:ok'] });
    // Facing lethal trample damage, Forge's AI blocks with the Bears; the attacker then assigns.
    const d = await s.passTo((_sc, x) => x.kind === 'assign_damage' || _sc.state.phase === 'postcombat_main');
    expect(d.kind, 'the AI blocked and Forge asked for the damage assignment').toBe('assign_damage');
    expect(d.metadata.manualAssignmentSupported).toBe(true);
    expect(d.metadata.targets).toEqual(['t0', 'defender']);
    expect((d.metadata.lethal as Record<string, number>).t0).toBe(2);
    // All six to the player skips the blocker's lethal damage: Forge's order rule rejects it.
    await expect(s.respond({ assignments: { t0: 0, defender: 6 } }, 'assign_damage')).rejects.toThrow(/only after Grizzly Bears has lethal damage/);
    await s.respond({ assignments: { t0: 2, defender: 4 } }, 'assign_damage');
    await s.passTo((sc) => sc.state.phase === 'postcombat_main');
    expect(s.player('ai').life).toBe(2);
    expect(s.card('ai', 'Grizzly Bears', 'graveyard')).toBeDefined();
  });

  it('Howling Mine tapped by Icy Manipulator during upkeep gives no extra card', async () => {
    s = await Scenario.start(client, setup({ activephase: 'UPKEEP', humanbattlefield: 'Howling Mine;Icy Manipulator;Island', humanhand: '' }));
    const mine = s.card('human', 'Howling Mine')!;
    await s.play('Icy Manipulator');
    await s.click((o) => o.cardInstanceId === mine.instanceId, 'choose_targets');
    await s.settle();
    expect(s.card('human', 'Howling Mine')?.tapped).toBe(true);
    await s.passTo((sc) => sc.state.step === 'main');
    expect(s.player('human').handSize).toBe(1);
  });

  it('Howling Mine left untapped gives an extra card in the draw step', async () => {
    s = await Scenario.start(client, setup({ activephase: 'UPKEEP', humanbattlefield: 'Howling Mine;Island', humanhand: '' }));
    await s.passTo((sc) => sc.state.step === 'main');
    expect(s.player('human').handSize).toBe(2);
  });

  it('Power Sink on a spell the opponent cannot pay for taps their lands, triggering Psychic Venom', async () => {
    s = await Scenario.start(
      client,
      setup({
        activeplayer: 'ai',
        activephase: 'MAIN1',
        aibattlefield: 'Forest|Id:10;Forest;Forest',
        aihand: 'Grizzly Bears',
        humanbattlefield: `Psychic Venom|AttachedTo:10;${lands('Island', 3)}`,
        humanhand: 'Power Sink',
      }),
      { aiDeck: 'green-aggro' },
    );
    await s.passTo((sc, d) => d.kind === 'priority' && sc.state.stack.length > 0);
    await s.play('Power Sink');
    await s.respond({ numberValue: 2 }, 'choose_number');
    await s.settle(async (d) => {
      if (d.options.some((o) => o.label.includes('Grizzly Bears'))) {
        await s!.choose('Grizzly Bears');
        return true;
      }
      return false;
    });
    expect(s.card('ai', 'Grizzly Bears', 'graveyard')).toBeDefined();
    expect(s.player('ai').battlefield.filter((c) => c.name === 'Forest').every((c) => c.tapped)).toBe(true);
    // Venom dealt its 2 damage once: when the enchanted Forest became tapped (for the Bears or by Power Sink).
    expect(s.player('ai').life).toBe(18);
  });

  it('Counterspell counters the opponent’s spell', async () => {
    s = await Scenario.start(
      client,
      setup({ activeplayer: 'ai', activephase: 'MAIN1', aibattlefield: lands('Forest', 2), aihand: 'Grizzly Bears', humanbattlefield: lands('Island', 2), humanhand: 'Counterspell' }),
      { aiDeck: 'green-aggro' },
    );
    await s.passTo((sc, d) => d.kind === 'priority' && sc.state.stack.length > 0);
    await s.play('Counterspell');
    await s.settle(async (d) => {
      if (d.options.some((o) => o.label.includes('Grizzly Bears'))) {
        await s!.choose('Grizzly Bears');
        return true;
      }
      return false;
    });
    expect(s.card('ai', 'Grizzly Bears', 'graveyard')).toBeDefined();
    expect(s.card('human', 'Counterspell', 'graveyard')).toBeDefined();
  });

  it('never emitted an invalid protocol message', () => {
    expect(protocolErrors.map((e) => e.message)).toEqual([]);
  });
});
