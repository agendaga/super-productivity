import { expect, test } from '../../fixtures/test.fixture';
import type { Locator, Page } from '@playwright/test';
import { enableRelatedTasks } from '../../utils/app-features';

/**
 * #16: relationship types are managed in Settings › Tasks, not in the daily
 * task UI. A type can be symmetric or directed, its labels are unique
 * case-insensitively, renaming keeps every relationship on the same id, the
 * direction freezes once a relationship uses the type, and deleting asks first
 * and takes the relationships with it.
 *
 * The section is reached through settings search, which is also the only way a
 * user finds it without knowing where it lives (it sits collapsed at the
 * bottom of the Tasks tab).
 */

const SETTINGS_SECTION = '.relationship-types-section';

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

  // Search is the supported entry point for this non-formly section.
  const search = page.locator('.settings-search input');
  await search.fill('Relationship types');
  // The autocomplete panel is an overlay, not a child of <mat-autocomplete>.
  const results = page.locator('.mat-mdc-autocomplete-panel');
  await expect(results).toBeVisible();
  await results
    .locator('mat-option')
    .filter({ hasText: 'Relationship types' })
    .first()
    .click();

  const section = page.locator(SETTINGS_SECTION);
  await expect(section.locator('collapsible .collapsible-panel')).toBeVisible({
    timeout: 5000,
  });
};

const typeItem = (page: Page, label: string): Locator =>
  page
    .locator(`${SETTINGS_SECTION} .relationship-types__item`)
    .filter({ hasText: label });

const readStoredTypeIds = (page: Page, taskTitles: string[]): Promise<string[]> =>
  page.evaluate((titles) => {
    type TaskLike = { title: string; relationships?: { typeId: string }[] };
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
    // The canonical copy lives on the lower task id, not necessarily the task
    // the user started from, so read both endpoints.
    return Object.values(state?.tasks?.entities ?? state?.task?.entities ?? {})
      .filter((task) => titles.some((title) => task?.title.includes(title)))
      .flatMap((task) => task?.relationships ?? [])
      .map((relationship) => relationship.typeId);
  }, taskTitles);

test.describe('Settings relationship types', () => {
  test('manages a directed type and keeps relationships across a rename (#16)', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const suffix = testPrefix.replace(/[^a-z0-9]/gi, '') + Date.now();
    const sourceTitle = `RT settings source ${suffix}`;
    const targetTitle = `RT settings target ${suffix}`;

    await workViewPage.waitForTaskList();
    await enableRelatedTasks(page);
    await workViewPage.addTask(sourceTitle);
    await workViewPage.addTask(targetTitle);
    await expect(page.getByText(sourceTitle)).toBeVisible();

    // --- add a directed type ---
    await openRelationshipTypesSection(page);
    const section = page.locator(SETTINGS_SECTION);
    await section.locator('.relationship-types__add').click();

    const dialog = page.locator('mat-dialog-container');
    await dialog.locator('.relationship-type-dialog__forward').fill('requires');
    await dialog.locator('.relationship-type-dialog__directed').click();
    await dialog.locator('.relationship-type-dialog__inverse').fill('required by');
    await dialog.locator('.relationship-type-dialog__save').click();
    await expect(dialog).toHaveCount(0);

    const addedItem = typeItem(page, 'requires');
    await expect(addedItem).toBeVisible();
    await expect(addedItem).toContainText('required by');
    const typeId = await addedItem.getAttribute('data-type-id');
    expect(typeId).toBeTruthy();

    // --- a duplicate label is refused before it is dispatched ---
    await section.locator('.relationship-types__add').click();
    await dialog.locator('.relationship-type-dialog__forward').fill('REQUIRES');
    await expect(dialog.locator('.relationship-type-dialog__error')).toBeVisible();
    await expect(dialog.locator('.relationship-type-dialog__save')).toBeDisabled();
    await dialog.locator('.relationship-type-dialog__cancel').click();
    await expect(dialog).toHaveCount(0);

    // --- use the type on a task ---
    await page.goto('/#/tag/TODAY/tasks');
    await page.waitForLoadState('networkidle');
    await openTaskPanel(page, sourceTitle);

    const panel = page.locator('task-related-tasks-panel');
    await panel.locator('.related-tasks-panel__type-select').selectOption({
      label: 'requires',
    });
    await panel.locator('select-task input').fill(targetTitle);
    await page.getByRole('option', { name: targetTitle }).click();
    await expect(panel.locator('.related-tasks-panel__item')).toHaveCount(1);
    await expect(panel.locator('.related-tasks-panel__type')).toHaveText('requires');
    expect(await readStoredTypeIds(page, [sourceTitle, targetTitle])).toEqual([typeId]);

    // --- rename; the stored relationship stays on the same id ---
    await openRelationshipTypesSection(page);
    await typeItem(page, 'requires').locator('.relationship-types__edit').click();
    await expect(
      dialog.locator('.relationship-type-dialog__directed input'),
    ).toBeDisabled();
    await expect(dialog.locator('.relationship-type-dialog__hint')).toBeVisible();
    await dialog.locator('.relationship-type-dialog__forward').fill('depends on');
    await dialog.locator('.relationship-type-dialog__inverse').fill('depended on');
    await dialog.locator('.relationship-type-dialog__save').click();
    await expect(dialog).toHaveCount(0);

    const renamedItem = typeItem(page, 'depends on');
    await expect(renamedItem).toBeVisible();
    await expect(renamedItem).toHaveAttribute('data-type-id', typeId as string);
    await expect(typeItem(page, 'requires')).toHaveCount(0);
    expect(await readStoredTypeIds(page, [sourceTitle, targetTitle])).toEqual([typeId]);

    await page.goto('/#/tag/TODAY/tasks');
    await page.waitForLoadState('networkidle');
    await openTaskPanel(page, sourceTitle);
    await expect(panel.locator('.related-tasks-panel__item')).toHaveCount(1);
    await expect(panel.locator('.related-tasks-panel__type')).toHaveText('depends on');

    // --- delete asks first, then removes the type and its relationships ---
    await openRelationshipTypesSection(page);
    await typeItem(page, 'depends on').locator('.relationship-types__delete').click();
    const confirm = page.locator('dialog-confirm');
    await expect(confirm).toContainText('depends on');
    await confirm.locator('button[e2e="confirmBtn"]').click();
    await expect(confirm).toHaveCount(0);
    await expect(typeItem(page, 'depends on')).toHaveCount(0);

    await page.goto('/#/tag/TODAY/tasks');
    await page.waitForLoadState('networkidle');
    await openTaskPanel(page, sourceTitle);
    await expect(panel.locator('.related-tasks-panel__item')).toHaveCount(0);
    await expect(panel.locator('.related-tasks-panel__empty')).toBeVisible();
  });
});
