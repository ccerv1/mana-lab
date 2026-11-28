/**
 * Phase 6 acceptance: crash recovery (the app is killed mid-experiment), database backup and a
 * checked restore that keeps the previous database. Native file dialogs are replaced in the main
 * process for the test; MANA_LAB_NO_RELAUNCH makes the app exit instead of relaunching itself.
 * Run with: pnpm --filter @mana-lab/desktop build && xvfb-run -a pnpm --filter @mana-lab/desktop test:e2e
 */
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const appDir = path.resolve(import.meta.dirname, '..');

async function nav(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name }).click();
}

test('an interrupted session is reported and resumable; backups restore with the old database kept', async () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'manalab-e2e-data-'));
  const env = { ...process.env, MANA_LAB_USER_DATA: userData, MANA_LAB_NO_IMAGE_DOWNLOADS: '1', MANA_LAB_NO_RELAUNCH: '1' };
  const launch = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const app = await electron.launch({ args: ['--no-sandbox', '.'], cwd: appDir, env });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Ready')).toBeVisible({ timeout: 120_000 });
    return { app, page };
  };

  // 1. A long experiment is running when the app is killed.
  let { app, page } = await launch();
  await expect(page.getByTestId('startup-notice')).toHaveCount(0);
  await page.getByRole('button', { name: 'Import the example decks' }).click();
  await nav(page, 'Laboratory');
  await page.getByRole('button', { name: 'New experiment' }).first().click();
  await page.getByLabel('Deck A', { exact: true }).selectOption({ label: 'Blue Tempo' });
  await page.getByLabel('Deck B', { exact: true }).selectOption({ label: 'Dark Dreams' });
  await page.getByLabel('Number of games').fill('5000');
  await page.getByRole('button', { name: 'Start experiment' }).click();
  await expect(page.getByTestId('experiment-status')).toHaveAttribute('data-status', 'running', { timeout: 60_000 });
  await page.waitForTimeout(15_000);
  app.process().kill('SIGKILL');

  // 2. The next start says so and offers to resume.
  ({ app, page } = await launch());
  const notice = page.getByTestId('startup-notice');
  await expect(notice).toContainText('Mana Lab did not close normally last time.');
  await expect(notice).toContainText('1 experiment was interrupted; every finished game was kept.');
  await notice.getByRole('button', { name: 'Resume experiments' }).click();
  await expect(page.getByRole('row', { name: /Blue Tempo vs Dark Dreams.*Interrupted/ })).toBeVisible();

  // 3. Back up (the save dialog answers with a path inside the test folder).
  const backup = path.join(userData, 'backups', "Mana Lab's backup.sqlite");
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as unknown as typeof dialog.showSaveDialog;
  }, backup);
  await nav(page, 'Settings');
  await page.getByRole('button', { name: 'Back up database…' }).click();
  await expect(page.getByText(/^Backup saved to .*Mana Lab's backup\.sqlite/)).toBeVisible();

  // 4. Delete the experiment, then restore the backup.
  await nav(page, 'Laboratory');
  await page.getByRole('row', { name: /Blue Tempo vs Dark Dreams/ }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete experiment?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No experiments yet')).toBeVisible();
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as unknown as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox;
  }, backup);
  await nav(page, 'Settings');
  const closed = app.waitForEvent('close');
  await page.getByRole('button', { name: 'Restore from backup…' }).click();
  await closed;
  expect(readdirSync(path.join(userData, 'database')).some((f) => /^before-restore-.*\.sqlite$/.test(f))).toBe(true);

  // 5. After the restart the experiment is back; a deliberate restart is not reported as a crash.
  ({ app, page } = await launch());
  await expect(page.getByText('Mana Lab did not close normally')).toHaveCount(0);
  await nav(page, 'Laboratory');
  await expect(page.getByRole('row', { name: /Blue Tempo vs Dark Dreams.*Interrupted/ })).toBeVisible();
  expect(existsSync(backup)).toBe(true);
  await app.close();
});
