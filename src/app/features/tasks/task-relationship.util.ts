import { urlAlphabet } from 'nanoid';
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
 * The Nano ID alphabet, sorted by JavaScript code-unit order — the same
 * deterministic order the below-source comparisons (`<`) and
 * `getCanonicalTaskRelationship` use. The alphabet is NOT written in this
 * order, so it is sorted here instead of being assumed.
 */
const NANO_CHARS: readonly string[] = [...urlAlphabet].sort();

/**
 * Minimum number of random alphabet characters filled after the decremented
 * position. When the decremented position is the source's last one, its
 * natural suffix is empty and the only per-call randomness would be the
 * moved-down character (≤ 63 options) — not enough for independent sessions
 * minting under the same source to stay collision-free at Nano scale.
 * Characters after the first difference cannot affect the ordering, so
 * topping the suffix up keeps the ID strictly below the source while
 * restoring fresh per-call entropy.
 */
const MIN_SUFFIX_CHARS = 10;

/** The Nano-alphabet characters sorting strictly below `ch` by code unit. */
const nanoCharsBelow = (ch: string): readonly string[] => {
  let count = 0;
  while (count < NANO_CHARS.length && NANO_CHARS[count] < ch) count++;
  return NANO_CHARS.slice(0, count);
};

/** Uniform random integer in `[0, maxExclusive)` from the platform CSPRNG. */
const randomIntBelow = (maxExclusive: number): number => {
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  return random[0] % maxExclusive;
};

/**
 * Generates the ID for a task created together with a relationship, drawn so
 * it sorts below `sourceTaskId` and the created task becomes the canonical
 * relationship holder (`getCanonicalTaskRelationship`). That keeps
 * create-and-link a one-op, one-entity change: the relationship fact lives on
 * the created task's entity, so the add op carries it to every client no
 * matter which order the ops replay in — the write path would need a second
 * write to the existing source task otherwise. IDs are opaque; only their
 * deterministic code-unit ordering matters.
 *
 * The ID is CONSTRUCTED, not sampled: one position of the source whose
 * character can move down within the Nano alphabet is picked at random, moved
 * to a random strictly-lower alphabet character, everything before it is
 * kept, and every position after it is filled with fresh random alphabet
 * characters — topped up to `MIN_SUFFIX_CHARS` when the position is at the
 * end, because a shorter suffix could not carry Nano-scale per-call entropy
 * (see there). The first differing position is the moved-down one, so the
 * result is strictly below the source, and the random position, character and
 * suffix make it freshly random per call — independent sessions mint
 * different IDs for the same source, so a losing create-and-link cannot be
 * silently swallowed by `taskAdapter.addOne` (which retains the existing
 * entity). A deterministic below-source derivation would hand the same ID to
 * independent sessions and devices for the same source. Rejection sampling
 * ("draw a fresh Nano ID until it sorts below") was rejected: when the source
 * sits low in the code-unit ordering, almost no random draw sorts below it,
 * which made create-and-link fail for ordinary sources and nearly always for
 * sources near the alphabet bottom or in successive chains.
 *
 * `existingTaskIds` must be the ids of the CURRENT task state so an ID
 * already taken by any task — here or on another client — is regenerated
 * (fresh position, character and suffix) before dispatch instead of silently
 * dropping the new task. The construction terminates whenever any position is
 * decrementable — for a real Nano source that is always the case — and the
 * loud throw fires only when the source is the lexicographically minimal
 * possible ID (every position already holds the alphabet's lowest character
 * in code-unit order), where no lower ID exists at all; then no task is
 * created and the error is loud and actionable instead of a silently missing
 * task. `random` is a test seam for the collision specs.
 */
export const createRelatedTaskId = (
  sourceTaskId: string,
  existingTaskIds: ReadonlySet<string> | readonly string[],
  random: (maxExclusive: number) => number = randomIntBelow,
): string => {
  const usedIds =
    existingTaskIds instanceof Set ? existingTaskIds : new Set(existingTaskIds);

  const decrementablePositions: { index: number; below: readonly string[] }[] = [];
  for (let index = 0; index < sourceTaskId.length; index++) {
    const below = nanoCharsBelow(sourceTaskId[index]);
    if (below.length > 0) decrementablePositions.push({ index, below });
  }
  if (decrementablePositions.length === 0) {
    throw new Error(
      `createRelatedTaskId: "${sourceTaskId}" is the lexicographically minimal ` +
        `possible task ID — no position admits a Nano-alphabet character ` +
        `sorting below it, so no lower ID exists; no task was created.`,
    );
  }

  for (let attempt = 0; attempt < 100; attempt++) {
    const { index, below } =
      decrementablePositions[random(decrementablePositions.length)];
    let candidate = sourceTaskId.slice(0, index) + below[random(below.length)];
    const suffixLength = Math.max(sourceTaskId.length - index - 1, MIN_SUFFIX_CHARS);
    for (let i = 0; i < suffixLength; i++) {
      candidate += NANO_CHARS[random(NANO_CHARS.length)];
    }
    if (!usedIds.has(candidate)) return candidate;
  }
  throw new Error(
    `createRelatedTaskId: 100 freshly constructed IDs below "${sourceTaskId}" ` +
      `all collided with existing task IDs; no task was created.`,
  );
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
  typesReadFromSource: ReadonlySet<TaskRelationshipType>,
): boolean => {
  if (candidate.targetTaskId === source.id) return false;
  return !typesReadFromSource.has(candidate.type);
};

const NO_TYPES: ReadonlySet<TaskRelationshipType> = new Set();

/**
 * Returns the relationships to store on `source`, given the ones stored now and
 * the requested list. Entries already stored are kept without re-checking, so
 * saving an unrelated change never drops a link. New entries must pass the
 * validity rule. Duplicates are dropped. Duplicate and validity checks read
 * keyed sets built once per call, not rescans of the accepted/stored lists per
 * entry.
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
  const storedKeys = new Set(
    stored.map((relationship) =>
      taskRelationshipDedupeKey(relationship.targetTaskId, relationship.type),
    ),
  );
  const acceptedTypesByTargetId = new Map<string, Set<TaskRelationshipType>>();
  const accepted: TaskRelationship[] = [];

  const addAccepted = (relationship: TaskRelationship): void => {
    accepted.push(relationship);
    let types = acceptedTypesByTargetId.get(relationship.targetTaskId);
    if (!types) {
      types = new Set();
      acceptedTypesByTargetId.set(relationship.targetTaskId, types);
    }
    types.add(relationship.type);
  };

  requested.forEach((candidate) => {
    const acceptedTypes = acceptedTypesByTargetId.get(candidate.targetTaskId);
    if (acceptedTypes?.has(candidate.type)) return;

    if (
      storedKeys.has(taskRelationshipDedupeKey(candidate.targetTaskId, candidate.type))
    ) {
      addAccepted({ ...candidate });
      return;
    }

    const canonical = getCanonicalTaskRelationship(
      source.id,
      candidate.targetTaskId,
      candidate.type,
    );
    if (canonical.holderTaskId !== source.id) return;

    if (
      isTaskRelationshipAllowed(source, canonical.relationship, acceptedTypes ?? NO_TYPES)
    ) {
      addAccepted(canonical.relationship);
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
}): string[] => {
  // The source's side of the rule is keyed once per call; only the candidate's
  // own relationships are still scanned per candidate.
  const typesFromSourceByTargetId = new Map<string, TaskRelationshipType[]>();
  for (const relationship of source.relationships ?? []) {
    let types = typesFromSourceByTargetId.get(relationship.targetTaskId);
    if (!types) {
      types = [];
      typesFromSourceByTargetId.set(relationship.targetTaskId, types);
    }
    types.push(relationship.type);
  }
  const sourceSubTaskIds = new Set(source.subTaskIds ?? []);

  return candidates
    .filter((target) => {
      const isExcludedByHierarchy =
        !!target.parentId ||
        target.id === source.parentId ||
        sourceSubTaskIds.has(target.id) ||
        !!target.subTaskIds?.includes(source.id);
      const typesReadFromSource = new Set<TaskRelationshipType>([
        ...(typesFromSourceByTargetId.get(target.id) ?? []),
        ...(target.relationships ?? [])
          .filter((r) => r.targetTaskId === source.id)
          .map((r) => getInverseTaskRelationshipType(r.type)),
      ]);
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
};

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
