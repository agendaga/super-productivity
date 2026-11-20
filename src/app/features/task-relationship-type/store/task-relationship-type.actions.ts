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
 * Payload marker stamped on `deleteTaskRelationshipType` so the LWW conflict
 * planner gives the delete precedence over a concurrent edit of the same type,
 * shared with the sync classifier (`conflict-resolution.util.ts`) so the two
 * cannot drift apart. Released clients predate the type entity and ignore both.
 */
export const TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER = 'taskRelationshipTypeDeleteWins';

/**
 * Removes one type. Relationship references to it are stripped from tasks by
 * `relationshipTypeSharedMetaReducer` in the same reducer pass, so the delete
 * and its cascade are one op. A relationship that reaches the task from a
 * concurrent offline op is never shown because the read path hides unknown type
 * ids (see task-relationship.util.ts).
 */
export const deleteTaskRelationshipType = createAction(
  '[RelationshipType] Delete RelationshipType',
  (payload: { id: string }) => ({
    ...payload,
    [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: true as const,
    meta: {
      isPersistent: true,
      entityType: 'TASK_RELATIONSHIP_TYPE',
      entityId: payload.id,
      opType: OpType.Delete,
    } satisfies PersistentActionMeta,
  }),
);
