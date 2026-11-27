import { expect, test } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { enableRelatedTasks } from '../../utils/app-features';
import type { Locator, Page } from '@playwright/test';

/**
 * #18: relationship-type definitions converge across devices without an extra
 * merge operation.
 *
 * Three real-sync scenarios:
 *
 * 1. **Independent additions** — two devices each add a differently labelled
 *    type while offline; both survive.
 * 2. **Concurrent edits of one type** — both devices edit the same type
 *    offline; both converge on one complete definition, never a field mix.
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

const blockWsDownload = async (
  client: SimulatedE2EClient,
  blocked: boolean,
): Promise<void> => {
  await client.page.evaluate((b) => {
    (
      globalThis as unknown as { __SP_E2E_BLOCK_WS_DOWNLOAD?: boolean }
    ).__SP_E2E_BLOCK_WS_DOWNLOAD = b;
  }, blocked);
};

type StoredType = {
  id: string;
  forwardLabel: string;
  inverseLabel?: string;
  modified: number;
  createdAt?: number;
};

/**
 * The part of a record every replica must agree on. `modified` is excluded: the
 * LWW path intentionally re-stamps it with each device's local application time.
 */
const definitionOf = ({
  id,
  forwardLabel,
  inverseLabel,
  createdAt,
}: StoredType): Partial<StoredType> => ({
  id,
  forwardLabel,
  ...(inverseLabel !== undefined ? { inverseLabel } : {}),
  ...(createdAt !== undefined ? { createdAt } : {}),
});

const dispatchTypeAction = async (
  client: SimulatedE2EClient,
  action: { type: string; taskRelationshipType: StoredType },
): Promise<void> => {
  await client.page.evaluate((a) => {
    type StoreLike = { dispatch: (action: unknown) => void };
    const store = (globalThis as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
      .__e2eTestHelpers?.store;
    if (!store) throw new Error('__e2eTestHelpers.store missing');
    const opType = a.type.includes('Add')
      ? 'CRT'
      : a.type.includes('Update')
        ? 'UPD'
        : 'DEL';
    store.dispatch({
      ...a,
      meta: {
        isPersistent: true,
        entityType: 'TASK_RELATIONSHIP_TYPE',
        entityId: a.taskRelationshipType.id,
        opType,
      },
    });
  }, action);
};

const addType = async (client: SimulatedE2EClient, type: StoredType): Promise<void> => {
  await dispatchTypeAction(client, {
    type: '[RelationshipType] Add RelationshipType',
    taskRelationshipType: type,
  });
  await waitForType(client, type.id);
};

const updateType = async (
  client: SimulatedE2EClient,
  type: StoredType,
): Promise<void> => {
  await dispatchTypeAction(client, {
    type: '[RelationshipType] Update RelationshipType',
    taskRelationshipType: type,
  });
  await waitForType(client, type.id, type.forwardLabel);
};

const readTypes = (client: SimulatedE2EClient): Promise<Record<string, StoredType>> =>
  client.page.evaluate(() => {
    type State = {
      taskRelationshipType?: { entities?: Record<string, StoredType | undefined> };
    };
    const store = (
      globalThis as unknown as {
        __e2eTestHelpers?: {
          store?: {
            subscribe: (next: (state: State) => void) => { unsubscribe: () => void };
          };
        };
      }
    ).__e2eTestHelpers?.store;
    if (!store) throw new Error('__e2eTestHelpers.store missing');
    let state: State | undefined;
    store.subscribe((value) => (state = value)).unsubscribe();
    return Object.fromEntries(
      Object.entries(state?.taskRelationshipType?.entities ?? {}).filter(
        (entry): entry is [string, StoredType] => !!entry[1],
      ),
    );
  });

const waitForType = async (
  client: SimulatedE2EClient,
  id: string,
  forwardLabel?: string,
): Promise<void> => {
  await expect
    .poll(
      async () => {
        const type = (await readTypes(client))[id];
        if (!type) return undefined;
        return forwardLabel === undefined ? type.id : type.forwardLabel;
      },
      { timeout: 15000, message: `type ${id} reached the store` },
    )
    .toBe(forwardLabel ?? id);
};

const readStoredRelationships = (
  client: SimulatedE2EClient,
  titles: string[],
): Promise<{ typeId: string }[]> =>
  client.page.evaluate((wanted) => {
    type TaskLike = { title: string; relationships?: { typeId: string }[] };
    type State = {
      tasks?: { entities?: Record<string, TaskLike | undefined> };
      task?: { entities?: Record<string, TaskLike | undefined> };
    };
    const store = (
      globalThis as unknown as {
        __e2eTestHelpers?: {
          store?: {
            subscribe: (next: (state: State) => void) => { unsubscribe: () => void };
          };
        };
      }
    ).__e2eTestHelpers?.store;
    if (!store) throw new Error('__e2eTestHelpers.store missing');
    let state: State | undefined;
    store.subscribe((value) => (state = value)).unsubscribe();
    // The canonical copy lives on the lower task id, so read both endpoints.
    return Object.values(state?.tasks?.entities ?? state?.task?.entities ?? {})
      .filter((task) => wanted.some((title) => task?.title.includes(title)))
      .flatMap((task) => task?.relationships ?? [])
      .map((relationship) => ({ typeId: relationship.typeId }));
  }, titles);

const openTaskPanel = async (page: Page, title: string): Promise<void> => {
  const panel = page.locator('task-detail-panel');
  const taskTitle = panel.locator('.task-title-wrapper task-title');
  if (!(await taskTitle.isVisible()) || !(await taskTitle.innerText()).includes(title)) {
    // Related rows repeat the related task's title, so anchor on the task's own
    // title element instead of a hasText filter on <task>.
    const task = page.locator('task').filter({
      has: page.locator('task-title').filter({ hasText: title }),
    });
    await expect(async () => {
      await task.hover();
      await task
        .getByRole('button', { name: 'Show/hide task panel' })
        .click({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
  }
  const header = panel
    .locator('mat-expansion-panel-header')
    .filter({ hasText: 'Related tasks' });
  await header.waitFor({ state: 'visible' });
  if ((await header.getAttribute('aria-expanded')) !== 'true') {
    await header.click();
  }
};

const openRelationshipTypesSection = async (page: Page): Promise<void> => {
  await page.goto('/#/config');
  await page.waitForLoadState('networkidle');

  const search = page.locator('.settings-search input');
  await search.fill('Relationship types');
  const results = page.locator('.mat-mdc-autocomplete-panel');
  await expect(results).toBeVisible();
  await results
    .locator('mat-option')
    .filter({ hasText: 'Relationship types' })
    .first()
    .click();

  await expect(
    page.locator('.relationship-types-section collapsible .collapsible-panel'),
  ).toBeVisible({ timeout: 5000 });
};

const settingsTypeItem = (page: Page, typeId: string): Locator =>
  page.locator(
    `.relationship-types-section .relationship-types__item[data-type-id="${typeId}"]`,
  );

/** Both devices hold the same definitions for the given ids. */
const expectSameTypes = async (
  clientA: SimulatedE2EClient,
  clientB: SimulatedE2EClient,
  ids: string[],
): Promise<void> => {
  const [typesA, typesB] = await Promise.all([readTypes(clientA), readTypes(clientB)]);
  for (const id of ids) {
    expect(typesA[id], `A has ${id}`).toBeTruthy();
    expect(definitionOf(typesB[id]), `B converged on ${id}`).toEqual(
      definitionOf(typesA[id]),
    );
  }
};

const syncBoth = async (
  clientA: SimulatedE2EClient,
  clientB: SimulatedE2EClient,
  order: 'a-first' | 'b-first',
): Promise<void> => {
  if (order === 'a-first') {
    await clientA.sync.syncAndWait();
    await clientB.sync.syncAndWait();
    await clientA.sync.syncAndWait();
    await clientB.sync.syncAndWait();
  } else {
    await clientB.sync.syncAndWait();
    await clientA.sync.syncAndWait();
    await clientB.sync.syncAndWait();
    await clientA.sync.syncAndWait();
  }
};

type Clients = {
  titles: { source: string; target: string };
  clientA: SimulatedE2EClient;
  clientB: SimulatedE2EClient;
};

/**
 * Two clients with the same two tasks, related tasks on, and WebSocket
 * downloads blocked so every later transfer happens in an explicit sync.
 */
const setupTwoClients = async (
  browser: Parameters<typeof createSimulatedClient>[0],
  baseURL: string,
  testRunId: string,
): Promise<Clients> => {
  const uniqueId = Date.now();
  const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
  const titles = {
    source: `RT-conflict-src-${uniqueId}`,
    target: `RT-conflict-dst-${uniqueId}`,
  };

  const clientA = await createSimulatedClient(browser, baseURL, 'A', testRunId);
  await clientA.sync.setupSuperSync(syncConfig);
  await enableRelatedTasks(clientA.page);
  await clientA.workView.addTask(titles.source);
  await clientA.workView.addTask(titles.target);
  await waitForTask(clientA.page, titles.source);
  await waitForTask(clientA.page, titles.target);
  await clientA.sync.syncAndWait();

  const clientB = await createSimulatedClient(browser, baseURL, 'B', testRunId);
  await clientB.sync.setupSuperSync(syncConfig);
  await clientB.sync.syncAndWait();
  await waitForTask(clientB.page, titles.source);
  await waitForTask(clientB.page, titles.target);

  await blockWsDownload(clientA, true);
  await blockWsDownload(clientB, true);

  return { titles, clientA, clientB };
};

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
      const setup = await setupTwoClients(browser, baseURL!, testRunId);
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
        const setup = await setupTwoClients(browser, baseURL!, testRunId);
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
        expect(winner).toBeTruthy();
        if (winner.forwardLabel === 'blocks A') {
          expect(winner.inverseLabel, 'A won as a complete directed definition').toBe(
            'blocked by A',
          );
        } else {
          expect(winner.forwardLabel, 'B won as a complete definition').toBe('blocks B');
          expect('inverseLabel' in winner).toBe(false);
        }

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
        const setup = await setupTwoClients(browser, baseURL!, testRunId);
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
