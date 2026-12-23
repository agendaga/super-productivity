import { AppFeaturesConfig } from '../config/global-config.model';
import { nanoid } from 'nanoid';
import { Task, TaskRelationship, TaskRelationshipType, TaskState } from './task.model';
import { TaskRelationshipType as TaskRelationshipTypeEntity } from '../task-relationship-type/task-relationship-type.model';
import { T } from '../../t.const';

/**
 * Type definitions by id, as the vocabulary derives them from the stored
 * user records. Built-in kinds are not in it: their storage keeps the
 * literal, which needs no lookup.
 */
export type TaskRelationshipTypeLookup = Readonly<
  Record<string, TaskRelationshipTypeEntity | undefined>
>;

/**
 * A label ready to render: a translation key for the built-in kinds, the
 * stored literal for a user-managed type. Exactly one of the two is set.
 */
export type TaskRelationshipLabel =
  | { key: string; text?: undefined }
  | { text: string; key?: undefined };

export interface RelatedTask {
  task: Task;
  /** Built-in kind: the relationship literal read from the task it was asked for. */
  type?: TaskRelationshipType;
  /** User-managed type: the winning vocabulary id the relationship resolves to. */
  typeId?: string;
  /** User-managed directed types: true when this list reads the inverse label. */
  isReversed?: boolean;
  /** Ready-to-render label, read from the task it was asked for. */
  label: TaskRelationshipLabel;
}

/** One pickable reading of a user-managed type in the relationship picker. */
export interface TaskRelationshipPickerOption {
  /** Stable key for the `<select>`: one per type reading. */
  key: string;
  typeId: string;
  /** True when picking this option means the source reads the inverse label. */
  isReversed: boolean;
  label: TaskRelationshipLabel;
}

const getBuiltInLabel = (type: TaskRelationshipType): TaskRelationshipLabel => ({
  key: getTaskRelationshipTypeLabelKey(type),
});

/**
 * The label of a user-managed type as one endpoint reads it. User labels are
 * stored verbatim and never translated.
 */
export const getTaskRelationshipLabel = (
  type: TaskRelationshipTypeEntity,
  isReversed: boolean,
): TaskRelationshipLabel => ({
  text: (isReversed && type.inverseLabel ? type.inverseLabel : type.forwardLabel) ?? '',
});

/**
 * Whether one stored relationship describes the given fact, as that end reads
 * it. The single comparison point for "which endpoint holds which reading of a
 * stored fact" — removal filters and picker exclusion read through it.
 */
export interface TaskRelationshipFact {
  typeId: string;
  isReversed: boolean;
}

/** Directed links read the opposite way at the endpoint without the stored copy. */
const readsInverse = (
  viewerHoldsCopy: boolean,
  relationship: TaskRelationship,
  isDirected: boolean,
): boolean => isDirected && (relationship.reversed === true) === viewerHoldsCopy;

/**
 * The fact one stored relationship describes, as read by the endpoint holding
 * the copy (`viewerHoldsCopy`): `undefined` for an unknown type id (deleted
 * type, or a type from a newer client), which callers hide instead of
 * displaying.
 */
export const getStoredFactReading = (
  relationship: TaskRelationship,
  types: TaskRelationshipTypeLookup,
  viewerHoldsCopy: boolean,
): TaskRelationshipFact | undefined => {
  if (relationship.typeId === undefined) return undefined;
  const type = types[relationship.typeId];
  if (!type) return undefined;
  return {
    typeId: type.id,
    isReversed: readsInverse(viewerHoldsCopy, relationship, !!type.inverseLabel),
  };
};

/** Whether one stored relationship describes the given fact, as that end reads it. */
export const isStoredFact = (
  relationship: TaskRelationship,
  targetTaskId: string,
  fact: TaskRelationshipFact,
  types: TaskRelationshipTypeLookup,
  viewerHoldsCopy: boolean,
): boolean => {
  if (relationship.targetTaskId !== targetTaskId) return false;
  const reading = getStoredFactReading(relationship, types, viewerHoldsCopy);
  return (
    reading !== undefined &&
    reading.typeId === fact.typeId &&
    reading.isReversed === fact.isReversed
  );
};

/** Whether one endpoint's stored copies include the given fact. */
export const holdsFact = (
  relationships: readonly TaskRelationship[] | undefined,
  targetTaskId: string,
  fact: TaskRelationshipFact,
  types: TaskRelationshipTypeLookup,
  viewerHoldsCopy: boolean,
): boolean =>
  (relationships ?? []).some((relationship) =>
    isStoredFact(relationship, targetTaskId, fact, types, viewerHoldsCopy),
  );

/**
 * Walks every live task's stored relationships from both endpoints' view, in
 * two passes over the task state: pass one reads each relationship from the
 * holder's copy (the viewer holds what it stores), pass two from the target's
 * (it reads the same fact the other way round). Keeping the passes separate
 * puts a viewer's own links before the ones other tasks store about it — the
 * established display order. Parented tasks and targets outside the task state
 * are skipped without changing the stored relationships.
 */
const forEachStoredRelationshipPair = (
  taskState: TaskState,
  onPair: (
    viewerTaskId: string,
    relatedTask: Task,
    relationship: TaskRelationship,
    viewerHoldsCopy: boolean,
  ) => void,
): void => {
  for (let pass = 0; pass < 2; pass++) {
    const viewerHoldsCopy = pass === 0;
    for (const id of taskState.ids) {
      const holder = taskState.entities[id];
      if (!holder || holder.parentId) continue;
      for (const relationship of holder.relationships ?? []) {
        const target = taskState.entities[relationship.targetTaskId];
        if (target && !target.parentId) {
          onPair(
            viewerHoldsCopy ? holder.id : target.id,
            viewerHoldsCopy ? target : holder,
            relationship,
            viewerHoldsCopy,
          );
        }
      }
    }
  }
};

export const getRelatedTasksByTaskId = (
  taskState: TaskState,
  types: TaskRelationshipTypeLookup = {},
): Map<string, RelatedTask[]> => {
  const rowsByTaskId = new Map<string, RelatedTask[]>();
  const seenByTaskId = new Map<string, Set<string>>();

  const add = (taskId: string, related: RelatedTask): void => {
    if (taskId === related.task.id) return;

    let seen = seenByTaskId.get(taskId);
    if (!seen) {
      seen = new Set();
      seenByTaskId.set(taskId, seen);
    }
    const key = taskRelationshipDedupeKey(
      related.task.id,
      related.type ?? related.typeId ?? '',
      related.isReversed,
    );
    if (seen.has(key)) return;
    seen.add(key);

    let rows = rowsByTaskId.get(taskId);
    if (!rows) {
      rows = [];
      rowsByTaskId.set(taskId, rows);
    }
    rows.push(related);
  };

  forEachStoredRelationshipPair(taskState, (viewer, task, relationship, holdsCopy) => {
    if (isBuiltInTaskRelationship(relationship)) {
      // The endpoint without the stored copy reads the inverse literal: the
      // holder of a "blocks" row reads "blocks", the target reads "blocked by".
      const type = holdsCopy
        ? relationship.type
        : getInverseTaskRelationshipType(relationship.type);
      add(viewer, { task, type, label: getBuiltInLabel(type) });
      return;
    }
    const fact = getStoredFactReading(relationship, types, holdsCopy);
    if (!fact) return;
    const type = types[fact.typeId];
    if (!type) return;
    add(viewer, {
      task,
      typeId: fact.typeId,
      isReversed: fact.isReversed,
      label: getTaskRelationshipLabel(type, fact.isReversed),
    });
  });

  return rowsByTaskId;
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
    case 'blocks':
      return 'blocked by';
    case 'blocked by':
      return 'blocks';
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

/**
 * Built-in kinds store the literal both endpoints read; user-managed types
 * store a vocabulary reference instead. Guards the scans that only read
 * built-in kinds.
 */
export const isBuiltInTaskRelationship = (
  relationship: TaskRelationship,
): relationship is TaskRelationship & { type: TaskRelationshipType } =>
  relationship.type !== undefined;

export const isSameRelationship = (a: TaskRelationship, b: TaskRelationship): boolean =>
  a.targetTaskId === b.targetTaskId &&
  // Built-in kinds compare their literal; user types compare id plus stored
  // direction. Exactly one of the two fields is set on valid data.
  (a.type !== undefined
    ? a.type === b.type
    : a.typeId !== undefined && a.typeId === b.typeId && !!a.reversed === !!b.reversed);

/** The dedupe key identifying one displayed relationship for a task. */
export const taskRelationshipDedupeKey = (
  relatedTaskId: string,
  typeOrTypeId: string,
  isReversed?: boolean,
): string =>
  // Built-in kinds key on the literal alone; user types key on id plus
  // reading, so a directed type's two directions stay distinct rows.
  isReversed === undefined
    ? `${relatedTaskId}\n${typeOrTypeId}`
    : `${relatedTaskId}\n${typeOrTypeId}\n${isReversed ? 'r' : 'f'}`;

/**
 * Returns the single stored representation for a relationship read from
 * `sourceTaskId`. IDs use JavaScript's deterministic code-unit ordering.
 *
 * Built-in kinds (3-arg call) store the literal, applying the inverse reading
 * on the higher-ID end. User-managed types (4-arg call; `sourceReadsInverse`
 * is the source's reading) store `reversed` relative to the holder, and
 * symmetric types never store a direction.
 */
export const getCanonicalTaskRelationship = (
  sourceTaskId: string,
  targetTaskId: string,
  type: TaskRelationshipType | TaskRelationshipTypeEntity,
  sourceReadsInverse?: boolean,
): { holderTaskId: string; relationship: TaskRelationship } => {
  if (sourceReadsInverse === undefined) {
    const literal = type as TaskRelationshipType;
    if (sourceTaskId < targetTaskId) {
      return {
        holderTaskId: sourceTaskId,
        relationship: { targetTaskId, type: literal },
      };
    }
    return {
      holderTaskId: targetTaskId,
      relationship: {
        targetTaskId: sourceTaskId,
        type: getInverseTaskRelationshipType(literal),
      },
    };
  }

  const isDirected = !!(type as TaskRelationshipTypeEntity).inverseLabel;
  const sourceIsHolder = sourceTaskId < targetTaskId;
  const holderReadsInverse =
    isDirected && (sourceIsHolder ? sourceReadsInverse : !sourceReadsInverse);

  const relationship: TaskRelationship = {
    targetTaskId: sourceIsHolder ? targetTaskId : sourceTaskId,
    typeId: (type as TaskRelationshipTypeEntity).id,
  };
  if (holderReadsInverse) {
    relationship.reversed = true;
  }
  return {
    holderTaskId: sourceIsHolder ? sourceTaskId : targetTaskId,
    relationship,
  };
};

/**
 * Generates the ID for a task created together with a relationship, biased to
 * sort below `sourceTaskId` so the created task is the canonical relationship
 * holder (`getCanonicalTaskRelationship`). That lets create-and-link ride on
 * the created task's add op — one op, one entity ("source blocks new" stores
 * as new "blocked by" source). IDs are opaque; only their deterministic
 * code-unit ordering matters.
 */
export const createRelatedTaskId = (sourceTaskId: string): string => {
  let id = nanoid();
  while (id >= sourceTaskId) {
    id = nanoid();
  }
  return id;
};

/**
 * The translation key for a built-in relationship kind's label, read from the
 * viewing task's perspective. User-managed types render their stored labels
 * (`getTaskRelationshipLabel`), so they have no key.
 */
export const getTaskRelationshipTypeLabelKey = (type: TaskRelationshipType): string => {
  switch (type) {
    case 'related to':
      return T.F.TASK.RELATED_TASKS.TYPE_RELATED_TO;
    case 'blocks':
      return T.F.TASK.RELATED_TASKS.TYPE_BLOCKS;
    case 'blocked by':
      return T.F.TASK.RELATED_TASKS.TYPE_BLOCKED_BY;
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
 * The deterministic validity rule for a built-in relationship. Duplicate
 * checking is scoped to the requested list on its canonical holder, not mutable
 * target state, so replay order cannot affect admission.
 */
const isTaskRelationshipAllowed = (
  source: TaskRelationshipEndpoint,
  candidate: TaskRelationship,
  typesReadFromSource: readonly TaskRelationshipType[],
): boolean => {
  if (candidate.targetTaskId === source.id) return false;
  return candidate.type !== undefined && !typesReadFromSource.includes(candidate.type);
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

    // A user-managed type stores no per-endpoint literal: the fact belongs on
    // the lower-id endpoint and everything else is the other end's copy.
    if (candidate.type === undefined) {
      if (candidate.typeId !== undefined && source.id < candidate.targetTaskId) {
        accepted.push({ ...candidate });
      }
      return;
    }

    const canonical = getCanonicalTaskRelationship(
      source.id,
      candidate.targetTaskId,
      candidate.type,
    );
    if (canonical.holderTaskId !== source.id) return;

    const typesReadFromSource: TaskRelationshipType[] = [];
    for (const relationship of accepted) {
      if (
        relationship.targetTaskId === candidate.targetTaskId &&
        relationship.type !== undefined
      ) {
        typesReadFromSource.push(relationship.type);
      }
    }
    if (isTaskRelationshipAllowed(source, canonical.relationship, typesReadFromSource)) {
      accepted.push(canonical.relationship);
    }
  });

  return accepted;
};

/**
 * IDs the picker excludes for a new built-in `type` relationship.
 * Parent/subtask targets are excluded as well, because relationships involving
 * a subtask are hidden from display. This is a picker/UX rule only; replay
 * admission (`isTaskRelationshipAllowed`) must stay hierarchy-independent.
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
          .filter(
            (r): r is TaskRelationship & { type: TaskRelationshipType } =>
              r.targetTaskId === target.id && isBuiltInTaskRelationship(r),
          )
          .map((r) => r.type),
        ...(target.relationships ?? [])
          .filter(
            (r): r is TaskRelationship & { type: TaskRelationshipType } =>
              r.targetTaskId === source.id && isBuiltInTaskRelationship(r),
          )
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
 * IDs the picker excludes for a new user-managed pick: targets already linked
 * with the same fact (same type and direction), read from both ends. Stored
 * copies resolve through `types`, so a relationship created before its type was
 * merged into a label-collision winner still excludes the pick. Hierarchy
 * exclusions match `getUnlinkableTaskIds`.
 */
export const getUnlinkableTaskIdsForEntityType = ({
  source,
  type,
  isReversed,
  candidates,
  types,
}: {
  source: TaskRelationshipEndpoint & { relationships?: readonly TaskRelationship[] };
  type: TaskRelationshipTypeEntity;
  isReversed: boolean;
  candidates: readonly (TaskRelationshipEndpoint & {
    relationships?: readonly TaskRelationship[];
  })[];
  types: TaskRelationshipTypeLookup;
}): string[] =>
  candidates
    .filter((target) => {
      const isExcludedByHierarchy =
        target.id === source.id ||
        !!target.parentId ||
        target.id === source.parentId ||
        !!source.subTaskIds?.includes(target.id) ||
        !!target.subTaskIds?.includes(source.id);
      if (isExcludedByHierarchy) return true;

      // Each endpoint reads the copies it holds, and the other endpoint's
      // copies read inverted, so either end's copy excludes the pick.
      const fact: TaskRelationshipFact = { typeId: type.id, isReversed };
      return (
        holdsFact(source.relationships, target.id, fact, types, true) ||
        holdsFact(target.relationships, source.id, fact, types, false)
      );
    })
    .map((target) => target.id);

/**
 * Related tasks of `taskId`, merging relationships stored on the task with
 * those stored on other live tasks that point at it. Targets outside the task
 * state and user-managed relationships whose type id no longer resolves are
 * skipped without changing their stored relationships.
 */
export const getRelatedTasks = (
  taskState: TaskState,
  types: TaskRelationshipTypeLookup,
  taskId: string,
): RelatedTask[] => {
  const source = taskState.entities[taskId];
  if (!source || source.parentId) return [];

  return getRelatedTasksByTaskId(taskState, types).get(taskId) ?? [];
};

/**
 * Picker options for the user-managed types, one per reading of a directed
 * type, in creation order. The built-in kinds are prepended by the picker
 * itself, so they keep their merged feature gating.
 */
export const buildTaskRelationshipPickerOptions = (
  types: readonly TaskRelationshipTypeEntity[],
): TaskRelationshipPickerOption[] =>
  types.flatMap((type) =>
    (type.inverseLabel ? [false, true] : [false]).map((isReversed) => ({
      key: `${type.id}:${isReversed ? 'r' : 'f'}`,
      typeId: type.id,
      isReversed,
      label: getTaskRelationshipLabel(type, isReversed),
    })),
  );

/**
 * The one kind the blocking rule reads, stored as the literal the blocker's
 * end writes. User-managed vocabulary types never gate completion: their
 * meaning is a label, not a rule.
 */
export const BLOCKING_TASK_RELATIONSHIP_TYPE = 'blocks';

export const getBlockingTasksForMany = (
  state: TaskState,
  taskIds: readonly string[],
): Task[] => {
  const pending = new Set(taskIds);
  const blockers = new Map<string, Task>();
  for (const id of state.ids) {
    const holder = state.entities[id];
    if (!holder || holder.parentId) continue;
    for (const link of holder.relationships ?? []) {
      if (
        !isBuiltInTaskRelationship(link) ||
        (link.type !== BLOCKING_TASK_RELATIONSHIP_TYPE && link.type !== 'blocked by')
      )
        continue;
      const target = state.entities[link.targetTaskId];
      if (!target || target.parentId) continue;
      const forward = link.type === BLOCKING_TASK_RELATIONSHIP_TYPE;
      const blocker = forward ? holder : target;
      if (
        pending.has(forward ? target.id : holder.id) &&
        !pending.has(blocker.id) &&
        !blocker.isDone
      )
        blockers.set(blocker.id, blocker);
    }
  }
  return [...blockers.values()];
};

export const getBlockingTasks = (state: TaskState, taskId: string): Task[] =>
  getBlockingTasksForMany(state, [taskId]);
/**
 * The one enablement predicate for the blocking rule: related tasks on, and
 * the `blocked by` switch on. Lives beside `getBlockingTasks` — the rule
 * it gates — so the service and the auto-complete effect share one source and
 * neither has to import an `@Injectable` service module.
 */
export const isTaskBlockingEnabled = (
  features: AppFeaturesConfig | undefined | null,
): boolean =>
  features?.isRelatedTasksEnabled === true &&
  features?.isBlockedByRelationshipsEnabled === true;
