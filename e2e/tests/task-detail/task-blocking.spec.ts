import { expect, test } from '../../fixtures/test.fixture';
import type { Locator, Page } from '@playwright/test';
import { enableRelatedTasks } from '../../utils/app-features';

/**
 * Blocking is built in. Completing a task another
 * open task blocks asks first, and the user may override. Switching the rule off
 * hides the kind from the picker and skips the prompt, while links that already
 * exist stay readable.
 */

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

const openTaskPanel = async (page: Page, title: string): Promise<void> => {
  const panel = page.locator('task-detail-panel');
  const taskTitle = panel.locator('.task-title-wrapper task-title');
  if (!(await taskTitle.isVisible()) || !(await taskTitle.innerText()).includes(title)) {
    const task = taskByTitle(page, title);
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

const linkBlockedBy = async (
  page: Page,
  blockedTitle: string,
  blockerTitle: string,
): Promise<void> => {
  await openTaskPanel(page, blockedTitle);
  const panel = page.locator('task-related-tasks-panel');
  // Read from this task: "blocked by" is the inverse reading of the built-in.
  await panel.locator('.related-tasks-panel__type-select').selectOption('blocked by');
  await panel.locator('select-task input').fill(blockerTitle);
  await page.getByRole('option', { name: blockerTitle }).click();
  await expect(
    panel.locator('.related-tasks-panel__item').filter({ hasText: blockerTitle }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
};

const openBlockingSetting = async (page: Page): Promise<void> => {
  await page.goto('/#/config');
  await page.waitForLoadState('networkidle');
  await page
    .locator('.settings-search input')
    .fill('Ask before completing blocked tasks');
  const results = page.locator('.mat-mdc-autocomplete-panel');
  await expect(results).toBeVisible();
  await results
    .locator('mat-option')
    .filter({ hasText: 'Ask before completing blocked tasks' })
    .first()
    .click();
  await expect(page.locator('.blocked-by-toggle')).toBeVisible({ timeout: 5000 });
};

test.describe('Task blocking', () => {
  test.use({ locale: 'en-US', timezoneId: 'UTC' });

  test('the prompt starts off when only Related tasks is enabled', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await enableRelatedTasks(page);
    await openBlockingSetting(page);
    await expect(
      page.locator('.blocked-by-toggle button[role="switch"]'),
    ).toHaveAttribute('aria-checked', 'false');
  });

  test('asks before completing a blocked task and allows an override', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await enableRelatedTasks(page, { blocking: true });
    await workViewPage.addTask('The blocker');
    await workViewPage.addTask('The blocked task');
    await expect(taskByTitle(page, 'The blocked task')).toBeVisible();

    await linkBlockedBy(page, 'The blocked task', 'The blocker');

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

  test('turning blocking off hides the kind and skips the prompt, keeping links', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await enableRelatedTasks(page, { blocking: true });
    await workViewPage.addTask('Off blocker');
    await workViewPage.addTask('Off blocked task');
    await expect(taskByTitle(page, 'Off blocked task')).toBeVisible();

    await linkBlockedBy(page, 'Off blocked task', 'Off blocker');

    await openBlockingSetting(page);
    // Material renders the switch as a button with role="switch", not an input.
    const toggle = page.locator('.blocked-by-toggle button[role="switch"]');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');

    await page.goto('/#/tag/TODAY/tasks');
    await page.waitForLoadState('networkidle');

    // The existing link is still readable, but the picker no longer offers the
    // built-in kind: other options remain.
    await openTaskPanel(page, 'Off blocked task');
    const panel = page.locator('task-related-tasks-panel');
    await expect(
      panel.locator('.related-tasks-panel__item').filter({ hasText: 'Off blocker' }),
    ).toBeVisible();
    const optionValues = await panel
      .locator('.related-tasks-panel__type-select option')
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value),
      );
    expect(optionValues).not.toContain('blocks');
    expect(optionValues).not.toContain('blocked by');
    expect(optionValues).toContain('related to');
    await page.keyboard.press('Escape');

    // Completion no longer asks.
    await taskByTitle(page, 'Off blocked task').locator('done-toggle').first().click();
    await expect(page.locator('dialog-blocked-task')).toHaveCount(0);
    await expect
      .poll(() => isTaskDone(page, 'Off blocked task'), { timeout: 5000 })
      .toBe(true);
  });
});
