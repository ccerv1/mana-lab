/**
 * Phase 5 acceptance through the real Electron app and the real Forge engine: optimize a deck with
 * collection constraints, follow the halving stages, read the independent validation and save the
 * recommendation as a new deck version.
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

test('optimize a deck within the collection, validate independently and save the result', async () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'manalab-e2e-optimize-'));
  const app = await electron.launch({
    args: ['--no-sandbox', '.'],
    cwd: appDir,
    env: { ...process.env, MANA_LAB_USER_DATA: userData, MANA_LAB_NO_IMAGE_DOWNLOADS: '1' },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Ready')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Import the example decks' }).click();

  // A few blue cards in the collection (the catalog is built from Forge on first start).
  await nav(page, 'Collection');
  await expect(page.getByRole('button', { name: 'Paste list…' })).toBeEnabled({ timeout: 180_000 });
  await page.getByRole('button', { name: 'Paste list…' }).click();
  await page.getByRole('textbox', { name: 'Card list' }).fill('2 Spell Blast\n1 Mana Leak\n2 Psionic Blast');
  await page.getByRole('button', { name: 'Add to collection' }).click();
  await page.getByRole('dialog', { name: 'Import finished' }).getByRole('button', { name: 'Done' }).click();

  // Bundled templates (spec 16.1) build their variant from the deck; the preview shows the exact change.
  await nav(page, 'Laboratory');
  await page.getByRole('button', { name: /Blue Tempo: 22 vs\. 23 Islands/ }).click();
  const template = page.getByRole('dialog', { name: 'Blue Tempo: 22 vs. 23 Islands' });
  await expect(template.getByText('+1 Island, −1 Phantasmal Terrain')).toBeVisible();
  await expectAccessible(page, 'template dialog');
  await template.getByLabel('Balancing card').selectOption('Twiddle');
  await expect(template.getByText('+1 Island, −1 Twiddle')).toBeVisible();
  await expect(template.getByRole('button', { name: 'Run experiment' })).toBeEnabled();
  await page.keyboard.press('Escape');

  await nav(page, 'Optimize');
  await expect(page.getByText('No optimizations yet')).toBeVisible();
  await page.getByRole('button', { name: 'New optimization' }).first().click();
  await page.getByLabel('Deck to improve').selectOption({ label: 'Blue Tempo' });
  await page.getByRole('checkbox', { name: 'Opponent: Green Aggro', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Held-out opponent: Dark Dreams' }).check();
  await page.getByRole('checkbox', { name: 'Lock Psychic Venom' }).check();
  // The preview counts what the constraints allow before anything is played.
  const preview = page.getByTestId('optimizer-preview');
  await expect(preview).toContainText(/Possible substitutions\s*[1-9]/);
  await expect(preview).not.toContainText('Psychic Venom +');
  // Allowing two-copy changes adds variants under the same constraints.
  const possible = async () => Number((await preview.locator('.text-2xl').innerText()).replace(/\D/g, ''));
  const oneCopy = await possible();
  await page.getByLabel('Copies per change').selectOption({ label: 'Up to 2 copies' });
  await expect.poll(possible).toBeGreaterThan(oneCopy);
  await page.getByLabel('Copies per change').selectOption({ label: 'One copy' });
  await expect.poll(possible).toBe(oneCopy);

  // A tiny custom budget keeps the test short.
  await page.getByRole('radio', { name: 'Custom' }).click();
  await page.getByLabel('Baseline games').fill('2');
  await page.getByLabel('Stage 1 candidates').fill('2');
  await page.getByLabel('Stage 1 games').fill('2');
  await page.getByLabel('Stage 2 candidates').fill('1');
  await page.getByLabel('Stage 2 games').fill('2');
  await page.getByLabel('Validation games').fill('4');
  await page.getByLabel('Rounds').fill('1');
  await page.getByLabel('Random seed').fill('99');
  await page.getByLabel('Parallel workers').fill('2');
  await page.screenshot({ path: path.join(shots, 'optimize-new.png') });
  await page.getByRole('button', { name: 'Start optimization' }).click();

  // The run page: stages appear as they start; the run finishes on its own.
  await expect(page.getByRole('heading', { name: 'Blue Tempo vs 1 opponent' })).toBeVisible();
  await expect(page.getByText('Finished', { exact: true })).toBeVisible({ timeout: 600_000 });
  await expect(page.getByRole('table', { name: 'Round 1 candidates' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'Round 1 candidates' }).getByText('Starting deck (reference)')).toBeVisible();
  await page.getByRole('table', { name: 'Round 1 candidates' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, 'optimize-rounds.png') });
  await expectAccessible(page, 'optimization run');
  await page.getByRole('heading', { name: 'Blue Tempo vs 1 opponent' }).scrollIntoViewIfNeeded();

  const changes = page.getByTestId('recommended-changes');
  if (await changes.isVisible()) {
    const validation = page.getByRole('table', { name: 'Validation results' });
    await expect(validation.getByRole('row', { name: /Green Aggro/ })).toBeVisible();
    await expect(validation.getByRole('row', { name: /Dark Dreams.*held out/ })).toBeVisible();
    await expect(page.getByTestId('validation-summary')).toContainText(/Against Green Aggro: .* points \(95% CI/);
    await page.screenshot({ path: path.join(shots, 'optimize-result.png'), fullPage: true });
    await page.getByRole('button', { name: 'Save as a new version of Blue Tempo' }).click();
    await expect(page.getByText('Saved as v2')).toBeVisible();
    await page.getByRole('button', { name: 'Validation games' }).click();
    await expect(page.getByTestId('experiment-status')).toHaveAttribute('data-status', 'completed');
    await expectAccessible(page, 'validation experiment');
    await nav(page, 'Optimize');
    await page.getByRole('button', { name: 'Blue Tempo vs 1 opponent' }).click();
    await page.getByRole('button', { name: 'Open deck' }).click();
    await expect(page.getByText(/Optimizer recommendation/).first()).toBeVisible();
  } else {
    await expect(page.getByText(/No substitution beat the starting deck/)).toBeVisible();
    await page.screenshot({ path: path.join(shots, 'optimize-result.png'), fullPage: true });
  }

  // The optimization's games are its own experiments, not listed in the laboratory.
  await nav(page, 'Laboratory');
  await expect(page.getByText(/Blue Tempo vs 1 opponent ·/)).toHaveCount(0);
  await nav(page, 'Optimize');
  await expect(page.getByRole('button', { name: 'Blue Tempo vs 1 opponent' })).toBeVisible();
  await app.close();
});
