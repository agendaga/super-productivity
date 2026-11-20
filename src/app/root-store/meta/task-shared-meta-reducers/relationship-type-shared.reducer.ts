import { ActionReducer, Action, MetaReducer } from '@ngrx/store';
import { Update } from '@ngrx/entity';
import { deleteTaskRelationshipType } from '../../../features/task-relationship-type/store/task-relationship-type.actions';
import { Task } from '../../../features/tasks/task.model';
import {
  TASK_FEATURE_NAME,
  taskAdapter,
} from '../../../features/tasks/store/task.reducer';
import { RootState } from '../../root-state';

/**
 * Deletes a relationship type and the relationships that use it in one reducer
 * pass, so one user intent becomes one operation.
 *
 * Only `TASK_RELATIONSHIP_TYPE:<id>` is declared on the op: like the tag
 * cascade, rewriting the affected task entities is derived state that every
 * replaying client reproduces, and declaring those tasks would turn one intent
 * into an unadmitted multi-entity crossing.
 *
 * Archived tasks keep their stored relationship: the read path hides a
 * relationship whose type id is gone, so it can never surface, and archived
 * entities are separate ops that a reducer pass cannot touch.
 */
const handleRelationshipTypeDeletion = (state: RootState, typeId: string): RootState => {
  const taskState = state[TASK_FEATURE_NAME];
  const updates: Update<Task>[] = [];

  Object.values(taskState.entities).forEach((task) => {
    if (!task?.relationships?.length) return;
    const relationships = task.relationships.filter(
      (relationship) => relationship.typeId !== typeId,
    );
    if (relationships.length === task.relationships.length) return;
    updates.push({ id: task.id, changes: { relationships } });
  });

  if (updates.length === 0) return state;
  return {
    ...state,
    [TASK_FEATURE_NAME]: taskAdapter.updateMany(updates, taskState),
  };
};

export const relationshipTypeSharedMetaReducer: MetaReducer = (
  reducer: ActionReducer<unknown, Action>,
) => {
  return (state: unknown, action: Action) => {
    if (!state) return reducer(state, action);

    if (action.type === deleteTaskRelationshipType.type) {
      const { id } = action as ReturnType<typeof deleteTaskRelationshipType>;
      return reducer(handleRelationshipTypeDeletion(state as RootState, id), action);
    }

    return reducer(state, action);
  };
};
