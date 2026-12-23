import { expect, test } from '../../fixtures/supersync.fixture';
import type { Browser } from '@playwright/test';
import { closeClient, type SimulatedE2EClient } from '../../utils/supersync-helpers';
import {
  addType,
  deleteRelationshipType,
  expectSameTypes,
  openRelationshipTypesSection,
  openTaskPanel,
  readStoredRelationships,
  readTypes,
  settingsTypeItem,
  setupTwoClients,
  syncBoth,
  updateType,
  type StoredType,
} from '../../utils/relationship-types';

/**
 * #18: deleting a type wins over a concurrent rename of the SAME record.
 *
 * The update path is a full-record `setOne` upsert, so a rename op replayed by
 * a device that already applied the delete re-created the row the delete
 * removed, while the delete cascade had already stripped the relationship
 * references — an arrival-order divergence no later sync repaired. The delete
 * now carries `taskRelationshipTypeDeleteWins`, and the LWW planner gives it
 * precedence over a concurrent edit of every id the op declares (the marker is
 * shared with `conflict-resolution.util.ts` so the two cannot drift apart).
 *
 * Race, in both upload orders (downloads blocked, so every transfer happens in
 * an explicit sync):
 *
 * - delete-first: A deletes X and uploads; B (unaware) renames X and uploads
 *   the rename afterwards.
 * - rename-first: B renames X and uploads; A deletes X and uploads the delete
 *   afterwards.
 *
 * After both devices settle, X is absent from the stored vocabulary on both,
 * the raw stored relationship lists are identical on both (empty here: the
 * delete cascade stripped the only relationship in the same reducer pass), and
 * no row the recreate path wrote survives. The delete mirrors
 * `TaskRelationshipTypeService.deleteType`: delete-wins marker plus
 * `additionalIds`, empty here because X has no collision-group siblings.
 */

type RaceOrder = 'delete-first' | 'rename-first';

const runRace = async (
  browser: Browser,
  baseURL: string,
  testRunId: string,
  order: RaceOrder,
): Promise<void> => {
  let clientA: SimulatedE2EClient | null = null;
  let clientB: SimulatedE2EClient | null = null;

  try {
    const setup = await setupTwoClients(browser, baseURL, testRunId, 'RT-del-race');
    clientA = setup.clientA;
    clientB = setup.clientB;
    const { titles } = setup;

    // --- A creates the type and links the two tasks with it while offline ---
    const typeX: StoredType = {
      id: 'race-type-x',
      forwardLabel: 'links to',
      modified: 1_700_000_030_000,
      createdAt: 1_700_000_030_000,
    };
    await addType(clientA, typeX);

    await clientA.page.goto('/#/tag/TODAY/tasks');
    await clientA.page.waitForLoadState('networkidle');
    await openTaskPanel(clientA.page, titles.source);
    const panel = clientA.page.locator('task-related-tasks-panel');
    await panel.locator('.related-tasks-panel__type-select').selectOption({
      label: 'links to',
    });
    await panel.locator('select-task input').fill(titles.target);
    await clientA.page.getByRole('option', { name: titles.target }).click();
    await expect(panel.locator('.related-tasks-panel__item')).toHaveCount(1);
    expect(
      await readStoredRelationships(clientA, [titles.source, titles.target]),
    ).toEqual([{ typeId: typeX.id }]);

    // Both devices agree on X before the race starts.
    await syncBoth(clientA, clientB, 'a-first');
    await expectSameTypes(clientA, clientB, [typeX.id]);

    // --- the race: delete of X vs a rename of the same record ---
    const renamed: StoredType = {
      id: typeX.id,
      forwardLabel: 'renamed by B',
      modified: 1_700_000_031_000,
      // Renaming carries the identity a collision is resolved by.
      createdAt: typeX.createdAt,
    };

    if (order === 'delete-first') {
      // A deletes X and uploads; B has not downloaded the delete yet.
      await deleteRelationshipType(clientA, typeX.id);
      await clientA.sync.syncAndWait();
      await updateType(clientB, renamed);
      await clientB.sync.syncAndWait();
    } else {
      // B's rename reaches the server first; A's delete follows.
      await updateType(clientB, renamed);
      await clientB.sync.syncAndWait();
      await deleteRelationshipType(clientA, typeX.id);
      await clientA.sync.syncAndWait();
    }

    // --- settle: one more round each ---
    await clientA.sync.syncAndWait();
    await clientB.sync.syncAndWait();
    await clientA.sync.syncAndWait();
    await clientB.sync.syncAndWait();

    // --- convergence: no recreated row on either device ---
    // X was the only user type, so each device must store exactly the empty
    // id set: no record present on one and absent on the other.
    const [typesA, typesB] = await Promise.all([readTypes(clientA), readTypes(clientB)]);
    expect(Object.keys(typesA), 'X absent from A stored vocabulary').toEqual([]);
    expect(Object.keys(typesB), 'X absent from B stored vocabulary').toEqual([]);

    // Raw stored relationships, not a filtered view: identical on both, and
    // empty because the delete cascade strips the references in the same
    // reducer pass that removes X.
    const [relationshipsA, relationshipsB] = await Promise.all([
      readStoredRelationships(clientA, [titles.source, titles.target]),
      readStoredRelationships(clientB, [titles.source, titles.target]),
    ]);
    expect(relationshipsB, 'B converged on A relationships').toEqual(relationshipsA);
    expect(relationshipsA, 'the delete cascade removed the relationship').toEqual([]);

    // The visible vocabulary is gone on both devices.
    for (const client of [clientA, clientB]) {
      await openRelationshipTypesSection(client.page);
      await expect(settingsTypeItem(client.page, typeX.id)).toHaveCount(0);
    }
  } finally {
    if (clientA) await closeClient(clientA);
    if (clientB) await closeClient(clientB);
  }
};

test.describe('@supersync Task relationship type delete vs concurrent rename (#18)', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('type delete wins when it reaches the server before a rename of the same record (#18) @supersync', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    await runRace(browser, baseURL!, testRunId, 'delete-first');
  });

  test('type delete wins when a rename of the same record reaches the server first (#18) @supersync', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    await runRace(browser, baseURL!, testRunId, 'rename-first');
  });
});
