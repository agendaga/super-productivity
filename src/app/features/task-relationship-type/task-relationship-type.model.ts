import { EntityState } from '@ngrx/entity';

/**
 * A user-managed relationship type (GLOSSARY.md: "Relationship type").
 *
 * One record per type, shared across projects, devices and backups. The `id` is
 * the stable identity: renaming a type only changes its labels, never the task
 * relationships that point at it.
 *
 * Symmetry is expressed by the absence of `inverseLabel`, not by a separate
 * flag, so the two can never disagree. A directed type stores both readings:
 * `blocks` (forward) and `blocked by` (inverse).
 *
 * Field names avoid `type` and `meta`: the operation envelope shadows those keys
 * (`ENVELOPE_SHADOWED_KEYS`), which is why `SimpleCounter.type` cannot survive
 * an LWW recreate.
 *
 * NOTE: the temporary label-literal union named `TaskRelationshipType` in
 * `features/tasks/task.model.ts` is unrelated to this entity and is retired when
 * task relationships store type ids (#15).
 */
export interface TaskRelationshipType {
  id: string;
  /**
   * Label read from the source task, e.g. "related to" or "blocks". Required:
   * a type without a readable label cannot be picked.
   */
  forwardLabel: string;
  /**
   * Label read from the target task, e.g. "blocked by". Absent means the type
   * is symmetric and shows `forwardLabel` from both ends.
   */
  inverseLabel?: string;
  /**
   * Creation/edit time, used for a deterministic picker order (defaults keep
   * `0`, so they sort before user-created types).
   */
  modified: number;
}

export interface TaskRelationshipTypeState extends EntityState<TaskRelationshipType> {
  ids: string[];
}
