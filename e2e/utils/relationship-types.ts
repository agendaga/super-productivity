import type { Page } from '@playwright/test';

export interface E2ERelationshipType {
  id: string;
  forwardLabel: string;
  inverseLabel?: string;
  /** Both stamps are carried by the record, not re-stamped by the sync layer. */
  modified: number;
  createdAt: number;
}

/**
 * Adds a user relationship type through the same persistent action the Settings
 * dialog dispatches. Used where a spec needs a type that is no longer seeded:
 * blocking is the only built-in kind, so a symmetric test type must be created.
 *
 * Hand-built as a plain object for the same reason as `enableRelatedTasks`:
 * importing the action creator would pull Angular into the Node test process.
 */
export const addRelationshipType = async (
  page: Page,
  type: E2ERelationshipType,
): Promise<void> => {
  await page.evaluate((taskRelationshipType) => {
    type StoreLike = { dispatch: (action: unknown) => void };
    const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
      .__e2eTestHelpers?.store;
    if (!store) {
      throw new Error('__e2eTestHelpers.store missing — is this a dev/test build?');
    }
    store.dispatch({
      type: '[RelationshipType] Add RelationshipType',
      taskRelationshipType,
      meta: {
        isPersistent: true,
        entityType: 'TASK_RELATIONSHIP_TYPE',
        entityId: taskRelationshipType.id,
        opType: 'CRT',
      },
    });
  }, type);
  await waitForRelationshipType(page, type.id);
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

/** A symmetric type reused by the sync specs that need a non-blocking link. */
export const RELATED_TO_TYPE: E2ERelationshipType = {
  id: 'related-to',
  forwardLabel: 'related to',
  modified: 1,
  createdAt: 1,
};
