import { TaskRelationshipType } from './task-relationship-type.model';
import { RESERVED_TASK_RELATIONSHIP_LABELS } from './task-relationship-type.const';
import { T } from '../../t.const';

/** Everything a user edits: the labels, and (by presence of the inverse) symmetry. */
export interface TaskRelationshipTypeDraft {
  forwardLabel: string;
  inverseLabel?: string;
}

/** Trims and collapses internal whitespace: the raw text a user typed. */
export const cleanTaskRelationshipTypeLabel = (label: string): string =>
  label.trim().replace(/\s+/g, ' ');

/**
 * Labels compare after trimming and collapsing internal whitespace, case-
 * insensitively: "Blocked By", "blocked  by" and "blocked by" are the same
 * label. Stored labels keep the user's capitalization.
 */
export const normalizeTaskRelationshipTypeLabel = (label: string): string =>
  cleanTaskRelationshipTypeLabel(label).toLowerCase();

/**
 * Sort key shared by every view that orders relationship types (settings list,
 * picker): by the definition's creation stamp, with the id as a deterministic
 * tie-break. `createdAt`, not `modified`: every device derives the same order
 * from the synced payload, while `modified` is a per-replica stamp that would
 * let lists diverge.
 */
export const compareTaskRelationshipTypes = (
  a: TaskRelationshipType,
  b: TaskRelationshipType,
): number =>
  (a.createdAt ?? 0) - (b.createdAt ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Picker and settings order: creation time first, with the id as a
 * deterministic tie-break.
 */
export const sortTaskRelationshipTypes = (
  types: readonly TaskRelationshipType[],
): TaskRelationshipType[] => [...types].sort(compareTaskRelationshipTypes);

/**
 * Validates a draft against the vocabulary before anything is dispatched.
 * Returns a translation key to show, or `null` when the draft is usable.
 *
 * Every forward and inverse label is unique case-insensitively across all
 * types, and a type may not repeat its own label. `excludeId` lets a rename
 * keep its own labels without colliding with itself.
 */
export const validateTaskRelationshipTypeDraft = (
  draft: TaskRelationshipTypeDraft,
  types: readonly TaskRelationshipType[],
  excludeId?: string,
): string | null => {
  const forwardLabel = normalizeTaskRelationshipTypeLabel(draft.forwardLabel);
  const inverseLabel = draft.inverseLabel
    ? normalizeTaskRelationshipTypeLabel(draft.inverseLabel)
    : '';

  if (!forwardLabel) return T.F.TASK.RELATED_TASKS.LABEL_REQUIRED;
  if (draft.inverseLabel !== undefined && !inverseLabel) {
    return T.F.TASK.RELATED_TASKS.INVERSE_LABEL_REQUIRED;
  }
  if (inverseLabel && inverseLabel === forwardLabel) {
    return T.F.TASK.RELATED_TASKS.SAME_LABEL;
  }

  // The built-in blocking kind is not a vocabulary row, so its two readings
  // cannot collide through `types` below. A user type named like it would
  // render rows that look gated but are not.
  if (
    RESERVED_TASK_RELATIONSHIP_LABELS.includes(forwardLabel) ||
    (!!inverseLabel && RESERVED_TASK_RELATIONSHIP_LABELS.includes(inverseLabel))
  ) {
    return T.F.TASK.RELATED_TASKS.DUPLICATE_LABEL;
  }

  const isDuplicate = types
    .filter((type) => type.id !== excludeId)
    .some((type) => {
      const existing = [
        normalizeTaskRelationshipTypeLabel(type.forwardLabel),
        ...(type.inverseLabel
          ? [normalizeTaskRelationshipTypeLabel(type.inverseLabel)]
          : []),
      ];
      return (
        existing.includes(forwardLabel) ||
        (!!inverseLabel && existing.includes(inverseLabel))
      );
    });

  return isDuplicate ? T.F.TASK.RELATED_TASKS.DUPLICATE_LABEL : null;
};
