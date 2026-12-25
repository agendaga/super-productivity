import { nanoid, urlAlphabet } from 'nanoid';
import { Task, TaskRelationship, TaskRelationshipType, TaskState } from './task.model';
import { T } from '../../t.const';

export interface RelatedTask {
  task: Task;
  /** The relationship read from the task it was asked for (inverse label applied). */
  type: TaskRelationshipType;
}

export const getRelatedTasksByTaskId = (
  taskState: TaskState,
): Map<string, RelatedTask[]> => {
  const relatedTasksByTaskId = new Map<string, RelatedTask[]>();
  const seenByTaskId = new Map<string, Set<string>>();

  const add = (taskId: string, relatedTask: Task, type: TaskRelationshipType): void => {
    if (taskId === relatedTask.id) return;

    let seen = seenByTaskId.get(taskId);
    if (!seen) {
      seen = new Set();
      seenByTaskId.set(taskId, seen);
    }
    const key = taskRelationshipDedupeKey(relatedTask.id, type);
    if (seen.has(key)) return;
    seen.add(key);

    let relatedTasks = relatedTasksByTaskId.get(taskId);
    if (!relatedTasks) {
      relatedTasks = [];
      relatedTasksByTaskId.set(taskId, relatedTasks);
    }
    relatedTasks.push({ task: relatedTask, type });
  };

  for (const id of taskState.ids) {
    const holder = taskState.entities[id];
    if (!holder || holder.parentId) continue;

    for (const relationship of holder.relationships ?? []) {
      const target = taskState.entities[relationship.targetTaskId];
      if (target && !target.parentId) {
        add(holder.id, target, relationship.type);
      }
    }
  }

  for (const id of taskState.ids) {
    const holder = taskState.entities[id];
    if (!holder || holder.parentId) continue;

    for (const relationship of holder.relationships ?? []) {
      const target = taskState.entities[relationship.targetTaskId];
      if (target && !target.parentId) {
        add(target.id, holder, getInverseTaskRelationshipType(relationship.type));
      }
    }
  }

  return relatedTasksByTaskId;
};

type TaskRelationshipEndpoint = Pick<Task, 'id'> & {
  parentId?: string;
  subTaskIds?: readonly string[];
};

export const getInverseTaskRelationshipType = (
  type: TaskRelationshipType,
): TaskRelationshipType => {
  switch (type) {
    case 'related to':
      return 'related to';
    case 'causes':
      return 'caused by';
    case 'caused by':
      return 'causes';
    default: {
      const unreachable: never = type;
      return unreachable;
    }
  }
};

export const isSameRelationship = (a: TaskRelationship, b: TaskRelationship): boolean =>
  a.targetTaskId === b.targetTaskId && a.type === b.type;

/** The dedupe key identifying one displayed relationship for a task. */
export const taskRelationshipDedupeKey = (
  relatedTaskId: string,
  type: TaskRelationshipType,
): string => `${relatedTaskId}\n${type}`;

/**
 * Returns the single stored representation for a relationship read from
 * `sourceTaskId`. IDs use JavaScript's deterministic code-unit ordering.
 */
export const getCanonicalTaskRelationship = (
  sourceTaskId: string,
  targetTaskId: string,
  type: TaskRelationshipType,
): { holderTaskId: string; relationship: TaskRelationship } => {
  if (sourceTaskId < targetTaskId) {
    return {
      holderTaskId: sourceTaskId,
      relationship: { targetTaskId, type },
    };
  }
  return {
    holderTaskId: targetTaskId,
    relationship: {
      targetTaskId: sourceTaskId,
      type: getInverseTaskRelationshipType(type),
    },
  };
};

/**
 * Generates the ID for a task created together with a relationship, biased to
 * sort below `sourceTaskId` so the created task is the canonical relationship
 * holder (`getCanonicalTaskRelationship`). That lets create-and-link ride on
 * the created task's add op — one op, one entity. IDs are opaque; only their
 * deterministic code-unit ordering matters.
 *
 * The nano-ID draws are capped: past a few unsuccessful ones the fallback
 * derives a below-source ID deterministically instead of re-rolling forever
 * (a Nano ID has roughly even odds of sorting below a fixed source, so an
 * unbounded loop is bounded in expectation but not in law).
 */
export const createRelatedTaskId = (sourceTaskId: string): string => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = nanoid();
    if (id < sourceTaskId) return id;
  }
  return deriveBelowSourceId(sourceTaskId);
};

/**
 * The Nano ID alphabet, sorted by code unit. The derived IDs reuse only these
 * characters, and walking it *sorted* is what makes "one step down" mean
 * "sorts below" under the code-unit comparison the canonical holder rule uses
 * (the raw Nano alphabet is not code-unit-ordered).
 */
const SORTED_NANO_ALPHABET = [...new Set(urlAlphabet)].sort().join('');
const LOWEST_NANO_CHAR = SORTED_NANO_ALPHABET[0];
const HIGHEST_NANO_CHAR = SORTED_NANO_ALPHABET[SORTED_NANO_ALPHABET.length - 1];

/**
 * Fallback IDs already handed out, so a repeated create-and-link from one
 * source cannot derive the same ID twice when the random draws keep failing.
 * Only fallback IDs are tracked: random draws are unique like any other Nano ID.
 */
const usedFallbackIds = new Set<string>();

/**
 * Deterministically derives an ID that sorts below `sourceTaskId`: walk the
 * source's own characters from the end, and at the first position that has a
 * Nano character below it, step that character one down the sorted alphabet
 * while filling everything after it with the alphabet's highest character.
 * Later positions are free once an earlier one sorts strictly lower, so the
 * result is the immediate same-length predecessor.
 *
 * Positions holding the lowest Nano character (or a character below the
 * alphabet entirely) cannot step down, so the walk continues to the left of
 * them. When no position can step down, the source is already the lowest
 * same-length ID and the walk shortens it instead — a prefix sorts below its
 * extensions. The walk is bounded by the source's length in both directions.
 * Exported for the boundary specs; `createRelatedTaskId` is the entry point.
 */
export const deriveBelowSourceId = (sourceTaskId: string): string => {
  for (let cut = sourceTaskId.length; cut >= 1; cut--) {
    const base = sourceTaskId.slice(0, cut);
    for (let position = cut - 1; position >= 0; position--) {
      const code = base.charCodeAt(position);
      if (code <= LOWEST_NANO_CHAR.charCodeAt(0)) continue;
      let nextIndex = SORTED_NANO_ALPHABET.length - 1;
      while (SORTED_NANO_ALPHABET.charCodeAt(nextIndex) >= code) nextIndex--;
      const candidate =
        base.slice(0, position) +
        SORTED_NANO_ALPHABET[nextIndex] +
        HIGHEST_NANO_CHAR.repeat(cut - 1 - position);
      if (!usedFallbackIds.has(candidate)) {
        usedFallbackIds.add(candidate);
        return candidate;
      }
      // Collision with a previous fallback: skip it by continuing the walk.
    }
    // Every position of this length is at the alphabet's lowest: nothing below
    // exists here. The prefix itself is the next ID below the source — but only
    // a strict one; the full-length base is the source, not below it.
    if (cut < sourceTaskId.length && !usedFallbackIds.has(base)) {
      usedFallbackIds.add(base);
      return base;
    }
  }
  // Unreachable for real IDs: it would take every position of every length
  // holding the alphabet's lowest character with all prefixes handed out.
  throw new Error(`createRelatedTaskId: no ID sorts below "${sourceTaskId}"`);
};

/**
 * The translation key for a relationship type's label, read from the viewing
 * task's perspective.
 */
export const getTaskRelationshipTypeLabelKey = (type: TaskRelationshipType): string => {
  switch (type) {
    case 'related to':
      return T.F.TASK.RELATED_TASKS.TYPE_RELATED_TO;
    case 'causes':
      return T.F.TASK.RELATED_TASKS.TYPE_CAUSES;
    case 'caused by':
      return T.F.TASK.RELATED_TASKS.TYPE_CAUSED_BY;
    default: {
      const unreachable: never = type;
      return unreachable;
    }
  }
};

/**
 * The deterministic validity rule for a relationship. Duplicate checking is
 * scoped to the requested list on its canonical holder, not mutable target
 * state, so replay order cannot affect admission.
 */
const isTaskRelationshipAllowed = (
  source: TaskRelationshipEndpoint,
  candidate: TaskRelationship,
  typesReadFromSource: readonly TaskRelationshipType[],
): boolean => {
  if (candidate.targetTaskId === source.id) return false;
  return !typesReadFromSource.includes(candidate.type);
};

/**
 * Returns the relationships to store on `source`, given the ones stored now and
 * the requested list. Entries already stored are kept without re-checking, so
 * saving an unrelated change never drops a link. New entries must pass the
 * validity rule. Duplicates are dropped.
 */
export const sanitizeTaskRelationships = ({
  source,
  stored,
  requested,
}: {
  source: TaskRelationshipEndpoint;
  stored: readonly TaskRelationship[];
  requested: readonly TaskRelationship[];
}): TaskRelationship[] => {
  const accepted: TaskRelationship[] = [];

  requested.forEach((candidate) => {
    if (accepted.some((relationship) => isSameRelationship(relationship, candidate))) {
      return;
    }

    const wasStored = stored.some((relationship) =>
      isSameRelationship(relationship, candidate),
    );
    if (wasStored) {
      accepted.push({ ...candidate });
      return;
    }

    const canonical = getCanonicalTaskRelationship(
      source.id,
      candidate.targetTaskId,
      candidate.type,
    );
    if (canonical.holderTaskId !== source.id) return;

    const typesReadFromSource: TaskRelationshipType[] = [
      ...accepted
        .filter((relationship) => relationship.targetTaskId === candidate.targetTaskId)
        .map((relationship) => relationship.type),
    ];
    if (isTaskRelationshipAllowed(source, canonical.relationship, typesReadFromSource)) {
      accepted.push(canonical.relationship);
    }
  });

  return accepted;
};

/**
 * IDs the picker excludes for a new `type` relationship. Parent/subtask
 * targets are excluded as well, because relationships involving a subtask are
 * hidden from display. This is a picker/UX rule only; replay admission
 * (`isTaskRelationshipAllowed`) must stay hierarchy-independent.
 */
export const getUnlinkableTaskIds = ({
  source,
  type,
  candidates,
}: {
  source: TaskRelationshipEndpoint & { relationships?: readonly TaskRelationship[] };
  type: TaskRelationshipType;
  candidates: readonly (TaskRelationshipEndpoint & {
    relationships?: readonly TaskRelationship[];
  })[];
}): string[] =>
  candidates
    .filter((target) => {
      const isExcludedByHierarchy =
        !!target.parentId ||
        target.id === source.parentId ||
        !!source.subTaskIds?.includes(target.id) ||
        !!target.subTaskIds?.includes(source.id);
      const typesReadFromSource: TaskRelationshipType[] = [
        ...(source.relationships ?? [])
          .filter((r) => r.targetTaskId === target.id)
          .map((r) => r.type),
        ...(target.relationships ?? [])
          .filter((r) => r.targetTaskId === source.id)
          .map((r) => getInverseTaskRelationshipType(r.type)),
      ];
      return (
        isExcludedByHierarchy ||
        !isTaskRelationshipAllowed(
          source,
          { targetTaskId: target.id, type },
          typesReadFromSource,
        )
      );
    })
    .map((target) => target.id);

/**
 * Related tasks of `taskId`, merging relationships stored on the task with those
 * stored on other live tasks that point at it. Targets outside the task state
 * are skipped without changing their stored relationships.
 */
export const getRelatedTasks = (taskState: TaskState, taskId: string): RelatedTask[] => {
  const source = taskState.entities[taskId];
  if (!source || source.parentId) return [];

  const result: RelatedTask[] = [];
  const seen = new Set<string>();
  const add = (task: Task, type: TaskRelationshipType): void => {
    if (task.id === taskId) return;
    const key = taskRelationshipDedupeKey(task.id, type);
    if (seen.has(key)) return;
    seen.add(key);
    result.push({ task, type });
  };

  for (const relationship of source.relationships ?? []) {
    const target = taskState.entities[relationship.targetTaskId];
    if (target && !target.parentId) add(target, relationship.type);
  }

  for (const id of taskState.ids) {
    const holder = taskState.entities[id];
    if (!holder || holder.parentId) continue;
    for (const relationship of holder.relationships ?? []) {
      if (relationship.targetTaskId === taskId) {
        add(holder, getInverseTaskRelationshipType(relationship.type));
      }
    }
  }

  return result;
};
