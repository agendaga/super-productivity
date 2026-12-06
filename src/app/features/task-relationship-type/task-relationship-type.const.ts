import { TaskRelationshipType } from './task-relationship-type.model';

/**
 * The five label literals the pre-type-id stored shape used in
 * `TaskRelationship.type`. Kept only to read old data and old ops.
 */
export type LegacyTaskRelationshipLabel =
  | 'related to'
  | 'blocks'
  | 'blocked by'
  | 'causes'
  | 'caused by';

/**
 * The built-in blocking relation. Unlike a user type it is not an entity in the
 * synced vocabulary: code owns its id and labels, so it cannot be deleted,
 * renamed, duplicated by an offline add, or lost in a backup/restore.
 *
 * Every read resolves this definition, which is also what lets old data and
 * older clients degrade gracefully: a relationship that points at `blocks`
 * either shows the built-in labels or is hidden, never crashes.
 *
 * `blocks` is read from the task doing the blocking; `blocked by` from the task
 * that has to wait. "Blocks" is not a vocabulary row because its meaning is a
 * rule (see `getBlockingTasks`), not a label a user manages.
 */
export const BLOCKING_TASK_RELATIONSHIP_TYPE_ID = 'blocks';

export const BLOCKING_TASK_RELATIONSHIP_TYPE: TaskRelationshipType = {
  id: BLOCKING_TASK_RELATIONSHIP_TYPE_ID,
  forwardLabel: 'blocks',
  inverseLabel: 'blocked by',
  // Sorts it before user types in the picker. Never part of a collision group.
  modified: 0,
};

/**
 * Every known relationship type id: every stored user type plus the code-owned
 * built-in kind, which is never an entity in the stored slice. Shared by
 * validation and repair so they cannot drift.
 */
export const getKnownTaskRelationshipTypeIds = (
  storedIds: readonly string[],
): Set<string> => new Set([...storedIds, BLOCKING_TASK_RELATIONSHIP_TYPE_ID]);

/**
 * One stored label literal and the stable type id it maps onto. The labels
 * are stored data literals, not identifiers.
 */
const LEGACY_LABEL_TO_TYPE_ID: readonly (readonly [
  label: LegacyTaskRelationshipLabel,
  id: string,
])[] = [
  ['related to', 'related-to'],
  ['blocks', BLOCKING_TASK_RELATIONSHIP_TYPE_ID],
  ['blocked by', BLOCKING_TASK_RELATIONSHIP_TYPE_ID],
  ['causes', 'causes'],
  ['caused by', 'causes'],
];

/**
 * Maps the label literal a pre-type-id relationship stored in
 * `TaskRelationship.type` onto a stable type id.
 *
 * Only `blocks`/`blocked by` still resolve to a definition (the built-in kind).
 * The other literals keep their historical ids so the relationships are not
 * rewritten; with those types gone, the read path hides them.
 */
export const LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL: Readonly<
  Record<LegacyTaskRelationshipLabel, string>
> = Object.fromEntries(LEGACY_LABEL_TO_TYPE_ID) as Readonly<
  Record<LegacyTaskRelationshipLabel, string>
>;
