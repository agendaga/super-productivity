import { expect, test } from '../../fixtures/supersync.fixture';
import type { Page } from '@playwright/test';
import { closeClient, type SimulatedE2EClient } from '../../utils/supersync-helpers';
import { countLocalRepairOps } from '../../utils/audit-error-paths-helpers';
import {
  openTaskPanel,
  readStoredRelationships,
  setupTwoClients,
  syncBoth,
} from '../../utils/relationship-types';

/**
 * Blocking is the only built-in relationship kind, and it is code-owned: its
 * definition is never stored as a vocabulary record, synced or listed, so a
 * blocking link is the one stored relationship whose type id has no record
 * behind it on a device that did not create it.
 *
 * A links its two tasks through the panel (the real user path) and the raw
 * stored relationships are asserted. B downloads the link with an explicit
 * sync, then adds an unrelated task whose sync round forces A's end-of-sync
 * state validation over stored state referencing the built-in kind. If that
 * validation treated `blocks` as an unknown type id, it would repair the link
 * away and upload a REPAIR op instead. After the settle round both devices
 * must still store `{ typeId: 'blocks' }` — the raw stored state, not a
 * filtered read view.
 */

const linkBlockedBy = async (
  page: Page,
  blockedTitle: string,
  blockerTitle: string,
): Promise<void> => {
  await openTaskPanel(page, blockedTitle);
  const panel = page.locator('task-related-tasks-panel');
  // Read from this task: "blocked by" is the inverse reading of the built-in.
  await panel.locator('.related-tasks-panel__type-select').selectOption('blocks:r');
  await panel.locator('select-task input').fill(blockerTitle);
  await page.getByRole('option', { name: blockerTitle }).click();
  await expect(
    panel.locator('.related-tasks-panel__item').filter({ hasText: blockerTitle }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
};

test.describe('@supersync Built-in blocking link survives sync', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('a built-in blocking link survives sync and end-of-sync validation @supersync', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const setup = await setupTwoClients(browser, baseURL!, testRunId, 'Blocking-link');
      clientA = setup.clientA;
      clientB = setup.clientB;
      const { titles } = setup;

      // --- A links the two tasks with the built-in kind ---
      await linkBlockedBy(clientA.page, titles.source, titles.target);
      expect(
        await readStoredRelationships(clientA, [titles.source, titles.target]),
        'A stores the blocking link',
      ).toEqual([{ typeId: 'blocks' }]);

      // --- B downloads the link, then makes an unrelated edit ---
      // The unrelated task gives both devices a fresh sync round whose
      // end-of-sync validation runs over stored state referencing `blocks`;
      // a repair here would strip the link instead of keeping it.
      await clientB.workView.addTask('Blocking link unrelated task');
      await clientB.sync.syncAndWait();
      await clientA.sync.syncAndWait();

      // --- settle: one more round each ---
      await syncBoth(clientA, clientB, 'a-first');

      const [relationshipsA, relationshipsB] = await Promise.all([
        readStoredRelationships(clientA, [titles.source, titles.target]),
        readStoredRelationships(clientB, [titles.source, titles.target]),
      ]);
      expect(relationshipsA, 'A still stores the blocking link').toEqual([
        { typeId: 'blocks' },
      ]);
      expect(relationshipsB, 'B still stores the blocking link').toEqual([
        { typeId: 'blocks' },
      ]);
      // Pins the mechanism directly: neither device repaired the built-in
      // reference away, so neither wrote a REPAIR op.
      expect(await countLocalRepairOps(clientA.page), 'A wrote no repair op').toBe(0);
      expect(await countLocalRepairOps(clientB.page), 'B wrote no repair op').toBe(0);
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });
});
