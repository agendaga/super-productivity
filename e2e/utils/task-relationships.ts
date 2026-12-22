import { expect } from '@playwright/test';
import type { SimulatedE2EClient } from './supersync-helpers';
interface StoredTask {
  id: string;
  title: string;
  parentId?: string;
  relationships: { targetTaskId: string; type: string }[];
}

export const blockBackgroundSync = async (client: SimulatedE2EClient): Promise<void> => {
  await client.page.evaluate(() => {
    const flags = globalThis as typeof globalThis & Record<string, boolean>;
    flags['__SP_E2E_BLOCK_AUTO_SYNC'] = true;
    flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
    flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
  });
};

export const readTasks = async (
  client: SimulatedE2EClient,
  titles: string[],
): Promise<StoredTask[]> =>
  client.page.evaluate((taskTitles) => {
    type TaskLike = {
      id: string;
      title: string;
      parentId?: string;
      relationships?: { targetTaskId: string; type: string }[];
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

export const openLinkedTasks = async (
  client: SimulatedE2EClient,
  title: string,
): Promise<void> => {
  const taskTitle = client.page.locator(
    'task-detail-panel .task-title-wrapper task-title',
  );
  const header = client.page
    .locator('task-detail-panel mat-expansion-panel-header')
    .filter({ hasText: 'Related tasks' });
  if (!(await taskTitle.isVisible()) || !(await taskTitle.innerText()).includes(title)) {
    // The related-task rows inside a <task> element repeat the related task's
    // title, so a plain hasText filter on <task> matches both ends of a
    // relationship. Anchor on the task's own title element instead.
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
