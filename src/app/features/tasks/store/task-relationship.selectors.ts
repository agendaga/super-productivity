import { createSelector } from '@ngrx/store';
import { getRelatedTasks } from '../task-relationship.util';
import { selectTaskFeatureState } from './task.selectors';
import { selectTaskRelationshipTypeVocabulary } from '../../task-relationship-type/store/task-relationship-type.reducer';

export const selectRelatedTasks = createSelector(
  selectTaskFeatureState,
  selectTaskRelationshipTypeVocabulary,
  (taskState, vocabulary, props: { taskId: string }) =>
    getRelatedTasks(taskState, vocabulary.typeByTypeId, props.taskId),
);

/**
 * How many stored relationships use each type, across live tasks (subtasks
 * included). Relationships stored under a type that was merged into a
 * label-collision winner count toward that winner, so its direction stays
 * frozen while they can still be read. Settings uses this to freeze a type's
 * direction once it means something. Archived tasks are not counted: archives
 * live outside the task state (`TaskArchiveService`), and the settings page
 * loads their usage itself where it needs the full count.
 */
export const selectRelationshipTypeUsageByTypeId = createSelector(
  selectTaskFeatureState,
  selectTaskRelationshipTypeVocabulary,
  (taskState, vocabulary): ReadonlyMap<string, number> => {
    const usage = new Map<string, number>();
    for (const id of taskState.ids) {
      const task = taskState.entities[id];
      for (const relationship of task?.relationships ?? []) {
        const winnerId = vocabulary.winnerIdByTypeId.get(relationship.typeId);
        // Unknown (deleted) type ids are hidden by the read path and have no
        // settings row to freeze.
        if (!winnerId) continue;
        usage.set(winnerId, (usage.get(winnerId) ?? 0) + 1);
      }
    }
    return usage;
  },
);
