/**
 * Phase 3 acceptance, through the real Electron app and the real Forge engine: play a complete
 * game of Blue Tempo against Forge's AI (playing Green Aggro, which keeps the game short),
 * answering every decision in the UI (keyboard shortcuts for passing and confirming), with the
 * opponent's hand hidden throughout. The owner's decks against each other are exercised at length
 * by packages/engine-client/test/full-game.integration.test.ts.
 * Run with: pnpm --filter @mana-lab/desktop build && xvfb-run -a pnpm --filter @mana-lab/desktop test:e2e
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { expectAccessible } from './axe';

const appDir = path.resolve(import.meta.dirname, '..');
const shots = path.resolve(appDir, '..', '..', 'test-results', 'screens');

async function nav(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name }).click();
}

/** Waits until the open decision changes (or the game ends). */
async function waitForChange(page: Page, previousId: string | null) {
  await page.waitForFunction(
    (prev) => {
      if (document.querySelector('[data-testid="game-over"]')) return true;
      const d = document.querySelector('[data-testid="decision"]');
      return !!d && d.getAttribute('data-decision-id') !== prev;
    },
    previousId,
    { timeout: 60_000 },
  );
}

/** The AI's hand never reaches the renderer: neither in the API snapshot nor on screen. */
async function expectOpponentHandHidden(page: Page) {
  const hidden = await page.evaluate(async () => {
    const s = await window.manaLab.play.snapshot();
    const ai = s?.seats.find((x) => x.controller === 'ai');
    const p = s?.state?.players.find((x) => x.id === ai?.playerId);
    return { hand: p?.hand ?? null, handSize: p?.handSize ?? 0 };
  });
  expect(hidden.hand).toBeNull();
  await expect(page.getByTestId('opponent-area').getByLabel(/^Hidden hand of \d+ cards$/)).toHaveCount(1);
}

test('play a complete game against Forge AI through the battlefield', async () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'manalab-e2e-play-'));
  const app = await electron.launch({
    args: ['--no-sandbox', '.'],
    cwd: appDir,
    env: { ...process.env, MANA_LAB_USER_DATA: userData, MANA_LAB_NO_IMAGE_DOWNLOADS: '1' },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Ready')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Import the example decks' }).click();

  await nav(page, 'Play');
  await expect(page.getByTestId('play-deck-a').locator('option:checked')).toHaveText('Blue Tempo', { timeout: 60_000 });
  await expect(page.getByTestId('play-deck-b').locator('option:checked')).toHaveText('Dark Dreams');
  await page.getByTestId('play-deck-b').selectOption({ label: 'Green Aggro' });
  // A fixed shuffle: unseeded, a mana-screwed hand against aggro can end the game after one land.
  await page.getByLabel('Shuffle seed').fill('20261127');
  await page.getByTestId('start-game').click();
  await expect(page.getByTestId('battlefield')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('decision')).toBeVisible({ timeout: 60_000 });
  await expectOpponentHandHidden(page);

  const kinds = new Set<string>();
  let landsPlayed = 0;
  let spellsCast = 0;
  let conceded = false;
  for (let i = 0; i < 2500; i++) {
    if (await page.getByTestId('game-over').isVisible()) break;
    const d = page.getByTestId('decision');
    if (!(await d.isVisible())) {
      await page.waitForTimeout(100);
      continue;
    }
    const id = await d.getAttribute('data-decision-id');
    const kind = (await d.getAttribute('data-kind')) ?? '';
    const interaction = await d.getAttribute('data-interaction');
    kinds.add(`${interaction}:${kind}`);
    const turn = Number((await page.getByTestId('turn-number').textContent())?.replace(/\D/g, '') || 0);
    if (turn > 45 && !conceded) {
      // Safety valve only: the game is expected to end on its own well before this.
      conceded = true;
      await page.getByRole('button', { name: 'Concede' }).click();
      await page.getByTestId('confirm-end').click();
      break;
    }
    const enabled = async (testId: string) => (await page.getByTestId(testId).count()) > 0 && (await page.getByTestId(testId).isEnabled());
    if (interaction === 'dialog') {
      const options = page.getByTestId('decision-dialog').getByRole('option');
      if ((await page.locator('[data-dialog-submit]:not([disabled])').count()) === 0 && (await options.count()) > 0) await options.first().click();
      if (await page.locator('[data-dialog-submit]:not([disabled])').count()) await page.keyboard.press('Enter');
      else if (await page.locator('[data-dialog-cancel]').count()) await page.keyboard.press('Escape');
    } else if (kind === 'priority') {
      const hand = page.getByLabel('Your hand');
      const land = hand.locator('[data-actionable="true"][aria-label*="play land"]').first();
      const spell = hand.locator('[data-actionable="true"][aria-label*="cast spell"]').first();
      if (await land.count()) {
        if (landsPlayed === 0) {
          // The first land goes in by drag and drop: the drop sends the option a click would send.
          const myLands = page.getByTestId('my-battlefield').locator('[aria-label$=": lands"] [data-card-id]');
          const before = await myLands.count();
          await land.dragTo(page.getByTestId('my-battlefield'));
          await expect(myLands).toHaveCount(before + 1);
        } else {
          await land.click();
        }
        landsPlayed++;
      } else if ((await spell.count()) && spellsCast < 12 && i % 4 === 0) {
        await spell.click();
        spellsCast++;
      } else {
        await page.keyboard.press('Space'); // pass priority
      }
    } else if (kind === 'choose_targets') {
      const choice = page.getByTestId('prompt-choices').getByRole('button').first();
      if (await choice.count()) await choice.click();
      else await page.getByTestId('prompt-cancel').click();
    } else if (await enabled('prompt-ok')) {
      // Keep, Auto-pay, confirm attackers/blockers, play first, ...
      await page.keyboard.press('Enter');
    } else {
      // Forge wants a selection first (e.g. cards to discard), or the action cannot be completed.
      // Pick something not selected yet (Forge labels selected cards "unselect ...").
      const choice = page.getByTestId('prompt-choices').getByRole('button').filter({ hasNotText: /unselect|✓/ }).first();
      if (await choice.count()) await choice.click();
      else if (await enabled('prompt-cancel')) await page.getByTestId('prompt-cancel').click();
      else throw new Error(`no way to answer ${interaction}:${kind}: ${await page.getByTestId('decision-prompt').textContent()}`);
    }
    if (i === 30) {
      await page.screenshot({ path: path.join(shots, 'battlefield.png') });
      await expectOpponentHandHidden(page);
      await expectAccessible(page, 'battlefield');
    }
    await waitForChange(page, id);
  }

  const over = page.getByTestId('game-over');
  await expect(over).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: path.join(shots, 'game-over.png') });
  const outcome = await over.getAttribute('data-outcome');
  console.log(`game ended: ${outcome}${conceded ? ' (conceded at the safety limit)' : ''}; lands ${landsPlayed}, spells ${spellsCast}; kinds ${[...kinds].join(', ')}`);
  expect(conceded).toBe(false);
  expect(['win', 'draw']).toContain(outcome);
  // What the UI must prove: land plays and spells go through Forge. How many depends on the game.
  expect(landsPlayed).toBeGreaterThanOrEqual(1);
  expect(landsPlayed + spellsCast).toBeGreaterThanOrEqual(3);
  expect(kinds).toContain('prompt:mulligan');
  expect(kinds).toContain('prompt:priority');
  await expect(page.getByTestId('game-log')).toContainText('Turn 1');

  // The game is in the history with its result; the deck versions and Forge commit are recorded.
  const history = await page.evaluate(() => window.manaLab.play.history());
  expect(history[0]).toMatchObject({ mode: 'human_vs_ai', status: 'completed' });
  expect(history[0]!.players.map((p) => p.deckName)).toEqual(['Blue Tempo', 'Green Aggro']);
  expect(history[0]!.eventCount).toBeGreaterThan(20);

  // Play again, then abandon: an abandoned game is not a result.
  await page.getByRole('button', { name: 'Play again' }).click();
  await expect(page.getByTestId('decision')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Abandon' }).click();
  await page.getByTestId('confirm-end').click();
  await expect(page.getByTestId('game-over')).toHaveAttribute('data-outcome', 'cancelled', { timeout: 30_000 });
  await page.getByRole('button', { name: 'New game' }).click();
  await expect(page.getByTestId('play-history').getByText('Abandoned')).toBeVisible();

  // Replay the finished game: the board at each recorded step, and a report built from its events.
  await page.getByTestId('play-history').getByRole('button', { name: /Blue Tempo vs Green Aggro.*(Won|Lost)/ }).first().click();
  await expect(page.getByTestId('replay')).toBeVisible();
  const position = page.getByTestId('replay-position');
  const before = await position.textContent();
  await page.getByTestId('replay-next').click();
  await expect(position).not.toHaveText(before ?? '');
  await expect(page.getByTestId('replay-report')).toContainText(/won/);
  await page.keyboard.press('End');
  await page.getByRole('button', { name: 'Last step' }).click();
  await page.screenshot({ path: path.join(shots, 'replay.png') });
  await expectAccessible(page, 'replay report');
  await page.getByRole('tab', { name: 'Log' }).click();
  await expect(page.getByTestId('replay-log')).toContainText('Turn 1');
  // The recorded view is the player's: the AI's hand is never in the replay either.
  const leaked = await page.evaluate(async () => {
    const h = await window.manaLab.play.history();
    const g = h.find((x) => x.status === 'completed');
    const r = g ? await window.manaLab.replay.get({ kind: 'played', id: g.id }) : null;
    const ai = r?.seats.find((x) => x.controller === 'ai')?.playerId;
    return r ? r.log.snapshots.some((s) => s.state.players.find((p) => p.id === ai)?.hand !== undefined) : true;
  });
  expect(leaked).toBe(false);
  await app.close();
});
