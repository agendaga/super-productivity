import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { enableRelatedTasks } from './app-features';
import {
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  waitForTask,
  type SimulatedE2EClient,
} from './supersync-helpers';

export interface StoredType {
  id: string;
  forwardLabel: string;
  inverseLabel?: string;
  modified: number;
  createdAt?: number;
}

/** The op-log's persistent op kind for relationship-type actions. */
export type RelationshipTypeOpType = 'CRT' | 'UPD' | 'DEL';

/** A symmetric type reused by the sync specs that need a non-blocking link. */
export const RELATED_TO_TYPE: StoredType = {
  id: 'related-to',
  forwardLabel: 'related to',
  modified: 1,
  createdAt: 1,
};

export const waitForRelationshipType = async (
  page: Page,
  typeId: string,
): Promise<void> => {
  await page.waitForFunction((id) => {
    type State = {
      taskRelationshipType?: { entities?: Record<string, unknown> };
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
    if (!store) return false;
    let state: State | undefined;
    store.subscribe((value) => (state = value)).unsubscribe();
    return !!state?.taskRelationshipType?.entities?.[id];
  }, typeId);
};

/**
 * Dispatches a relationship-type action with the persistent op meta the
 * settings UI path would attach. The op kind is passed explicitly (CRT / UPD /
 * DEL, the convention `addRelationshipType` declares for its 'CRT') instead of
 * being sniffed out of the action name.
 *
 * Hand-built as a plain object for the same reason as `enableRelatedTasks`:
 * importing the action creator would pull Angular into the Node test process.
 */
const dispatchRelationshipTypeAction = async (
  page: Page,
  action: { type: string; taskRelationshipType: StoredType },
  opType: RelationshipTypeOpType,
): Promise<void> => {
  await page.evaluate(
    ({ action: toDispatch, opType: kind }) => {
      type StoreLike = { dispatch: (action: unknown) => void };
      const store = (
        globalThis as unknown as { __e2eTestHelpers?: { store?: StoreLike } }
      ).__e2eTestHelpers?.store;
      if (!store) {
        throw new Error('__e2eTestHelpers.store missing — is this a dev/test build?');
      }
      store.dispatch({
        ...toDispatch,
        meta: {
          isPersistent: true,
          entityType: 'TASK_RELATIONSHIP_TYPE',
          entityId: toDispatch.taskRelationshipType.id,
          opType: kind,
        },
      });
    },
    { action, opType },
  );
};

/**
 * Adds a user relationship type through the same persistent action the Settings
 * dialog dispatches. Used where a spec needs a type that is no longer seeded:
 * blocking is the only built-in kind, so a symmetric test type must be created.
 */
export const addRelationshipType = async (
  page: Page,
  type: StoredType,
): Promise<void> => {
  await dispatchRelationshipTypeAction(
    page,
    {
      type: '[RelationshipType] Add RelationshipType',
      taskRelationshipType: type,
    },
    'CRT',
  );
  await waitForRelationshipType(page, type.id);
};

const dispatchTypeAction = async (
  client: SimulatedE2EClient,
  action: { type: string; taskRelationshipType: StoredType },
  opType: RelationshipTypeOpType,
): Promise<void> => {
  await dispatchRelationshipTypeAction(client.page, action, opType);
};

export const blockWsDownload = async (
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
 * The part of a record every replica must agree on. `modified` is excluded: the
 * LWW path intentionally re-stamps it with each device's local application time.
 */
export const definitionOf = ({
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

export const addType = async (
  client: SimulatedE2EClient,
  type: StoredType,
): Promise<void> => {
  await dispatchTypeAction(
    client,
    {
      type: '[RelationshipType] Add RelationshipType',
      taskRelationshipType: type,
    },
    'CRT',
  );
  await waitForType(client, type.id);
};

export const updateType = async (
  client: SimulatedE2EClient,
  type: StoredType,
): Promise<void> => {
  await dispatchTypeAction(
    client,
    {
      type: '[RelationshipType] Update RelationshipType',
      taskRelationshipType: type,
    },
    'UPD',
  );
  await waitForType(client, type.id, type.forwardLabel);
};

/**
 * Deletes a type through the same persistent action the Settings dialog
 * dispatches (`TaskRelationshipTypeService.deleteType`): the delete-wins
 * marker, the rest of the label-collision group as `additionalIds`, and the
 * whole cascade footprint (id plus `additionalIds`) declared on the op's meta
 * as its conflict scope. `additionalIds` is omitted from the wire shape when
 * empty, exactly like the action creator. Hand-built as a plain object for the
 * same reason as `enableRelatedTasks`: importing the action creator would pull
 * Angular into the Node test process.
 */
export const deleteRelationshipType = async (
  client: SimulatedE2EClient,
  typeId: string,
  additionalIds: readonly string[] = [],
): Promise<void> => {
  await client.page.evaluate(
    ({ id, siblings }) => {
      type StoreLike = { dispatch: (action: unknown) => void };
      const store = (
        globalThis as unknown as { __e2eTestHelpers?: { store?: StoreLike } }
      ).__e2eTestHelpers?.store;
      if (!store) {
        throw new Error('__e2eTestHelpers.store missing — is this a dev/test build?');
      }
      store.dispatch({
        type: '[RelationshipType] Delete RelationshipType',
        id,
        ...(siblings.length > 0 ? { additionalIds: siblings } : {}),
        taskRelationshipTypeDeleteWins: true,
        meta: {
          isPersistent: true,
          entityType: 'TASK_RELATIONSHIP_TYPE',
          entityId: id,
          entityIds: [id, ...siblings],
          opType: 'DEL',
        },
      });
    },
    { id: typeId, siblings: additionalIds },
  );
  await expect
    .poll(async () => (await readTypes(client))[typeId], {
      timeout: 15000,
      message: `type ${typeId} removed from the store`,
    })
    .toBeUndefined();
};

export const readTypes = (
  client: SimulatedE2EClient,
): Promise<Record<string, StoredType>> =>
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

export const waitForType = async (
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

export const readStoredRelationships = (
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

export const openTaskPanel = async (page: Page, title: string): Promise<void> => {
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

export const openRelationshipTypesSection = async (page: Page): Promise<void> => {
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

export const settingsTypeItem = (page: Page, typeId: string): Locator =>
  page.locator(
    `.relationship-types-section .relationship-types__item[data-type-id="${typeId}"]`,
  );

/** Both devices hold the same definitions for the given ids. */
export const expectSameTypes = async (
  clientA: SimulatedE2EClient,
  clientB: SimulatedE2EClient,
  ids: string[],
): Promise<void> => {
  const [typesA, typesB] = await Promise.all([readTypes(clientA), readTypes(clientB)]);
  for (const id of ids) {
    const typeA = typesA[id];
    const typeB = typesB[id];
    expect(typeA, `A has ${id}`).toBeTruthy();
    expect(typeB, `B has ${id}`).toBeTruthy();
    // The assertions above already fail the test when a side is missing;
    // returning keeps `definitionOf` from reading properties off undefined.
    if (!typeA || !typeB) return;
    expect(definitionOf(typeB), `B converged on ${id}`).toEqual(definitionOf(typeA));
  }
};

export const syncBoth = async (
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

export type TwoClients = {
  titles: { source: string; target: string };
  clientA: SimulatedE2EClient;
  clientB: SimulatedE2EClient;
};

/**
 * Two clients with the same two tasks, related tasks on, and WebSocket
 * downloads blocked so every later transfer happens in an explicit sync. The
 * task titles are `<prefix>-src-<run id>` and `<prefix>-dst-<run id>` and are
 * returned for assertions.
 */
export const setupTwoClients = async (
  browser: Browser,
  baseURL: string,
  testRunId: string,
  titlesPrefix: string,
): Promise<TwoClients> => {
  const uniqueId = Date.now();
  const titles = {
    source: `${titlesPrefix}-src-${uniqueId}`,
    target: `${titlesPrefix}-dst-${uniqueId}`,
  };
  const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));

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

/** Links two tasks through the related-tasks panel, the real user path. */
export const createRelationship = async (
  client: SimulatedE2EClient,
  sourceTitle: string,
  targetTitle: string,
): Promise<void> => {
  await openTaskPanel(client.page, sourceTitle);
  const panel = client.page.locator('task-detail-panel');
  const linkedTasks = panel.locator('task-related-tasks-panel');
  await linkedTasks
    .locator('.related-tasks-panel__type-select')
    .selectOption('related-to:f');
  await linkedTasks.locator('select-task input').fill(targetTitle);
  await client.page.getByRole('option', { name: targetTitle }).click();
  await expect(linkedTasks.locator('.related-tasks-panel__item')).toHaveCount(1);
};
