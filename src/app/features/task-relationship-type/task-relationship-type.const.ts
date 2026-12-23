/**
 * The built-in relationship kinds. They are not rows in the vocabulary: their
 * storage keeps the pre-type-id literal shape (`TaskRelationship.type`), and
 * the blocking rule reads that literal directly, so the vocabulary stays
 * entirely user-managed.
 *
 * `blocks` is read from the task doing the blocking; `blocked by` from the
 * task that has to wait (see `getBlockingTasks` in task-relationship.util.ts).
 *
 * The blocking pair is reserved as a label pair: a user type named like the
 * blocking kind would render rows that look gated but are not. The
 * informational kinds are not reserved — they trigger no behavior, so a user
 * may re-create them as editable types.
 */
export const RESERVED_TASK_RELATIONSHIP_LABELS: readonly string[] = [
  'blocks',
  'blocked by',
];
