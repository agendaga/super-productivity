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
 * `depends on` (forward) and `depended on` (inverse).
 *
 * Field names avoid `type` and `meta`: the operation envelope shadows those keys
 * (`ENVELOPE_SHADOWED_KEYS`), which is why `SimpleCounter.type` cannot survive
 * an LWW recreate.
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
   * Creation/edit time. Display-only: the LWW path re-stamps it with the local
   * application time on every device, so it must never decide identity or
   * conflict winners, and it orders no list (list order keys on `createdAt`,
   * see `compareTaskRelationshipTypes`).
   */
  modified: number;
  /**
   * Creation time, the deterministic key for a label-collision winner.
   *
   * Unlike `modified`, this field is part of the definition payload and is not
   * rewritten when the entity is applied through the LWW path, so every replica
   * holds the same value for a given id and derives the same winner. Optional
   * because records written before the field existed lack it; missing counts as
   * `0`.
   */
  createdAt?: number;
}

export interface TaskRelationshipTypeState extends EntityState<TaskRelationshipType> {
  ids: string[];
}
