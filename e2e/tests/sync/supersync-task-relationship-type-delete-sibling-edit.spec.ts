import { expect, test } from '../../fixtures/supersync.fixture';
import type { Browser } from '@playwright/test';
import { closeClient, type SimulatedE2EClient } from '../../utils/supersync-helpers';
import {
  addType,
  definitionOf,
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
 * #18: deleting a label-collision winner wins over a concurrent edit of a
 * collision-group SIBLING.
 *
 * The delete op's payload carries `additionalIds` (the rest of the collision
 * group), so its cascade removes the sibling records too. Those sibling ids
 * ride in the payload, not the op's entity declaration, so a concurrent edit
 * of a sibling is not grouped with the delete by conflict detection. If that
 * edit is applied by a device that already replayed the delete, the type
 * reducer's `setOne` (upsert) re-creates the record the delete removed, and
 * the two devices end with different vocabularies — an arrival-order
 * divergence no later sync repairs.
 *
 * Race, in both upload orders (downloads blocked, so every transfer happens
 * in an explicit sync):
 *
 * - delete-first: A deletes the winner and uploads; B (unaware) renames the
 *   sibling and uploads the edit afterwards.
 * - edit-first: B renames the sibling and uploads; A deletes the winner and
 *   uploads the delete afterwards.
 *
 * After both devices settle, the stored vocabulary and the stored
 * relationships must be identical on both devices: no record present on one
 * and absent on the other. Types are dispatched through the store (persistent
 * meta kept) exactly like the settings UI path; the delete mirrors
 * `TaskRelationshipTypeService.deleteType`, which passes the rest of the
 * collision group as `additionalIds`.
 */

/** Mirrors `TaskRelationshipTypeService.deleteType`: takes the whole group. */
const deleteRelationshipType = async (
  client: SimulatedE2EClient,
  typeId: string,
  additionalIds: readonly string[],
): Promise<void> => {
  await client.page.evaluate(
    ({ id, additionalIds: siblings }) => {
      const store = (
        globalThis as unknown as {
          __e2eTestHelpers?: { store?: { dispatch: (action: unknown) => void } };
        }
      ).__e2eTestHelpers?.store;
      if (!store) throw new Error('__e2eTestHelpers.store missing');
      store.dispatch({
        type: '[RelationshipType] Delete RelationshipType',
        id,
        ...(siblings.length > 0 ? { additionalIds: siblings } : {}),
        taskRelationshipTypeDeleteWins: true,
        meta: {
          isPersistent: true,
          entityType: 'TASK_RELATIONSHIP_TYPE',
          entityId: id,
          // The action creator declares the whole cascade footprint (id plus
          // `additionalIds`) as the op's conflict scope; mirror it so the
          // captured op carries the same declaration as the settings path.
          entityIds: [id, ...siblings],
          opType: 'DEL',
        },
      });
    },
    { id: typeId, additionalIds },
  );
  await expect
    .poll(async () => (await readTypes(client))[typeId], {
      timeout: 15000,
      message: `type ${typeId} removed from the store`,
    })
    .toBeUndefined();
};

type RaceOrder = 'delete-first' | 'edit-first';

const runRace = async (
  browser: Browser,
  baseURL: string,
  testRunId: string,
  order: RaceOrder,
): Promise<void> => {
  let clientA: SimulatedE2EClient | null = null;
  let clientB: SimulatedE2EClient | null = null;

  try {
    const setup = await setupTwoClients(browser, baseURL, testRunId, 'RT-sib-del');
    clientA = setup.clientA;
    clientB = setup.clientB;
    const { titles } = setup;

    // --- build the label collision across the two offline clients ---
    // A creates the older record and links two tasks with it while offline.
    const older: StoredType = {
      id: 'collision-older',
      forwardLabel: 'links to',
      modified: 1_700_000_020_000,
      createdAt: 1_700_000_020_000,
    };
    await addType(clientA, older);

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
    ).toEqual([{ typeId: older.id }]);

    // B independently adds a type whose label collides case-insensitively, with
    // a newer edit stamp so the collision winner is deterministic.
    const newer: StoredType = {
      id: 'collision-newer',
      forwardLabel: 'LINKS TO',
      modified: 1_700_000_021_000,
      createdAt: 1_700_000_021_000,
    };
    await addType(clientB, newer);

    await syncBoth(clientA, clientB, 'a-first');
    await expectSameTypes(clientA, clientB, [older.id, newer.id]);

    // --- the race: delete of the winner vs a rename of the sibling ---
    const renamedSibling: StoredType = {
      id: older.id,
      forwardLabel: 'renamed by B',
      modified: 1_700_000_022_000,
      // Renaming carries the identity a collision is resolved by.
      createdAt: older.createdAt,
    };

    if (order === 'delete-first') {
      // A deletes the winner (whole collision group) and uploads; B has not
      // downloaded the delete yet.
      await deleteRelationshipType(clientA, newer.id, [older.id]);
      await clientA.sync.syncAndWait();
      await updateType(clientB, renamedSibling);
      await clientB.sync.syncAndWait();
    } else {
      // B's sibling rename reaches the server first; A's delete follows.
      await updateType(clientB, renamedSibling);
      await clientB.sync.syncAndWait();
      await deleteRelationshipType(clientA, newer.id, [older.id]);
      await clientA.sync.syncAndWait();
    }

    // --- settle: one more round each ---
    await clientA.sync.syncAndWait();
    await clientB.sync.syncAndWait();
    await clientA.sync.syncAndWait();

    // --- convergence: no record on one device that the other lacks ---
    const [typesA, typesB] = await Promise.all([readTypes(clientA), readTypes(clientB)]);
    expect(Object.keys(typesA).sort(), 'A stored vocabulary ids').toEqual(
      Object.keys(typesB).sort(),
    );
    for (const id of Object.keys(typesA)) {
      expect(definitionOf(typesB[id]), `B converged on ${id}`).toEqual(
        definitionOf(typesA[id]),
      );
    }

    const [relationshipsA, relationshipsB] = await Promise.all([
      readStoredRelationships(clientA, [titles.source, titles.target]),
      readStoredRelationships(clientB, [titles.source, titles.target]),
    ]);
    expect(relationshipsB, 'B converged on A relationships').toEqual(relationshipsA);
    expect(relationshipsA, 'the delete cascade removed the relationship').toEqual([]);

    // The visible vocabulary is gone on both devices.
    for (const client of [clientA, clientB]) {
      await openRelationshipTypesSection(client.page);
      await expect(settingsTypeItem(client.page, older.id)).toHaveCount(0);
      await expect(settingsTypeItem(client.page, newer.id)).toHaveCount(0);
    }
  } finally {
    if (clientA) await closeClient(clientA);
    if (clientB) await closeClient(clientB);
  }
};

test.describe('@supersync Task relationship type delete vs concurrent sibling edit (#18)', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('delete of the winner wins when it reaches the server before a sibling rename (#18) @supersync', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    await runRace(browser, baseURL!, testRunId, 'delete-first');
  });

  test('delete of the winner wins when a sibling rename reaches the server first (#18) @supersync', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    await runRace(browser, baseURL!, testRunId, 'edit-first');
  });
});
