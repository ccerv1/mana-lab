/**
 * Accessibility audit (Phase 6): axe-core's WCAG 2 A/AA rules on every main screen, in the dark
 * and light themes. Serious and critical violations fail the test.
 * Run with: pnpm --filter @mana-lab/desktop build && xvfb-run -a pnpm --filter @mana-lab/desktop test:e2e
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import axe from 'axe-core';
import { _electron as electron, expect, test, type Page } from '@playwright/test';

const appDir = path.resolve(import.meta.dirname, '..');

async function nav(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name }).click();
}

test('main screens have no serious accessibility violations', async () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'manalab-e2e-a11y-'));
  const app = await electron.launch({
    args: ['--no-sandbox', '.'],
    cwd: appDir,
    env: { ...process.env, MANA_LAB_USER_DATA: userData, MANA_LAB_NO_IMAGE_DOWNLOADS: '1' },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Ready')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Import the example decks' }).click();
  await nav(page, 'Decks');
  await expect(page.getByRole('cell', { name: /Blue Tempo/ })).toBeVisible({ timeout: 60_000 });

  const screens: Array<[string, () => Promise<void>]> = [
    ['Home', () => nav(page, 'Home')],
    [
      'Collection',
      async () => {
        await nav(page, 'Collection');
        await expect(page.getByRole('button', { name: 'Paste list…' })).toBeEnabled({ timeout: 180_000 });
      },
    ],
    ['Decks', () => nav(page, 'Decks')],
    [
      'Deck',
      async () => {
        await nav(page, 'Decks');
        await page.getByRole('cell', { name: /Blue Tempo/ }).click();
        await expect(page.getByRole('heading', { name: 'Blue Tempo' })).toBeVisible();
        // Forge's AI:RemoveDeck:All hint, from the catalog.
        await expect(page.getByTestId('ai-limited')).toContainText('Twiddle');
      },
    ],
    [
      'Deck editor',
      async () => {
        await page.getByRole('button', { name: 'Open in editor' }).click();
        await expect(page.getByLabel('Search cards')).toBeVisible();
      },
    ],
    ['Play', () => nav(page, 'Play')],
    ['Laboratory', () => nav(page, 'Laboratory')],
    [
      'New experiment',
      async () => {
        await page.getByRole('button', { name: 'New experiment' }).first().click();
        await expect(page.getByRole('heading', { name: 'New experiment' })).toBeVisible();
      },
    ],
    ['Optimize', () => nav(page, 'Optimize')],
    [
      'New optimization',
      async () => {
        await page.getByRole('button', { name: 'New optimization' }).first().click();
        await expect(page.getByTestId('optimizer-preview')).toContainText(/Possible substitutions\s*\d/);
      },
    ],
    ['Settings', () => nav(page, 'Settings')],
    [
      'Licenses and notices',
      async () => {
        await nav(page, 'Settings');
        await page.getByRole('button', { name: 'Licenses and notices…' }).click();
        const notices = page.getByTestId('notices');
        await expect(notices).toContainText('forge-2.0.16');
        await expect(notices).toContainText(/react \d+\.\d+\.\d+ — MIT/);
        await expect(notices).toContainText(/OpenJDK|bundles no runtime/);
      },
    ],
  ];

  const problems: string[] = [];
  for (const theme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const [name, open] of screens) {
      if (await page.getByRole('dialog').count()) await page.keyboard.press('Escape');
      await open();
      await page.waitForTimeout(300);
      // Electron pages cannot open the helper page @axe-core/playwright needs; inject axe directly.
      await page.evaluate(axe.source);
      const result = await page.evaluate(() =>
        (window as unknown as { axe: typeof axe }).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } }),
      );
      for (const v of result.violations) {
        if (v.impact !== 'serious' && v.impact !== 'critical') continue;
        problems.push(`${theme} · ${name}: [${v.impact}] ${v.id} — ${v.help} (${v.nodes.length}×: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`);
      }
    }
  }
  console.log(problems.length ? problems.join('\n') : 'no serious or critical violations');
  expect(problems).toEqual([]);
  await app.close();
});
