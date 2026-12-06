import { expect, test } from '../../fixtures/supersync.fixture';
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
 * #18: relationship-type definitions converge across devices without an extra
 * merge operation.
 *
 * Three real-sync scenarios:
 *
 * 1. **Independent additions** — two devices each add a differently labelled
 *    type while offline; both survive.
 * 2. **Concurrent edits of one type** — both devices edit the same type
 *    offline; B's edit is dispatched after A's, so its op carries the newer
 *    timestamp and both devices converge on B's complete definition, never a
 *    field mix, in both upload orders.
 * 3. **Label collision** — both devices add a type with the same label
 *    (differing only by case) while offline. The vocabulary is derived, not
 *    rewritten: both records stay stored, one winner is shown, and a
 *    relationship stored under the losing record resolves to the winner's
 *    label. Uploaded in both orders.
 *
 * Types are added through the store so the spec can pin ids and `modified`
 * stamps; the dispatch keeps the persistent meta, so the op is captured and
 * uploaded exactly like the settings UI path. Relationships are created through
 * the panel, which is the real user path and proves the picker sees the type.
 */

test.describe('@supersync Task relationship type convergence (#18)', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('keeps both offline additions with distinct labels (#18) @supersync', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;
    try {
      const setup = await setupTwoClients(browser, baseURL!, testRunId, 'RT-conflict');
      clientA = setup.clientA;
      clientB = setup.clientB;

      const typeA: StoredType = {
        id: 'offline-add-a',
        forwardLabel: 'ships with',
        modified: 1_700_000_000_000,
      };
      const typeB: StoredType = {
        id: 'offline-add-b',
        forwardLabel: 'ships to',
        inverseLabel: 'shipped from',
        modified: 1_700_000_001_000,
      };
      await addType(clientA, typeA);
      await addType(clientB, typeB);

      await syncBoth(clientA, clientB, 'a-first');

      await expectSameTypes(clientA, clientB, [typeA.id, typeB.id]);

      // Both definitions are still listed: nothing was merged or dropped.
      await openRelationshipTypesSection(clientA.page);
      await expect(settingsTypeItem(clientA.page, typeA.id)).toBeVisible();
      await expect(settingsTypeItem(clientA.page, typeB.id)).toBeVisible();

      await openRelationshipTypesSection(clientB.page);
      await expect(settingsTypeItem(clientB.page, typeA.id)).toBeVisible();
      await expect(settingsTypeItem(clientB.page, typeB.id)).toBeVisible();
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });

  for (const order of ['a-first', 'b-first'] as const) {
    test(`converges concurrent edits of one type to a complete definition (${order}) (#18) @supersync`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      let clientA: SimulatedE2EClient | null = null;
      let clientB: SimulatedE2EClient | null = null;
      try {
        const setup = await setupTwoClients(browser, baseURL!, testRunId, 'RT-conflict');
        clientA = setup.clientA;
        clientB = setup.clientB;

        // A keeps the type directed and renames both labels; B turns the same
        // type symmetric. A mixed result would be a directed label with no
        // inverse, or B's forward label with A's inverse.
        //
        // The id must not be the built-in `blocks` kind: the settings list
        // never renders a row for it, so the UI assertion below would not find
        // an element even though the records converge.
        const editedByA: StoredType = {
          id: 'concurrent-edit',
          forwardLabel: 'blocks A',
          inverseLabel: 'blocked by A',
          modified: 1_700_000_010_000,
        };
        const editedByB: StoredType = {
          id: 'concurrent-edit',
          forwardLabel: 'blocks B',
          modified: 1_700_000_010_500,
        };
        await updateType(clientA, editedByA);
        await updateType(clientB, editedByB);

        await syncBoth(clientA, clientB, order);

        const [typesA, typesB] = await Promise.all([
          readTypes(clientA),
          readTypes(clientB),
        ]);
        expect(definitionOf(typesB['concurrent-edit']), 'B converged on A').toEqual(
          definitionOf(typesA['concurrent-edit']),
        );

        const winner = typesA['concurrent-edit'];
        expect(winner, 'the edited type still exists on A').toBeTruthy();
        // B's edit was dispatched after A's, so its op carries the newer
        // timestamp and the LWW planner makes it the winner in both orders.
        expect(winner.forwardLabel, 'B won as a complete definition').toBe('blocks B');
        expect('inverseLabel' in winner).toBe(false);

        // The vocabulary shows exactly the winning definition.
        await openRelationshipTypesSection(clientA.page);
        await expect(settingsTypeItem(clientA.page, 'concurrent-edit')).toContainText(
          winner.forwardLabel,
        );
      } finally {
        if (clientA) await closeClient(clientA);
        if (clientB) await closeClient(clientB);
      }
    });

    test(`resolves a label collision to the winner and keeps stored links (${order}) (#18) @supersync`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      let clientA: SimulatedE2EClient | null = null;
      let clientB: SimulatedE2EClient | null = null;
      try {
        const setup = await setupTwoClients(browser, baseURL!, testRunId, 'RT-conflict');
        clientA = setup.clientA;
        clientB = setup.clientB;
        const { titles } = setup;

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

        // B independently adds a type whose label collides case-insensitively,
        // with a newer edit stamp so the winner is deterministic in both orders.
        const newer: StoredType = {
          id: 'collision-newer',
          forwardLabel: 'LINKS TO',
          modified: 1_700_000_021_000,
          createdAt: 1_700_000_021_000,
        };
        await addType(clientB, newer);

        await syncBoth(clientA, clientB, order);

        // Both records are stored everywhere: the merge is derived, not written.
        await expectSameTypes(clientA, clientB, [older.id, newer.id]);

        for (const client of [clientA, clientB]) {
          // The vocabulary lists the winner only.
          await openRelationshipTypesSection(client.page);
          await expect(settingsTypeItem(client.page, newer.id)).toContainText('LINKS TO');
          await expect(settingsTypeItem(client.page, older.id)).toHaveCount(0);

          // The relationship is untouched on the wire but reads as the winner.
          expect(
            await readStoredRelationships(client, [titles.source, titles.target]),
          ).toEqual([{ typeId: older.id }]);
          await client.page.goto('/#/tag/TODAY/tasks');
          await client.page.waitForLoadState('networkidle');
          await openTaskPanel(client.page, titles.source);
          await expect(
            client.page
              .locator('task-related-tasks-panel')
              .locator('.related-tasks-panel__item'),
          ).toHaveCount(1);
          await expect(
            client.page
              .locator('task-related-tasks-panel')
              .locator('.related-tasks-panel__type'),
          ).toHaveText('LINKS TO');
        }
      } finally {
        if (clientA) await closeClient(clientA);
        if (clientB) await closeClient(clientB);
      }
    });
  }
});
