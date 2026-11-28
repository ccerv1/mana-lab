/**
 * Launches the packaged app (pnpm package:dir) — no repository paths, no terminal — and runs a short
 * experiment on the engine bundled in resources/engine. Skipped when no unpacked build exists.
 */
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

const release = path.resolve(import.meta.dirname, '../release');
const candidates: Record<string, string[]> = {
  linux: ['linux-unpacked/mana-lab'],
  // electron-builder names the folder after the architecture when several are built.
  darwin: [`mac-${process.arch}`, 'mac', 'mac-arm64', 'mac-universal'].map((d) => `${d}/Mana Lab.app/Contents/MacOS/Mana Lab`),
  win32: ['win-unpacked/Mana Lab.exe'],
};
const exe = (candidates[process.platform] ?? []).map((c) => path.join(release, c)).find((p) => existsSync(p));

test.skip(!exe || !existsSync(exe), 'no unpacked build (run pnpm package:dir)');

test('packaged app runs an experiment on its bundled engine', async () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'manalab-packaged-'));
  const app = await electron.launch({
    executablePath: exe,
    args: process.platform === 'linux' ? ['--no-sandbox'] : [],
    // No JAVA_HOME: a build with the bundled runtime must not need an installed Java.
    env: { ...process.env, MANA_LAB_USER_DATA: userData, MANA_LAB_ENGINE_ROOT: '', JAVA_HOME: '' },
  });
  const page = await app.firstWindow();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Ready')).toBeVisible({ timeout: 120_000 });
  const resources = await app.evaluate(() => process.resourcesPath);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByText('forge-2.0.16')).toBeVisible();
  await expect(page.getByText(/Missing engine files/)).toHaveCount(0);
  if (existsSync(path.join(resources, 'engine', 'jre'))) {
    await expect(page.getByTitle(/engine[\\/]jre[\\/]bin[\\/]java/)).toHaveText('bundled');
  }

  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Decks' }).click();
  await page.getByRole('button', { name: 'Import example decks' }).click();
  await expect(page.getByText('Forge-valid')).toHaveCount(4, { timeout: 120_000 });
  await expect(page.getByText('Tempo / disruption')).toBeVisible();

  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Laboratory' }).click();
  await page.getByRole('button', { name: 'New experiment' }).first().click();
  await page.getByLabel('Deck A', { exact: true }).selectOption({ label: 'Blue Tempo' });
  await page.getByLabel('Deck B', { exact: true }).selectOption({ label: 'Dark Dreams' });
  await page.getByLabel('Number of games').fill('10');
  await page.getByRole('button', { name: 'Start experiment' }).click();
  await expect(page.getByTestId('experiment-status')).toHaveAttribute('data-status', 'completed', { timeout: 5 * 60_000 });
  await app.close();
  expect(resources.startsWith(release)).toBe(true);
});
