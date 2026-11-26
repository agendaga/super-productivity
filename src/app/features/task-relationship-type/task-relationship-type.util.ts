import { TaskRelationshipType } from './task-relationship-type.model';
import { T } from '../../t.const';

/** Everything a user edits: the labels, and (by presence of the inverse) symmetry. */
export interface TaskRelationshipTypeDraft {
  forwardLabel: string;
  inverseLabel?: string;
}

/**
 * Labels compare after trimming and collapsing internal whitespace, case-
 * insensitively: "Blocked By", "blocked  by" and "blocked by" are the same
 * label. Stored labels keep the user's capitalization.
 */
export const normalizeTaskRelationshipTypeLabel = (label: string): string =>
  label.trim().replace(/\s+/g, ' ').toLowerCase();

/** The label a user typed, ready to store: trimmed and single-spaced. */
export const cleanTaskRelationshipTypeLabel = (label: string): string =>
  label.trim().replace(/\s+/g, ' ');

/**
 * Sort key shared by every view that orders relationship types (settings list,
 * picker): defaults (modified 0) first, then by creation, with the id as a
 * deterministic tie-break. The id comparison is JavaScript code-unit order —
 * NOT locale-aware — so every replica sorts identically regardless of locale,
 * the same rule the label-collision winner selection follows
 * (`task-relationship-type.vocabulary.ts`).
 */
export const compareTaskRelationshipTypes = (
  a: TaskRelationshipType,
  b: TaskRelationshipType,
): number => a.modified - b.modified || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Picker and settings order: defaults (modified 0) first, then by creation,
 * with the id as a deterministic tie-break.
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
