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
 * Deletes a relationship type, the rest of its label-collision group
 * (`additionalIds`), and every relationship using them in one reducer pass, so
 * one user intent becomes one operation. See ARCHITECTURE-DECISIONS.md
 * Decision #12 for the design.
 */
const handleRelationshipTypeDeletion = (
  state: RootState,
  typeId: string,
  additionalIds: readonly string[],
): RootState => {
  const taskState = state[TASK_FEATURE_NAME];
  const updates: Update<Task>[] = [];
  const removedTypeIds = new Set([typeId, ...additionalIds]);

  Object.values(taskState.entities).forEach((task) => {
    if (!task?.relationships?.length) return;
    const relationships = task.relationships.filter(
      // Built-in kinds store the literal (`type`) and never reference the
      // vocabulary, so they survive every type deletion; only `typeId` rows
      // can match the deleted set.
      (relationship) =>
        relationship.typeId === undefined || !removedTypeIds.has(relationship.typeId),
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
      const { id, additionalIds } = action as ReturnType<
        typeof deleteTaskRelationshipType
      >;
      return reducer(
        handleRelationshipTypeDeletion(state as RootState, id, additionalIds ?? []),
        action,
      );
    }

    return reducer(state, action);
  };
};
