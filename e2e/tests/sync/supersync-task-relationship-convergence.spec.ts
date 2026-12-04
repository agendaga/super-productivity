import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { enableRelatedTasks } from '../../utils/app-features';
import {
  addRelationshipType,
  createRelationship,
  openTaskPanel,
  RELATED_TO_TYPE,
} from '../../utils/relationship-types';

interface StoredTask {
  id: string;
  title: string;
  parentId?: string;
  relationships: { targetTaskId: string; typeId: string; reversed?: boolean }[];
}

const blockBackgroundSync = async (client: SimulatedE2EClient): Promise<void> => {
  await client.page.evaluate(() => {
    const flags = globalThis as typeof globalThis & Record<string, boolean>;
    flags['__SP_E2E_BLOCK_AUTO_SYNC'] = true;
    flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
    flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
  });
};

const readTasks = async (
  client: SimulatedE2EClient,
  titles: string[],
): Promise<StoredTask[]> =>
  client.page.evaluate((taskTitles) => {
    type TaskLike = {
      id: string;
      title: string;
      parentId?: string;
      relationships?: { targetTaskId: string; typeId: string; reversed?: boolean }[];
    };
    type State = {
      tasks?: { entities?: Record<string, TaskLike | undefined> };
      task?: { entities?: Record<string, TaskLike | undefined> };
    };
    const store = (
      window as unknown as {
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
    return taskTitles.map((title) => {
      const task = Object.values(
        state?.tasks?.entities ?? state?.task?.entities ?? {},
      ).find((candidate) => candidate?.title.includes(title));
      if (!task) throw new Error(`Task not found: ${title}`);
      return {
        id: task.id,
        title: task.title,
        ...(task.parentId ? { parentId: task.parentId } : {}),
        relationships: task.relationships ?? [],
      };
    });
  }, titles);

const convertToSubTask = async (
  client: SimulatedE2EClient,
  childTitle: string,
  parentTitle: string,
): Promise<void> => {
  await client.page.evaluate(
    ({ child, parent }) => {
      type TaskLike = { id: string; title: string };
      type State = {
        tasks?: { entities?: Record<string, TaskLike | undefined> };
        task?: { entities?: Record<string, TaskLike | undefined> };
      };
      const store = (
        window as unknown as {
          __e2eTestHelpers?: {
            store?: {
              subscribe: (next: (state: State) => void) => {
                unsubscribe: () => void;
              };
              dispatch: (action: unknown) => void;
            };
          };
        }
      ).__e2eTestHelpers?.store;
      if (!store) throw new Error('__e2eTestHelpers.store missing');
      let state: State | undefined;
      store.subscribe((value) => (state = value)).unsubscribe();
      const tasks = Object.values(state?.tasks?.entities ?? state?.task?.entities ?? {});
      const childTask = tasks.find((task) => task?.title.includes(child));
      const parentTask = tasks.find((task) => task?.title.includes(parent));
      if (!childTask || !parentTask) throw new Error('Conversion task not found');
      store.dispatch({
        type: '[Task Shared] convertToSubTask',
        taskId: childTask.id,
        targetParentId: parentTask.id,
        afterTaskId: null,
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: childTask.id,
          opType: 'UPD',
        },
      });
    },
    { child: childTitle, parent: parentTitle },
  );
};

test.describe('@supersync task relationship convergence', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  for (const firstUploader of ['A', 'B'] as const) {
    test(`deduplicates opposite-end creates and removes once when ${firstUploader} uploads first`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(240000);
      const left = `Relationship-left-${testRunId}`;
      const right = `Relationship-right-${testRunId}`;
      const clients: SimulatedE2EClient[] = [];

      try {
        const config = getSuperSyncConfig(await createTestUser(testRunId));
        const clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
        clients.push(clientA);
        await clientA.sync.setupSuperSync(config);
        await enableRelatedTasks(clientA.page);
        await addRelationshipType(clientA.page, RELATED_TO_TYPE);
        await clientA.workView.addTask(left);
        await clientA.workView.addTask(right);
        await waitForTask(clientA.page, left);
        await waitForTask(clientA.page, right);
        await clientA.sync.syncAndWait();

        const clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
        clients.push(clientB);
        await clientB.sync.setupSuperSync(config);
        await clientB.sync.syncAndWait();
        await enableRelatedTasks(clientB.page);
        await waitForTask(clientB.page, left);
        await waitForTask(clientB.page, right);
        await Promise.all(clients.map(blockBackgroundSync));

        await createRelationship(clientA, left, right);
        await createRelationship(clientB, right, left);

        const [leftTask, rightTask] = await readTasks(clientA, [left, right]);
        const holderTitle = leftTask.id < rightTask.id ? left : right;
        const targetTitle = holderTitle === left ? right : left;
        const uploader = firstUploader === 'A' ? clientA : clientB;
        const other = firstUploader === 'A' ? clientB : clientA;
        await uploader.sync.syncAndWait();
        await other.sync.syncAndWait();
        await uploader.sync.syncAndWait();
        await other.sync.syncAndWait();

        const expected = [
          {
            targetTaskId: (await readTasks(clientA, [targetTitle]))[0].id,
            typeId: 'related-to',
          },
        ];
        const assertCanonicalAndVisible = async (): Promise<void> => {
          for (const client of clients) {
            const tasks = await readTasks(client, [left, right]);
            expect(
              tasks.find((task) => task.title.includes(holderTitle))?.relationships,
            ).toEqual(expected);
            expect(
              tasks.find((task) => task.title.includes(targetTitle))?.relationships,
            ).toEqual([]);
            await openTaskPanel(client.page, left);
            await expect(
              client.page.locator('task-related-tasks-panel .related-tasks-panel__item'),
            ).toHaveCount(1);
            await client.page.keyboard.press('Escape');
          }
        };
        await assertCanonicalAndVisible();

        await openTaskPanel(clientB.page, targetTitle);
        const removeLink = clientB.page.locator(
          'task-related-tasks-panel .related-tasks-panel__remove',
        );
        await removeLink.focus();
        await removeLink.press('Enter');
        await clientB.sync.syncAndWait();
        await clientA.sync.syncAndWait();

        for (const client of clients) {
          const tasks = await readTasks(client, [left, right]);
          expect(tasks.flatMap((task) => task.relationships)).toEqual([]);
        }
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }

  for (const createFirst of [true, false]) {
    test(`keeps a relationship created ${createFirst ? 'before' : 'after'} subtask conversion`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(240000);
      const first = `Relationship-first-${testRunId}`;
      const second = `Relationship-second-${testRunId}`;
      const parent = `Relationship-parent-${testRunId}`;
      const clients: SimulatedE2EClient[] = [];

      try {
        const config = getSuperSyncConfig(await createTestUser(testRunId));
        const clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
        clients.push(clientA);
        await clientA.sync.setupSuperSync(config);
        await enableRelatedTasks(clientA.page);
        await addRelationshipType(clientA.page, RELATED_TO_TYPE);
        await clientA.workView.addTask(first);
        await clientA.workView.addTask(second);
        await clientA.workView.addTask(parent);
        await Promise.all(
          [first, second, parent].map((title) => waitForTask(clientA.page, title)),
        );
        await clientA.sync.syncAndWait();

        const clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
        clients.push(clientB);
        await clientB.sync.setupSuperSync(config);
        await clientB.sync.syncAndWait();
        await enableRelatedTasks(clientB.page);
        await Promise.all(
          [first, second, parent].map((title) => waitForTask(clientB.page, title)),
        );
        await Promise.all(clients.map(blockBackgroundSync));

        const [firstTask, secondTask] = await readTasks(clientA, [first, second]);
        const holderTitle = firstTask.id < secondTask.id ? first : second;
        const targetTitle = holderTitle === first ? second : first;
        const create = (): Promise<void> =>
          createRelationship(clientA, holderTitle, targetTitle);
        const convert = (): Promise<void> =>
          convertToSubTask(clientB, targetTitle, parent);
        if (createFirst) {
          await create();
          await clientA.page.waitForTimeout(50);
          await convert();
          await clientA.sync.syncAndWait();
          await clientB.sync.syncAndWait();
        } else {
          await convert();
          await clientA.page.waitForTimeout(50);
          await create();
          await clientB.sync.syncAndWait();
          await clientA.sync.syncAndWait();
        }
        await clientA.sync.syncAndWait();
        await clientB.sync.syncAndWait();

        const assertConverged = async (): Promise<void> => {
          for (const client of clients) {
            const tasks = await readTasks(client, [first, second, parent]);
            const holder = tasks.find((task) => task.title.includes(holderTitle))!;
            const target = tasks.find((task) => task.title.includes(targetTitle))!;
            expect(target.parentId).toBe(
              tasks.find((task) => task.title.includes(parent))!.id,
            );
            expect(holder.relationships).toEqual([
              { targetTaskId: target.id, typeId: 'related-to' },
            ]);
            await openTaskPanel(client.page, holderTitle);
            await expect(
              client.page.locator('task-related-tasks-panel .related-tasks-panel__item'),
            ).toHaveCount(0);
            await client.page.keyboard.press('Escape');
          }
        };
        await assertConverged();
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
