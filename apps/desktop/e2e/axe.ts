import axe from 'axe-core';
import { expect, type Page } from '@playwright/test';

/**
 * Runs axe-core's WCAG 2 A/AA rules on the current page and fails on serious or critical
 * violations. Electron pages cannot open the helper page @axe-core/playwright needs, so axe is
 * injected directly.
 */
export async function expectAccessible(page: Page, label: string): Promise<void> {
  await page.evaluate(axe.source);
  const result = await page.evaluate(() =>
    (window as unknown as { axe: typeof axe }).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } }),
  );
  const problems = result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${label}: [${v.impact}] ${v.id} — ${v.help} (${v.nodes.length}×: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`);
  expect(problems, problems.join('\n')).toEqual([]);
}
