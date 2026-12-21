import { nanoid } from 'nanoid';
import { Task, TaskRelationship, TaskState } from './task.model';
import { AppFeaturesConfig } from '../config/global-config.model';
import { TaskRelationshipType } from '../task-relationship-type/task-relationship-type.model';
import {
  BLOCKING_TASK_RELATIONSHIP_TYPE,
  BLOCKING_TASK_RELATIONSHIP_TYPE_ID,
  LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL,
  LegacyTaskRelationshipLabel,
} from '../task-relationship-type/task-relationship-type.const';
import { T } from '../../t.const';
import { compareTaskRelationshipTypes } from '../task-relationship-type/task-relationship-type.util';

/** Type definitions by id, as stored in the relationship type entity. */
export type TaskRelationshipTypeLookup = Readonly<
  Record<string, TaskRelationshipType | undefined>
>;

/**
 * A label ready to render: a translation key while the type still carries one
 * of the seeded default labels, otherwise the stored literal. Exactly one of
 * the two is set.
 */
export type TaskRelationshipLabel =
  | { key: string; text?: undefined }
  | { text: string; key?: undefined };

export interface RelatedTask {
  task: Task;
  typeId: string;
  /** True when the task this list was asked for reads the type's inverse label. */
  isReversed: boolean;
  label: TaskRelationshipLabel;
}

/** One pickable type reading in the relationship picker. */
export interface TaskRelationshipPickerOption {
  /** Stable key for the `<select>`: one per type reading. */
  key: string;
  typeId: string;
  /** True when picking this option means the source reads the inverse label. */
  isReversed: boolean;
  label: TaskRelationshipLabel;
}

const LEGACY_INVERSE_LABELS: ReadonlySet<string> = new Set(['blocked by', 'caused by']);

export const getTaskRelationshipLabel = (
  type: TaskRelationshipType,
  isReversed: boolean,
): TaskRelationshipLabel => {
  const field = isReversed && type.inverseLabel ? 'inverseLabel' : 'forwardLabel';
  const label = type[field] ?? type.forwardLabel;
  // Only the unchanged built-in labels are translated.
  if (
    type.id !== BLOCKING_TASK_RELATIONSHIP_TYPE_ID ||
    label !== BLOCKING_TASK_RELATIONSHIP_TYPE[field]
  ) {
    return { text: label };
  }
  return {
    key:
      field === 'inverseLabel'
        ? T.F.TASK.RELATED_TASKS.TYPE_BLOCKED_BY
        : T.F.TASK.RELATED_TASKS.TYPE_BLOCKS,
  };
};

export const buildTaskRelationshipPickerOptions = (
  types: readonly TaskRelationshipType[],
  { isIncludeBlocking = true }: { isIncludeBlocking?: boolean } = {},
): TaskRelationshipPickerOption[] =>
  types
    .filter((type) => isIncludeBlocking || type.id !== BLOCKING_TASK_RELATIONSHIP_TYPE_ID)
    .sort(compareTaskRelationshipTypes)
    .flatMap((type) =>
      (type.inverseLabel ? [false, true] : [false]).map((isReversed) => ({
        key: `${type.id}:${isReversed ? 'r' : 'f'}`,
        typeId: type.id,
        isReversed,
        label: getTaskRelationshipLabel(type, isReversed),
      })),
    );

// Directed links read the opposite way at the endpoint without the stored copy.
const readsInverse = (
  viewerHoldsCopy: boolean,
  relationship: TaskRelationship,
  isDirected: boolean,
): boolean => isDirected && (relationship.reversed === true) === viewerHoldsCopy;

/** A fact as one endpoint reads it: the vocabulary id to compare and the reading. */
export interface TaskRelationshipFact {
  /** A merged type resolves to its group's winner id, so this is what compares. */
  typeId: string;
  isReversed: boolean;
}

/**
 * The fact one stored relationship describes, as read by the endpoint holding
 * the copy (`viewerHoldsCopy`): `undefined` for an unknown type id (deleted
 * type, or a type from a newer client), which callers hide instead of
 * displaying. This is the single resolution point for "which endpoint holds
 * which reading of a stored fact" — display rows, removal filters and picker
 * exclusion all read through it.
 */
export const getStoredFactReading = (
  relationship: TaskRelationship,
  types: TaskRelationshipTypeLookup,
  viewerHoldsCopy: boolean,
): TaskRelationshipFact | undefined => {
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
 * are skipped without changing the stored relationships. `onPair` receives
 * (viewerTaskId, relatedTask, relationship, viewerHoldsCopy) positionally, so
 * scanning allocates nothing per pair.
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
  types: TaskRelationshipTypeLookup,
  onlyTaskId?: string,
): Map<string, RelatedTask[]> => {
  const rows = new Map<string, RelatedTask[]>();
  const seen = new Map<string, Set<string>>();
  forEachStoredRelationshipPair(taskState, (viewer, task, relationship, holdsCopy) => {
    if (onlyTaskId !== undefined && viewer !== onlyTaskId) return;
    const type = types[relationship.typeId];
    if (!type || viewer === task.id) return;

    // Merged types use the winner id. The viewer's own copies win ties.
    const isReversed = readsInverse(holdsCopy, relationship, !!type.inverseLabel);
    const key = taskRelationshipDedupeKey(task.id, type.id, isReversed);
    const keys = seen.get(viewer) ?? new Set<string>();
    if (keys.has(key)) return;
    keys.add(key);
    seen.set(viewer, keys);
    const related = rows.get(viewer) ?? [];
    related.push({
      task,
      typeId: type.id,
      isReversed,
      label: getTaskRelationshipLabel(type, isReversed),
    });
    rows.set(viewer, related);
  });
  return rows;
};

type TaskRelationshipEndpoint = Pick<Task, 'id'> & {
  parentId?: string;
  subTaskIds?: readonly string[];
};

/** Two stored relationships describe the same fact for the same holder. */
export const isSameRelationship = (a: TaskRelationship, b: TaskRelationship): boolean =>
  a.targetTaskId === b.targetTaskId &&
  a.typeId === b.typeId &&
  !!a.reversed === !!b.reversed;

/** The dedupe key identifying one displayed relationship for a task. */
export const taskRelationshipDedupeKey = (
  relatedTaskId: string,
  typeId: string,
  isReversed: boolean,
): string => `${relatedTaskId}\n${typeId}\n${isReversed ? 'r' : 'f'}`;

/**
 * Returns the single stored representation for a relationship read from
 * `sourceTaskId` (`sourceReadsInverse` is the source's reading). IDs use
 * JavaScript's deterministic code-unit ordering, and `reversed` is stored
 * relative to that holder. Symmetric types never store a direction.
 */
export const getCanonicalTaskRelationship = (
  sourceTaskId: string,
  targetTaskId: string,
  type: TaskRelationshipType,
  sourceReadsInverse: boolean,
): { holderTaskId: string; relationship: TaskRelationship } => {
  const isDirected = !!type.inverseLabel;
  const sourceIsHolder = sourceTaskId < targetTaskId;
  const holderReadsInverse =
    isDirected && (sourceIsHolder ? sourceReadsInverse : !sourceReadsInverse);

  const relationship: TaskRelationship = {
    targetTaskId: sourceIsHolder ? targetTaskId : sourceTaskId,
    typeId: type.id,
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
 * the created task's add op — one op, one entity. IDs are opaque; only their
 * deterministic code-unit ordering matters.
 */
export const createRelatedTaskId = (sourceTaskId: string): string => {
  let id = nanoid();
  while (id >= sourceTaskId) {
    id = nanoid();
  }
  return id;
};

/**
 * The pre-type-id stored shape. It keeps the relationship type as one of the
 * five label literals, interpreted from the holder's perspective.
 */
interface LegacyTaskRelationship {
  targetTaskId: string;
  type: string;
}

type StoredTaskRelationshipInput = TaskRelationship | LegacyTaskRelationship;

const toStoredRelationship = ({
  targetTaskId,
  typeId,
  reversed,
}: {
  targetTaskId: string;
  typeId: string;
  reversed: boolean;
}): TaskRelationship => {
  const relationship: TaskRelationship = { targetTaskId, typeId };
  if (reversed) {
    relationship.reversed = true;
  }
  return relationship;
};

/**
 * Reads a stored relationship into the current shape once, at the ingest
 * boundary. Older ops (and local data from pre-release builds) still carry a
 * label literal in `type`; relationships are unreleased, so this is the only
 * place that has to know that shape.
 */
export const normalizeTaskRelationship = (
  relationship: StoredTaskRelationshipInput,
): TaskRelationship | null => {
  const targetTaskId = relationship.targetTaskId;
  if (typeof targetTaskId !== 'string' || !targetTaskId) return null;

  if ('typeId' in relationship) {
    if (typeof relationship.typeId !== 'string' || !relationship.typeId) return null;
    return toStoredRelationship({
      targetTaskId,
      typeId: relationship.typeId,
      reversed: relationship.reversed === true,
    });
  }

  if (typeof relationship.type !== 'string') return null;
  const legacyLabel = relationship.type as LegacyTaskRelationshipLabel;
  const typeId = LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL[legacyLabel];
  if (!typeId) return null;
  return toStoredRelationship({
    targetTaskId,
    typeId,
    reversed: LEGACY_INVERSE_LABELS.has(legacyLabel),
  });
};

/**
 * Returns the relationships to store on `source`, given the ones stored now and
 * the requested list. Entries already stored are kept without re-checking, so
 * saving an unrelated change never drops a link. New entries must describe a
 * fact this end is allowed to hold: a relationship lives on the endpoint with
 * the lower id, so the other end's request is dropped. Duplicates are dropped.
 *
 * Admission deliberately reads only `source` and the requested list: consulting
 * other tasks (or the type entity) would make replay order matter.
 */
export const sanitizeTaskRelationships = ({
  source,
  stored,
  requested,
}: {
  source: TaskRelationshipEndpoint;
  stored: readonly StoredTaskRelationshipInput[];
  requested: readonly StoredTaskRelationshipInput[];
}): TaskRelationship[] => {
  const accepted: TaskRelationship[] = [];
  const storedRelationships = stored
    .map(normalizeTaskRelationship)
    .filter((relationship): relationship is TaskRelationship => !!relationship);

  requested.forEach((requestedRelationship) => {
    const candidate = normalizeTaskRelationship(requestedRelationship);
    if (!candidate) return;
    if (candidate.targetTaskId === source.id) return;
    if (accepted.some((relationship) => isSameRelationship(relationship, candidate))) {
      return;
    }

    const wasStored = storedRelationships.some((relationship) =>
      isSameRelationship(relationship, candidate),
    );
    if (wasStored) {
      accepted.push(candidate);
      return;
    }

    // The fact belongs on the lower-id endpoint; anything else is the other
    // endpoint's copy and must not be mirrored here.
    if (source.id > candidate.targetTaskId) return;
    accepted.push(candidate);
  });

  return accepted;
};

/**
 * IDs the picker excludes for a new pick: targets already linked with the same
 * fact (same type and direction), read from both ends. Stored copies resolve
 * through `types`, so a relationship created before its type was merged into a
 * label-collision winner still excludes the pick. Parent/subtask targets are
 * excluded as well, because relationships involving a subtask are hidden from
 * display. This is a picker/UX rule only; replay admission must stay
 * hierarchy-independent.
 */
export const getUnlinkableTaskIds = ({
  source,
  type,
  isReversed,
  candidates,
  types,
}: {
  source: TaskRelationshipEndpoint & { relationships?: readonly TaskRelationship[] };
  type: TaskRelationshipType;
  isReversed: boolean;
  candidates: readonly (TaskRelationshipEndpoint & {
    relationships?: readonly TaskRelationship[];
  })[];
  types: TaskRelationshipTypeLookup;
}): string[] => {
  return candidates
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
};

/**
 * Related tasks of `taskId`, merging relationships stored on the task with those
 * stored on other live tasks that point at it. Targets outside the task state
 * and relationships whose type id no longer exists are skipped without changing
 * their stored relationships.
 */
export const getRelatedTasks = (
  taskState: TaskState,
  types: TaskRelationshipTypeLookup,
  taskId: string,
): RelatedTask[] => {
  const source = taskState.entities[taskId];
  if (!source || source.parentId) return [];

  return getRelatedTasksByTaskId(taskState, types, taskId).get(taskId) ?? [];
};

/** The only type the blocking rule reads, as the relationship scan takes it. */
const BLOCKING_TYPE_LOOKUP: TaskRelationshipTypeLookup = {
  [BLOCKING_TASK_RELATIONSHIP_TYPE_ID]: BLOCKING_TASK_RELATIONSHIP_TYPE,
};

/** A single completion uses the same direction and deduplication rules as a batch. */
export const getBlockingTasks = (taskState: TaskState, taskId: string): Task[] => {
  const source = taskState.entities[taskId];
  return source && !source.parentId ? getBlockingTasksForMany(taskState, [taskId]) : [];
};

/**
 * Collect open blockers once in scan order. A batch never warns about its
 * own members, even if they block one another.
 */
export const getBlockingTasksForMany = (
  taskState: TaskState,
  taskIds: readonly string[],
): Task[] => {
  const requestedIds = new Set(taskIds);
  const blockersById = new Map<string, Task>();
  forEachStoredRelationshipPair(
    taskState,
    (viewerTaskId, relatedTask, relationship, viewerHoldsCopy) => {
      if (!requestedIds.has(viewerTaskId)) return;
      const fact = getStoredFactReading(
        relationship,
        BLOCKING_TYPE_LOOKUP,
        viewerHoldsCopy,
      );
      if (
        !fact ||
        fact.typeId !== BLOCKING_TASK_RELATIONSHIP_TYPE_ID ||
        !fact.isReversed ||
        relatedTask.isDone ||
        requestedIds.has(relatedTask.id) ||
        blockersById.has(relatedTask.id)
      ) {
        return;
      }
      blockersById.set(relatedTask.id, relatedTask);
    },
  );
  return [...blockersById.values()];
};

/**
 * The one enablement predicate for the blocking rule: related tasks on, and
 * the `blocked by` switch not off. Lives beside `getBlockingTasks` — the rule
 * it gates — so the service and the auto-complete effect share one source and
 * neither has to import an `@Injectable` service module.
 */
export const isTaskBlockingEnabled = (
  features: AppFeaturesConfig | undefined | null,
): boolean =>
  features?.isRelatedTasksEnabled === true &&
  features?.isBlockedByRelationshipsEnabled !== false;
