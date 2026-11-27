/**
 * Phase 1 acceptance, driven through the real Electron app and the real Forge engine:
 * import two decks, run 100 games, see persisted results, cancel an experiment, export, restart.
 * Run with: pnpm --filter @mana-lab/desktop build && xvfb-run -a pnpm --filter @mana-lab/desktop test:e2e
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const appDir = path.resolve(import.meta.dirname, '..');
// Created inside the test: Playwright also loads this file in its runner process.
let userData = '';
const shots = path.resolve(appDir, '..', '..', 'test-results', 'screens');

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    // --no-sandbox only because CI containers run as root; the renderer keeps contextIsolation + sandbox.
    args: ['--no-sandbox', '.'],
    cwd: appDir,
    env: { ...process.env, MANA_LAB_USER_DATA: userData, MANA_LAB_NO_IMAGE_DOWNLOADS: '1' },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1400, height: 900 });
  return { app, page };
}

/** Engine JVMs started by this app instance (their -Duser.home lies inside our data directory). */
function bridgeProcesses(): number {
  try {
    return execFileSync('pgrep', ['-f', path.join(userData, 'forge-home')], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length;
  } catch {
    return 0; // pgrep exits 1 when nothing matches
  }
}

async function nav(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name }).click();
}

test('import decks, run 100 games, cancel, export, and keep results across restarts', async () => {
  userData = mkdtempSync(path.join(tmpdir(), 'manalab-e2e-'));
  let { app, page } = await launch();

  // The renderer has no Node access.
  expect(await page.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe('undefined');
  expect(await page.evaluate(() => typeof window.manaLab.experiments.create)).toBe('function');

  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Ready')).toBeVisible({ timeout: 120_000 });

  // 1. Import decks (the owner's Blue Tempo and Dark Dreams plus two opponents).
  await page.getByRole('button', { name: 'Import the example decks' }).click();
  await nav(page, 'Decks');
  await expect(page.getByRole('cell', { name: /Blue Tempo/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Dark Dreams/ })).toBeVisible();
  await expect(page.getByText('Forge-valid')).toHaveCount(4, { timeout: 120_000 });

  // A plain-text import is validated by Forge too and reports problems instead of failing silently.
  await page.getByRole('button', { name: 'Paste a list…' }).click();
  await page.getByLabel('Deck name').fill('Too Small');
  await page.getByLabel('Cards').fill('4 Lightning Bolt\n16 Mountain');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText(/Too Small: .*/)).toBeVisible({ timeout: 60_000 });

  // 2. Edit Blue Tempo: a new immutable version (23 Islands, no Twiddle).
  await page.getByRole('cell', { name: /Blue Tempo/ }).click();
  await expect(page.getByRole('button', { name: 'Psychic Venom' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit as text' }).click();
  const editor = page.getByRole('dialog').locator('textarea');
  const text = (await editor.inputValue()).replace('22 Island|LEA', '23 Island|LEA').replace(/^1 Twiddle\|LEA\n/m, '');
  await editor.fill(text);
  await page.getByPlaceholder('e.g. 23 Islands, cut Twiddle').fill('23 Islands, cut Twiddle');
  await page.getByRole('button', { name: 'Save new version' }).click();
  await expect(page.getByText('Saved as version 2.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('23 Islands, cut Twiddle')).toBeVisible();

  // 3. Run 100 games: Blue Tempo v1 vs Dark Dreams v1.
  await nav(page, 'Laboratory');
  await page.getByRole('button', { name: 'New experiment' }).first().click();
  await page.getByLabel('Deck A', { exact: true }).selectOption({ label: 'Blue Tempo' });
  await page.getByLabel('Deck A version').selectOption({ label: 'v1 — Imported from blue-tempo.dck' });
  await page.getByLabel('Deck B', { exact: true }).selectOption({ label: 'Dark Dreams' });
  await page.getByRole('button', { name: '100', exact: true }).click();
  await page.getByRole('button', { name: 'Start experiment' }).click();
  await expect(page.getByRole('heading', { name: 'Blue Tempo vs Dark Dreams' })).toBeVisible();
  await expect(page.getByText(/games recorded/)).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'experiment-running.png') });
  const status = page.getByTestId('experiment-status');
  await expect(status).toHaveAttribute('data-status', 'running');
  await expect(status).toHaveAttribute('data-status', 'completed', { timeout: 12 * 60_000 });
  await expect(page.getByText(/[1-9]\d* of [1-9]\d* decisive/).first()).toBeVisible();
  await expect(page.getByText('Timeouts')).toBeVisible();
  await expect(page.getByText('Engine errors')).toBeVisible();
  await expect(page.getByRole('img', { name: /Distribution of game length/ })).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'experiment-results.png'), fullPage: true });

  // Every tenth game keeps a full log: replay one from the game log.
  await page.getByRole('button', { name: 'Replay' }).first().click();
  await expect(page.getByTestId('replay')).toBeVisible();
  await expect(page.getByText('both hands shown')).toBeVisible();
  await expect(page.getByTestId('replay-report')).toContainText(/won|Result/);
  await page.getByRole('button', { name: '← Back' }).click();
  await expect(page.getByTestId('experiment-status')).toHaveAttribute('data-status', 'completed');

  // 4. Export CSV and JSON (the save dialog is answered by the test).
  const csvPath = path.join(userData, 'results.csv');
  const jsonPath = path.join(userData, 'results.json');
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as typeof dialog.showSaveDialog;
  }, csvPath);
  await page.getByRole('button', { name: 'Export CSV' }).click();
  await expect(page.getByText(`Saved ${csvPath}`)).toBeVisible();
  const csv = readFileSync(csvPath, 'utf8').trim().split(/\r?\n/);
  expect(csv).toHaveLength(101);
  expect(csv[0]).toContain('outcome');
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as typeof dialog.showSaveDialog;
  }, jsonPath);
  await page.getByRole('button', { name: 'Export JSON' }).click();
  await expect(page.getByText(`Saved ${jsonPath}`)).toBeVisible();
  const exported = JSON.parse(readFileSync(jsonPath, 'utf8')) as { results: unknown[]; decks: Array<{ dckText: string }>; engineCommits: string[] };
  expect(exported.results).toHaveLength(100);
  expect(exported.decks.every((d) => d.dckText.includes('[Main]'))).toBe(true);
  expect(exported.engineCommits).toHaveLength(1);

  // 5. Start a long experiment with the new version and cancel it.
  await nav(page, 'Laboratory');
  await page.getByRole('button', { name: 'New experiment' }).first().click();
  await page.getByLabel('Deck A', { exact: true }).selectOption({ label: 'Blue Tempo' });
  await page.getByLabel('Deck B', { exact: true }).selectOption({ label: 'Dark Dreams' });
  await page.getByRole('button', { name: '1,000', exact: true }).click();
  await page.getByRole('button', { name: 'Start experiment' }).click();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(page.getByText(/^([3-9]|\d{2,}) of 1,000 games recorded/)).toBeVisible({ timeout: 180_000 });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('experiment-status')).toHaveAttribute('data-status', 'cancelled', { timeout: 60_000 });
  await expect(page.getByRole('button', { name: /Resume \(\d+ games left\)/ })).toBeVisible();

  // 6. Quit: no engine processes may survive.
  await app.close();
  await expect.poll(() => bridgeProcesses(), { timeout: 20_000 }).toBe(0);

  // 7. Restart: experiments and results are still there.
  ({ app, page } = await launch());
  await nav(page, 'Laboratory');
  await expect(page.getByRole('cell', { name: 'Blue Tempo vs Dark Dreams' })).toHaveCount(2);
  await page.getByRole('cell', { name: 'Blue Tempo vs Dark Dreams' }).last().click();
  await expect(page.getByTestId('experiment-status')).toHaveAttribute('data-status', 'completed');
  await expect(page.getByText(/[1-9]\d* of [1-9]\d* decisive/).first()).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'experiment-after-restart.png'), fullPage: true });
  await app.close();
  expect(existsSync(path.join(userData, 'database', 'mana-lab.sqlite'))).toBe(true);
});
