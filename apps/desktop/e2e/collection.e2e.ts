/**
 * Phase 2 acceptance, driven through the real Electron app and the real Forge engine: maintain the
 * collection, see allocation conflicts, build and edit decks in the editor, apply house rules,
 * save an immutable version and simulate it straight away, compare versions.
 * Run with: pnpm --filter @mana-lab/desktop build && xvfb-run -a pnpm --filter @mana-lab/desktop test:e2e
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type Page } from '@playwright/test';

const appDir = path.resolve(import.meta.dirname, '..');
const shots = path.resolve(appDir, '..', '..', 'test-results', 'screens');

async function nav(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name }).click();
}

test('collection, conflicts, deck editor, house rules, versioning and immediate simulation', async () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'manalab-e2e-collection-'));
  const app = await electron.launch({
    args: ['--no-sandbox', '.'],
    cwd: appDir,
    // No Scryfall downloads in tests: card images fall back to the offline placeholder.
    env: { ...process.env, MANA_LAB_USER_DATA: userData, MANA_LAB_NO_IMAGE_DOWNLOADS: '1' },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Ready')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Import the example decks' }).click();

  // 1. The card catalog is built from Forge on first start; then the collection can be filled.
  await nav(page, 'Collection');
  await expect(page.getByRole('button', { name: 'Paste list…' })).toBeEnabled({ timeout: 180_000 });
  await page.getByRole('button', { name: 'Paste list…' }).click();
  await page.getByRole('textbox', { name: 'Card list' }).fill('4 Counterspell|LEA\n1 Sol Ring (LEA) 269\n3 Lightning Bolt\n1 Nonexistent Card');
  await page.getByRole('button', { name: 'Add to collection' }).click();
  const report = page.getByRole('dialog', { name: 'Import finished' });
  await expect(report.getByText('Added 8 card(s) across 3 distinct card(s) from a text list.')).toBeVisible();
  await expect(report.getByText('line 4: unknown card "Nonexistent Card"')).toBeVisible();
  await report.getByRole('button', { name: 'Done' }).click();

  // 2. Conflicts: Counterspell is used 9 times across three decks, Lightning Bolt 4 times.
  await page.getByRole('tab', { name: /Conflicts/ }).click();
  const conflicts = page.getByRole('table', { name: 'Allocation conflicts' });
  await expect(conflicts.getByRole('row', { name: /Counterspell/ })).toContainText('Short 5');
  await expect(conflicts.getByRole('row', { name: /Lightning Bolt/ })).toContainText('Short 1');
  await page.screenshot({ path: path.join(shots, 'collection-conflicts.png') });

  // 3. Add a card from the catalog, then a specific printing from the card panel.
  await page.getByRole('tab', { name: 'Browse catalog' }).click();
  await page.getByLabel('Search cards').fill('Ancestral Recall');
  await page.getByRole('button', { name: 'Add one Ancestral Recall to collection' }).click();
  await page.getByRole('tab', { name: 'My cards' }).click();
  await expect(page.getByRole('table', { name: 'Collection entries' }).getByRole('button', { name: 'Ancestral Recall', exact: true })).toBeVisible();
  await page.getByRole('table', { name: 'Collection entries' }).getByRole('button', { name: 'Lightning Bolt', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Lightning Bolt' });
  await expect(drawer.getByText('3 owned · 4 used by your decks')).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Dark Dreams', exact: true })).toBeVisible();
  const printing = drawer.getByLabel('Printing to add');
  const beta = await printing.locator('option', { hasText: 'Limited Edition Beta' }).first().getAttribute('value');
  await printing.selectOption(beta!);
  await drawer.getByRole('button', { name: 'Add to collection' }).click();
  await expect(drawer.getByText('4 owned · 4 used by your decks')).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'card-panel.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tab', { name: 'Conflicts (1)' })).toBeVisible();

  // Bulk edit: move two entries to a binder, filter by it, then remove one and undo the removal.
  const owned = page.getByRole('table', { name: 'Collection entries' });
  await owned.getByRole('checkbox', { name: /^Select Ancestral Recall/ }).check();
  await owned.getByRole('checkbox', { name: /^Select Sol Ring/ }).check();
  const bulkBar = page.getByRole('toolbar', { name: 'Selected entries' });
  await expect(bulkBar).toContainText('2 selected');
  await bulkBar.getByLabel('Move to location').fill('Blue binder');
  await page.screenshot({ path: path.join(shots, 'collection-bulk.png') });
  await bulkBar.getByRole('button', { name: 'Move', exact: true }).click();
  const where = page.getByRole('group', { name: 'Locations' });
  await where.getByRole('button', { name: 'Blue binder · 2' }).click();
  await expect(owned.getByRole('row')).toHaveCount(3);
  await owned.getByRole('button', { name: 'Remove Ancestral Recall entry' }).click();
  await expect(page.getByTestId('collection-undo')).toContainText('Removed 1 entry (1 card).');
  await page.screenshot({ path: path.join(shots, 'collection-undo.png') });
  await expect(owned.getByRole('button', { name: 'Ancestral Recall', exact: true })).toHaveCount(0);
  await page.getByTestId('collection-undo').getByRole('button', { name: 'Undo' }).click();
  await expect(owned.getByRole('button', { name: 'Ancestral Recall', exact: true })).toBeVisible();
  await expect(owned.getByRole('row', { name: /Ancestral Recall/ })).toContainText('Blue binder');
  await where.getByRole('button', { name: /^All · / }).click();

  // 4. House rules: restrict to the 1993-94 sets. Dark Dreams plays Mirage and Alliances cards.
  await nav(page, 'Settings');
  await page.getByRole('button', { name: 'Old School sets' }).click();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText(/Settings saved/)).toBeVisible();
  await nav(page, 'Decks');
  await page.getByRole('cell', { name: /Dark Dreams/ }).click();
  const rules = page.getByRole('list', { name: 'House rule problems' });
  await expect(rules.getByText('Mystical Tutor has no printing in the allowed sets.')).toBeVisible();
  await expect(rules.getByText('Force of Will has no printing in the allowed sets.')).toBeVisible();

  // 5. Edit in the deck editor: +1 Ancestral Recall, -1 Fireball; save a new immutable version.
  await page.getByRole('button', { name: 'Open in editor' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Dark Dreams' })).toBeVisible();
  await page.getByLabel('Search cards').fill('Ancestral Recall');
  await page.getByRole('button', { name: 'Add Ancestral Recall to main deck' }).click();
  await page.getByRole('button', { name: 'Remove one Fireball' }).click();
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Simulate…' })).toBeDisabled();
  await page.getByRole('tab', { name: 'Collection' }).click();
  const availability = page.getByRole('table', { name: 'Collection availability' });
  await expect(availability.getByRole('row', { name: /Ancestral Recall/ })).toContainText('Owned');
  await expect(availability.getByRole('row', { name: /Counterspell/ })).toContainText('Shared');
  await page.screenshot({ path: path.join(shots, 'deck-editor.png') });
  await page.getByLabel('Version notes').fill('+1 Ancestral Recall, -1 Fireball');
  await page.getByRole('button', { name: 'Save new version' }).click();
  await expect(page.getByText(/Saved as version 2\. Forge accepts it for Constructed play\./)).toBeVisible({ timeout: 60_000 });

  // 6. The saved version can be simulated immediately.
  await page.getByRole('button', { name: 'Simulate…' }).click();
  await expect(page.getByLabel('Deck A version')).toHaveValue(/.+/);
  await expect(page.getByLabel('Deck A version').locator('option:checked')).toContainText('v2');
  await page.getByLabel('Deck B', { exact: true }).selectOption({ label: 'Blue Tempo' });
  await page.getByLabel('Number of games').fill('4');
  await page.getByRole('button', { name: 'Start experiment' }).click();
  await expect(page.getByRole('heading', { name: 'Dark Dreams vs Blue Tempo' })).toBeVisible();
  await expect(page.getByTestId('experiment-status')).toHaveAttribute('data-status', 'completed', { timeout: 5 * 60_000 });

  // 7. Compare the two versions.
  await nav(page, 'Decks');
  await page.getByRole('cell', { name: /Dark Dreams/ }).click();
  await page.getByRole('button', { name: 'Compare…' }).click();
  const diff = page.getByRole('table', { name: 'Card differences' });
  await expect(diff.getByRole('row', { name: /Ancestral Recall/ })).toContainText('+1');
  await expect(diff.getByRole('row', { name: /Fireball/ })).toContainText('−1');
  await page.screenshot({ path: path.join(shots, 'deck-compare.png'), fullPage: true });

  // 8. A new deck from scratch: house rules flag it, Forge validates it on creation.
  await nav(page, 'Decks');
  await page.getByRole('button', { name: 'New deck' }).click();
  await page.getByLabel('Deck name').fill('Bolt Test');
  await page.getByLabel('Search cards').fill('Lightning Bolt');
  for (let i = 0; i < 5; i++) await page.getByRole('button', { name: 'Add Lightning Bolt to main deck' }).click();
  await expect(page.getByText('5 / 60 main')).toBeVisible();
  await expect(page.getByText('Main deck has 5 cards; at least 60 required.')).toBeVisible();
  await page.getByRole('tab', { name: /House rules/ }).click();
  await expect(page.getByText('5 copies of Lightning Bolt; at most 4 allowed.')).toBeVisible();
  await page.getByRole('button', { name: 'Create deck' }).click();
  await expect(page.getByText(/Created “Bolt Test”\. Forge reported: /)).toBeVisible({ timeout: 60_000 });
  await app.close();
});
