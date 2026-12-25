import { expect, test } from '../../fixtures/test.fixture';
import type { Locator, Page } from '@playwright/test';
import {
  enablePluginWithVerification,
  waitForPluginAssets,
  waitForPluginManagementInit,
} from '../../helpers/plugin-test.helpers';
import { flushPendingWrites } from '../../utils/waits';

/**
 * Blocking is owned by the bundled Task Dependencies plugin, core only reads
 * its synced `deps:<taskId>` records: completing a task with an open blocker
 * asks first, and the user may override. The spec seeds a blocker the same way
 * the plugin writes it — through the plugin's own `persistDataSynced` API — so
 * the whole persistence path the gate reads is exercised.
 */

const PLUGIN_NAME = 'Task Dependencies & Gantt (experimental)';
const PLUGIN_VIEW_URL = '/#/plugins/task-dependencies/index';
const PLUGIN_IFRAME = 'plugin-index iframe';

const taskByTitle = (page: Page, title: string): Locator =>
  page.locator('task').filter({
    has: page.locator('task-title').filter({ hasText: title }),
  });

const isTaskDone = (page: Page, title: string): Promise<boolean> =>
  page.evaluate((taskTitle) => {
    type TaskLike = { title?: string; isDone?: boolean };
    type State = { tasks?: { entities?: Record<string, TaskLike | undefined> } };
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
    const task = Object.values(state?.tasks?.entities ?? {}).find((candidate) =>
      candidate?.title?.includes(taskTitle),
    );
    if (!task) throw new Error('Expected task missing from store: ' + taskTitle);
    return task.isDone === true;
  }, title);

const readTaskId = async (page: Page, title: string): Promise<string> =>
  page.evaluate((taskTitle) => {
    type TaskLike = { id: string; title?: string };
    type State = { tasks?: { entities?: Record<string, TaskLike | undefined> } };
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
    const task = Object.values(state?.tasks?.entities ?? {}).find((candidate) =>
      candidate?.title?.includes(taskTitle),
    );
    if (!task) throw new Error('Expected task missing from store: ' + taskTitle);
    return task.id;
  }, title);

const enableTaskDependenciesPlugin = async (page: Page): Promise<void> => {
  if (!(await waitForPluginAssets(page))) {
    throw new Error('Plugin assets not available — run `npm run prebuild`');
  }
  if (!(await waitForPluginManagementInit(page))) {
    throw new Error('Plugin management failed to initialize');
  }
  if (!(await enablePluginWithVerification(page, PLUGIN_NAME, 15000))) {
    throw new Error(`Failed to enable ${PLUGIN_NAME}`);
  }
};

/** Writes one `deps:<taskId>` record through the plugin's own synced API. */
const persistBlocker = async (
  page: Page,
  blockedTaskId: string,
  blockerTaskId: string,
): Promise<void> => {
  await page.goto(PLUGIN_VIEW_URL);
  const iframe = page.locator(PLUGIN_IFRAME);
  await iframe.waitFor({ state: 'visible', timeout: 15000 });
  const frame = page.frameLocator(PLUGIN_IFRAME);
  await frame.locator('body').waitFor({ state: 'visible', timeout: 15000 });
  await frame.locator('body').evaluate(
    async (_el, { blocked, blocker }: { blocked: string; blocker: string }) => {
      const api = (
        window as unknown as {
          PluginAPI: {
            persistDataSynced: (data: string, key?: string) => Promise<void>;
          };
        }
      ).PluginAPI;
      await api.persistDataSynced(
        JSON.stringify({ v: 1, blockedBy: [blocker] }),
        `deps:${blocked}`,
      );
    },
    { blocked: blockedTaskId, blocker: blockerTaskId },
  );
  // The persistence layer rate-limits commits; give the write time to land in
  // the store and the op-log before completing anything.
  await page.waitForTimeout(1500);
  await flushPendingWrites(page);
  // Return to the work view: the task rows and done toggles live there.
  await page.goto('/#/project/INBOX_PROJECT/tasks');
};

test.describe('Task blocking (via the Task Dependencies plugin)', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('asks before completing a blocked task and allows an override', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await enableTaskDependenciesPlugin(page);
    // The plugin page leaves the app off the work view; task creation needs it.
    await page.goto('/#/project/INBOX_PROJECT/tasks');
    await workViewPage.addTask('The blocker');
    await workViewPage.addTask('The blocked task');
    await expect(taskByTitle(page, 'The blocked task')).toBeVisible();

    const blockerId = await readTaskId(page, 'The blocker');
    const blockedId = await readTaskId(page, 'The blocked task');
    await persistBlocker(page, blockedId, blockerId);

    // Cancel keeps the task open.
    await taskByTitle(page, 'The blocked task').locator('done-toggle').first().click();
    const dialog = page.locator('dialog-blocked-task');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('The blocker');
    await dialog.getByRole('button', { name: /cancel/i }).click();
    await expect(dialog).toHaveCount(0);
    // A mistaken confirmation schedules completion after the 200 ms checkmark animation.
    await page.evaluate(
      () => new Promise<void>((resolve) => window.setTimeout(resolve, 350)),
    );
    expect(await isTaskDone(page, 'The blocked task')).toBe(false);

    // Override completes it.
    await taskByTitle(page, 'The blocked task').locator('done-toggle').first().click();
    await expect(dialog).toBeVisible();
    await page.locator('[e2e="completeAnywayBtn"]').click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => isTaskDone(page, 'The blocked task'), { timeout: 5000 })
      .toBe(true);
  });

  test('completes a task without prompting once its blocker records are gone', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await enableTaskDependenciesPlugin(page);
    // The plugin page leaves the app off the work view; task creation needs it.
    await page.goto('/#/project/INBOX_PROJECT/tasks');
    await workViewPage.addTask('Off blocker');
    await workViewPage.addTask('Off blocked task');
    await expect(taskByTitle(page, 'Off blocked task')).toBeVisible();

    const blockerId = await readTaskId(page, 'Off blocker');
    const blockedId = await readTaskId(page, 'Off blocked task');
    await persistBlocker(page, blockedId, blockerId);

    // The plugin clears a record by writing an empty list (there is no delete
    // for synced keys), which the gate reads as "nothing blocks this task".
    await page.goto(PLUGIN_VIEW_URL);
    const iframe = page.locator(PLUGIN_IFRAME);
    await iframe.waitFor({ state: 'visible', timeout: 15000 });
    const frame = page.frameLocator(PLUGIN_IFRAME);
    await frame.locator('body').evaluate(async (_el, blockedTaskId: string) => {
      const api = (
        window as unknown as {
          PluginAPI: {
            persistDataSynced: (data: string, key?: string) => Promise<void>;
          };
        }
      ).PluginAPI;
      await api.persistDataSynced(
        JSON.stringify({ v: 1, blockedBy: [] }),
        `deps:${blockedTaskId}`,
      );
    }, blockedId);
    await page.waitForTimeout(1500);
    await flushPendingWrites(page);

    await page.goto('/#/project/INBOX_PROJECT/tasks');
    await page.waitForLoadState('networkidle');

    await taskByTitle(page, 'Off blocked task').locator('done-toggle').first().click();
    await expect(page.locator('dialog-blocked-task')).toHaveCount(0);
    await expect
      .poll(() => isTaskDone(page, 'Off blocked task'), { timeout: 5000 })
      .toBe(true);
  });
});
