import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { enableRelatedTasks } from '../../utils/app-features';
import { addRelationshipType, RELATED_TO_TYPE } from '../../utils/relationship-types';

/**
 * #17: deleting a relationship type removes the type and every relationship
 * using it, and the delete wins over an offline addition made with that type.
 *
 * B adds a relationship with type X after it downloaded X but while A's delete
 * of X is in flight, in both upload orders:
 *
 * - delete-first: A deletes X and uploads; B (download blocked) still sees X,
 *   adds a relationship, then syncs — it downloads the delete.
 * - add-first: B adds the relationship and uploads first; A deletes X and
 *   uploads the delete afterwards.
 *
 * In both, the type is gone on both devices and the relationship is not shown
 * anywhere. A relationship op that reaches a device after the delete still
 * stores the reference (a reducer pass cannot see the other entity), so the
 * assertion is on the read path: an unknown type id is hidden.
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

/**
 * Deletes a type through the store until the settings UI lands (#16). The
 * action keeps its persistent meta and delete-wins marker, so the op is
 * captured, uploaded and cascaded exactly like the UI path.
 */
const deleteRelationshipType = async (
  client: SimulatedE2EClient,
  typeId: string,
): Promise<void> => {
  await client.page.evaluate((id) => {
    const store = (
      globalThis as unknown as {
        __e2eTestHelpers?: { store?: { dispatch: (action: unknown) => void } };
      }
    ).__e2eTestHelpers?.store;
    if (!store) throw new Error('__e2eTestHelpers.store missing');
    store.dispatch({
      type: '[RelationshipType] Delete RelationshipType',
      id,
      taskRelationshipTypeDeleteWins: true,
      meta: {
        isPersistent: true,
        entityType: 'TASK_RELATIONSHIP_TYPE',
        entityId: id,
        opType: 'DEL',
      },
    });
  }, typeId);
};

const openLinkedTasks = async (
  client: SimulatedE2EClient,
  title: string,
): Promise<void> => {
  const panel = client.page.locator('task-detail-panel');
  const taskTitle = panel.locator('.task-title-wrapper task-title');
  const header = panel
    .locator('mat-expansion-panel-header')
    .filter({ hasText: 'Related tasks' });
  if (!(await taskTitle.isVisible()) || !(await taskTitle.innerText()).includes(title)) {
    // Related rows repeat the related task's title, so anchor on the task's own
    // title element instead of a hasText filter on <task>.
    const task = client.page.locator('task').filter({
      has: client.page.locator('task-title').filter({ hasText: title }),
    });
    await expect(async () => {
      await task.hover();
      await task
        .getByRole('button', { name: 'Show/hide task panel' })
        .click({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
  }
  await header.waitFor({ state: 'visible' });
  if ((await header.getAttribute('aria-expanded')) !== 'true') {
    await header.click();
  }
};

const createRelationship = async (
  client: SimulatedE2EClient,
  sourceTitle: string,
  targetTitle: string,
): Promise<void> => {
  await openLinkedTasks(client, sourceTitle);
  const panel = client.page.locator('task-detail-panel');
  const linkedTasks = panel.locator('task-related-tasks-panel');
  await linkedTasks
    .locator('.related-tasks-panel__type-select')
    .selectOption('related-to:f');
  await linkedTasks.locator('select-task input').fill(targetTitle);
  await client.page.getByRole('option', { name: targetTitle }).click();
  await expect(linkedTasks.locator('.related-tasks-panel__item')).toHaveCount(1);
};

const TYPE_ID = RELATED_TO_TYPE.id;

type Outcome = {
  typeExists: boolean;
  tasksPresent: boolean;
  /** Relationships whose type still exists, i.e. what the read path shows. */
  visibleRelationships: string[];
};

const readOutcome = async (
  client: SimulatedE2EClient,
  titles: { source: string; target: string },
): Promise<Outcome> =>
  client.page.evaluate(
    ({ sourceTitle, targetTitle, typeId }) => {
      type TaskLike = {
        id: string;
        title: string;
        relationships?: StoredLike[];
      };
      type StoredLike = { targetTaskId: string; typeId: string; reversed?: boolean };
      type State = {
        tasks?: { entities?: Record<string, TaskLike | undefined> };
        task?: { entities?: Record<string, TaskLike | undefined> };
        taskRelationshipType?: { entities?: Record<string, unknown> };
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

      const types = state?.taskRelationshipType?.entities ?? {};
      const tasks = Object.values(
        state?.tasks?.entities ?? state?.task?.entities ?? {},
      ).filter((task): task is TaskLike => !!task);
      const source = tasks.find((task) => task.title.includes(sourceTitle));
      const target = tasks.find((task) => task.title.includes(targetTitle));

      const visibleRelationships = tasks.flatMap((task) =>
        (task.relationships ?? [])
          .filter((relationship) => !!types[relationship.typeId])
          .map(
            (relationship) =>
              `${task.id}->${relationship.targetTaskId}:${relationship.typeId}`,
          ),
      );

      return {
        typeExists: !!types[typeId],
        tasksPresent: !!source && !!target,
        visibleRelationships,
      };
    },
    { sourceTitle: titles.source, targetTitle: titles.target, typeId: TYPE_ID },
  );

type RaceOrder = 'delete-first' | 'add-first';

const runRace = async (
  browser: Parameters<typeof createSimulatedClient>[0],
  baseURL: string,
  testRunId: string,
  order: RaceOrder,
): Promise<void> => {
  const uniqueId = Date.now();
  let clientA: SimulatedE2EClient | null = null;
  let clientB: SimulatedE2EClient | null = null;

  try {
    const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
    const sourceTitle = `RT-src-${uniqueId}`;
    const targetTitle = `RT-dst-${uniqueId}`;

    clientA = await createSimulatedClient(browser, baseURL, 'A', testRunId);
    await clientA.sync.setupSuperSync(syncConfig);
    await enableRelatedTasks(clientA.page);
    await addRelationshipType(clientA.page, RELATED_TO_TYPE);
    await clientA.workView.addTask(sourceTitle);
    await clientA.workView.addTask(targetTitle);
    await waitForTask(clientA.page, sourceTitle);
    await waitForTask(clientA.page, targetTitle);
    await clientA.sync.syncAndWait();

    clientB = await createSimulatedClient(browser, baseURL, 'B', testRunId);
    await clientB.sync.setupSuperSync(syncConfig);
    await clientB.sync.syncAndWait();
    await waitForTask(clientB.page, sourceTitle);
    await waitForTask(clientB.page, targetTitle);

    // All later downloads go through explicit syncs.
    await blockWsDownload(clientA, true);
    await blockWsDownload(clientB, true);

    if (order === 'delete-first') {
      // A deletes the type and uploads; B has not downloaded the delete yet.
      await deleteRelationshipType(clientA, TYPE_ID);
      await clientA.sync.syncAndWait();
      await createRelationship(clientB, sourceTitle, targetTitle);
      await clientB.sync.syncAndWait();
    } else {
      // B's relationship op reaches the server first; A's delete follows.
      await createRelationship(clientB, sourceTitle, targetTitle);
      await clientB.sync.syncAndWait();
      await deleteRelationshipType(clientA, TYPE_ID);
      await clientA.sync.syncAndWait();
    }

    // --- settle: one more round each ---
    await clientA.sync.syncAndWait();
    await clientB.sync.syncAndWait();
    await clientA.sync.syncAndWait();

    const titles = { source: sourceTitle, target: targetTitle };
    const outcomeA = await readOutcome(clientA, titles);
    const outcomeB = await readOutcome(clientB, titles);
    console.log(
      `[relationship-type-delete] ${order} outcome: ${JSON.stringify({
        A: outcomeA,
        B: outcomeB,
      })}`,
    );

    const expected: Outcome = {
      typeExists: false,
      tasksPresent: true,
      visibleRelationships: [],
    };
    expect(outcomeA, 'A converged on the delete').toEqual(expected);
    expect(outcomeB, 'B converged on the delete').toEqual(expected);

    // The panel hides the dangling reference on both devices.
    for (const client of [clientA, clientB]) {
      await openLinkedTasks(client, sourceTitle);
      await expect(
        client.page.locator('task-related-tasks-panel .related-tasks-panel__item'),
      ).toHaveCount(0);
      await client.page.keyboard.press('Escape');
    }
  } finally {
    if (clientA) await closeClient(clientA);
    if (clientB) await closeClient(clientB);
  }
};

test.describe('@supersync Task relationship type delete vs offline addition (#17)', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('type delete wins when it reaches the server before an offline addition (#17) @supersync', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    await runRace(browser, baseURL!, testRunId, 'delete-first');
  });

  test('type delete wins when an offline addition reaches the server first (#17) @supersync', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    await runRace(browser, baseURL!, testRunId, 'add-first');
  });
});
