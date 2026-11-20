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
 * The vocabulary every install starts with. These are ordinary rows, not
 * privileged built-ins: a user may rename or delete them like any other type.
 *
 * Ids are stable and readable, and deliberately encode the five label literals
 * that task relationships stored before type ids existed, so existing
 * relationships resolve to them without rewriting task data.
 *
 * `modified: 0` keeps the defaults ahead of user-created types in picker order.
 */
export const DEFAULT_TASK_RELATIONSHIP_TYPES: readonly TaskRelationshipType[] = [
  { id: 'related-to', forwardLabel: 'related to', modified: 0 },
  { id: 'blocks', forwardLabel: 'blocks', inverseLabel: 'blocked by', modified: 0 },
  { id: 'causes', forwardLabel: 'causes', inverseLabel: 'caused by', modified: 0 },
];

/**
 * Maps the label literal a pre-type-id relationship stored in
 * `TaskRelationship.type` onto the id of the default type that carries it.
 *
 * The stored shape itself is replaced in #15; this map is the single place that
 * knows which default row a legacy label belongs to.
 */
export const LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL: Readonly<
  Record<LegacyTaskRelationshipLabel, string>
> = {
  // These keys are stored data literals, not identifiers.
  // eslint-disable-next-line @typescript-eslint/naming-convention
  'related to': 'related-to',
  blocks: 'blocks',
  // eslint-disable-next-line @typescript-eslint/naming-convention
  'blocked by': 'blocks',
  causes: 'causes',
  // eslint-disable-next-line @typescript-eslint/naming-convention
  'caused by': 'causes',
};
