import { createAction } from '@ngrx/store';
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

/**
 * Replaces a type with its complete edited definition. The op carries the
 * whole record, not a field delta, so whichever side wins a concurrent edit
 * cannot leave a mixed definition behind (notably when a directed type becomes
 * symmetric: an absent `inverseLabel` must clear the old one instead of being
 * dropped by JSON serialization).
 */
export const updateTaskRelationshipType = createAction(
  '[RelationshipType] Update RelationshipType',
  (payload: { taskRelationshipType: TaskRelationshipType }) => ({
    ...payload,
    meta: {
      isPersistent: true,
      entityType: 'TASK_RELATIONSHIP_TYPE',
      entityId: payload.taskRelationshipType.id,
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
 * Removes one type. The delete cascade (`relationshipTypeSharedMetaReducer`)
 * strips relationship references from tasks in the same reducer pass, so the
 * delete and its cascade are one op. A relationship that still reaches a task
 * from a concurrent offline op is never shown (the read path hides unknown
 * type ids, see task-relationship.util.ts) and is invalid state by the
 * state-validation invariant: the end-of-sync repair strips it and uploads a
 * REPAIR op, so raw state converges without resurrecting the type
 * (`_removeNonExistentRelationshipTypesFromTasks` in data-repair.ts).
 * Archived copies may keep the inert reference.
 *
 * `additionalIds` carries the rest of the type's label-collision group: the
 * vocabulary shows only the group's winner, so deleting it must also remove the
 * merged records or one of them would reappear the moment the winner is gone.
 * They ride in the action payload so every replaying client removes exactly the
 * same ids, and they are DECLARED on the op (`meta.entityIds`, as
 * `moveToArchive` declares its subtask cascade): conflict detection groups by
 * declared entity, so a concurrent edit of a collision sibling must meet the
 * delete or a replaying device would re-create the sibling record the cascade
 * removed (`setOne` upserts) and the devices would diverge. The delete-wins
 * marker resolves that crossing on every declared id. Without siblings the
 * footprint is the single id — wire-identical to the plain single-entity
 * delete, and not a multi-entity op.
 */
export const deleteTaskRelationshipType = createAction(
  '[RelationshipType] Delete RelationshipType',
  (payload: { id: string; additionalIds?: readonly string[] }) => ({
    ...payload,
    [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: true as const,
    meta: {
      isPersistent: true,
      entityType: 'TASK_RELATIONSHIP_TYPE',
      entityId: payload.id,
      entityIds: [payload.id, ...(payload.additionalIds ?? [])],
      opType: OpType.Delete,
    } satisfies PersistentActionMeta,
  }),
);
