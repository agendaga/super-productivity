import { test, expect } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { enableRelatedTasks } from '../../utils/app-features';
import { allowDevErrorsInCurrentTest } from '../../utils/runtime-errors';
import { readLocalOpEntries } from '../../utils/audit-error-paths-helpers';
import {
  addRelationshipType,
  blockWsDownload,
  createRelationship,
  deleteRelationshipType,
  openTaskPanel,
  readStoredRelationships,
  RELATED_TO_TYPE,
} from '../../utils/relationship-types';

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
 * In both, the type is gone on both devices. A relationship op that reaches a
 * device after the delete still stores the reference (a reducer pass cannot
 * see the other entity), which post-sync validation treats as invalid state:
 * it repairs the task and writes a REPAIR op, so the raw stored
 * task.relationships converge to empty on both devices. The assertion below is
 * on that stored state, not the read path: filtering unknown type ids on read
 * would only hide the divergence instead of proving convergence.
 */

const TYPE_ID = RELATED_TO_TYPE.id;

type Outcome = {
  typeExists: boolean;
  tasksPresent: boolean;
};

const readOutcome = async (
  client: SimulatedE2EClient,
  titles: { source: string; target: string },
): Promise<Outcome> =>
  client.page.evaluate(
    ({ sourceTitle, targetTitle, typeId }) => {
      type TaskLike = { id: string; title: string };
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

      return {
        typeExists: !!types[typeId],
        tasksPresent: !!source && !!target,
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
  // The late addition leaves a dangling typeId on purpose: validation is
  // expected to fail once, log the invariant error, and repair it with a
  // REPAIR op. Allow only that error; anything else still fails the test.
  allowDevErrorsInCurrentTest(/relationship typeId from task not existing/);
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

    // --- settle: symmetric rounds, so an op written at the end of one
    // device's sync (e.g. the REPAIR below) still gets uploaded ---
    await clientA.sync.syncAndWait();
    await clientB.sync.syncAndWait();
    await clientA.sync.syncAndWait();
    await clientB.sync.syncAndWait();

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
    };
    expect(outcomeA, 'A converged on the delete').toEqual(expected);
    expect(outcomeB, 'B converged on the delete').toEqual(expected);

    // The raw stored relationships, not a filtered view: the late add leaves a
    // dangling typeId on whichever device applied it after the delete, and the
    // post-sync validation repair (with its REPAIR op) lands at the end of the
    // sync that applied the late add — so poll instead of reading once.
    for (const client of [clientA, clientB]) {
      await expect
        .poll(
          async () => readStoredRelationships(client, [titles.source, titles.target]),
          {
            timeout: 15000,
            message: `${client.clientName}: raw stored relationships converge to empty`,
          },
        )
        .toEqual([]);
    }

    // The repair path ran for real: the device that applied the late add after
    // the delete had its stored state validated at the end of that sync, which
    // wrote a REPAIR op and uploaded it. Without this, local-only healing (or
    // a repair that never reached the other device) would pass the state
    // assertions above.
    const opEntries = [
      ...(await readLocalOpEntries(clientA.page)),
      ...(await readLocalOpEntries(clientB.page)),
    ];
    const repairEntries = opEntries.filter((entry) => entry.opType === 'REPAIR');
    expect(
      repairEntries.length,
      'the end-of-sync validation wrote a REPAIR op',
    ).toBeGreaterThan(0);
    expect(
      repairEntries.some((entry) => entry.isSynced),
      'the REPAIR op was uploaded',
    ).toBe(true);

    // The panel hides the dangling reference on both devices.
    for (const client of [clientA, clientB]) {
      await openTaskPanel(client.page, sourceTitle);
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
