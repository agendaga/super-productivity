import { createAction } from '@ngrx/store';
import { Update } from '@ngrx/entity';
import { TaskRelationshipType } from '../task-relationship-type.model';
import { PersistentActionMeta } from '../../../op-log/core/persistent-action.interface';
import { OpType } from '../../../op-log/core/operation.types';

export const addTaskRelationshipType = createAction(
  '[RelationshipType] Add RelationshipType',
  (payload: { taskRelationshipType: TaskRelationshipType }) => ({
    ...payload,
    meta: {
      isPersistent: true,
      entityType: 'TASK_RELATIONSHIP_TYPE',
      entityId: payload.taskRelationshipType.id,
      opType: OpType.Create,
    } satisfies PersistentActionMeta,
  }),
);

export const updateTaskRelationshipType = createAction(
  '[RelationshipType] Update RelationshipType',
  (payload: { taskRelationshipType: Update<TaskRelationshipType> }) => ({
    ...payload,
    meta: {
      isPersistent: true,
      entityType: 'TASK_RELATIONSHIP_TYPE',
      entityId: payload.taskRelationshipType.id as string,
      opType: OpType.Update,
    } satisfies PersistentActionMeta,
  }),
);

/**
 * Removes one type. Relationship references to it are not rewritten here: like
 * tags, a reference lives on another entity (the task) and write-time stripping
 * is not replay-deterministic. The delete-wins marker plus the cascade and the
 * read-side tolerance of unknown type ids land with the relationship and
 * settings work (#13), not with this slice.
 */
export const deleteTaskRelationshipType = createAction(
  '[RelationshipType] Delete RelationshipType',
  (payload: { id: string }) => ({
    ...payload,
    meta: {
      isPersistent: true,
      entityType: 'TASK_RELATIONSHIP_TYPE',
      entityId: payload.id,
      opType: OpType.Delete,
    } satisfies PersistentActionMeta,
  }),
);
