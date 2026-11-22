import { createSelector } from '@ngrx/store';
import { getRelatedTasks } from '../task-relationship.util';
import { selectTaskFeatureState } from './task.selectors';
import { selectTaskRelationshipTypeEntities } from '../../task-relationship-type/store/task-relationship-type.reducer';

export const selectRelatedTasks = createSelector(
  selectTaskFeatureState,
  selectTaskRelationshipTypeEntities,
  (taskState, types, props: { taskId: string }) =>
    getRelatedTasks(taskState, types, props.taskId),
);

/**
 * How many stored relationships use each type, across live tasks (subtasks
 * included). Settings uses this to freeze a type's direction once it means
 * something. Archived tasks are not counted: archives live outside the task
 * state (`TaskArchiveService`), and the settings page loads their usage itself
 * where it needs the full count.
 */
export const selectRelationshipTypeUsageByTypeId = createSelector(
  selectTaskFeatureState,
  (taskState): ReadonlyMap<string, number> => {
    const usage = new Map<string, number>();
    for (const id of taskState.ids) {
      const task = taskState.entities[id];
      for (const relationship of task?.relationships ?? []) {
        usage.set(relationship.typeId, (usage.get(relationship.typeId) ?? 0) + 1);
      }
    }
    return usage;
  },
);
