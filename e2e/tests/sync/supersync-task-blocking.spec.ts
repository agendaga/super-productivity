import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { waitForTask } from '../../utils/supersync-helpers';
import { enableRelatedTasks } from '../../utils/app-features';

import { countLocalRepairOps } from '../../utils/audit-error-paths-helpers';
import {
  blockBackgroundSync,
  readTasks,
  openLinkedTasks,
} from '../../utils/task-relationships';

test.describe('@supersync Built-in blocking link survives sync', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('a built-in blocking link survives sync and end-of-sync validation @supersync', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(240000);
    const left = `Waiting-${testRunId}`;
    const right = `Blocker-${testRunId}`;
    const clients: SimulatedE2EClient[] = [];

    try {
      const config = getSuperSyncConfig(await createTestUser(testRunId));
      const clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      clients.push(clientA);
      await clientA.sync.setupSuperSync(config);
      await enableRelatedTasks(clientA.page, { blocking: true });
      await clientA.workView.addTask(left);
      await clientA.workView.addTask(right);
      await waitForTask(clientA.page, left);
      await waitForTask(clientA.page, right);
      await clientA.sync.syncAndWait();

      const clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      clients.push(clientB);
      await clientB.sync.setupSuperSync(config);
      await clientB.sync.syncAndWait();
      await enableRelatedTasks(clientB.page, { blocking: true });
      await waitForTask(clientB.page, left);
      await waitForTask(clientB.page, right);
      await Promise.all(clients.map(blockBackgroundSync));

      await openLinkedTasks(clientA, left);
      const panel = clientA.page.locator('task-related-tasks-panel');
      await panel.locator('.related-tasks-panel__type-select').selectOption('blocked by');
      await panel.locator('select-task input').fill(right);
      await clientA.page.getByRole('option', { name: right }).click();
      await expect(
        panel.locator('.related-tasks-panel__item').filter({ hasText: right }),
      ).toBeVisible();
      await clientA.page.keyboard.press('Escape');
      const stored = async (client: SimulatedE2EClient): Promise<void> => {
        const [waiting, blocker] = await readTasks(client, [left, right]);
        const forward = blocker.id < waiting.id;
        expect(blocker.relationships).toEqual(
          forward ? [{ type: 'blocks', targetTaskId: waiting.id }] : [],
        );
        expect(waiting.relationships).toEqual(
          forward ? [] : [{ type: 'blocked by', targetTaskId: blocker.id }],
        );
      };
      await stored(clientA);
      await clientA.sync.syncAndWait();
      await clientB.sync.syncAndWait();
      await clientB.workView.addTask('Blocking link unrelated task');
      await clientB.sync.syncAndWait();
      await clientA.sync.syncAndWait();
      for (const client of clients) {
        await client.sync.syncAndWait();
        await stored(client);
        expect(await countLocalRepairOps(client.page)).toBe(0);
      }
    } finally {
      for (const client of clients) await closeClient(client);
    }
  });
});
