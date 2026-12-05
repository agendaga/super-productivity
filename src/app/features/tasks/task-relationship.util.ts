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

/**
 * The translation keys of the built-in blocking labels. User types, including
 * the legacy defaults a pre-release build seeded, render their stored label
 * verbatim: only a label the app still owns is translated.
 */
const DEFAULT_LABEL_KEYS: Readonly<
  Record<string, { forward: string; inverse?: string }>
> = {
  [BLOCKING_TASK_RELATIONSHIP_TYPE_ID]: {
    forward: T.F.TASK.RELATED_TASKS.TYPE_BLOCKS,
    inverse: T.F.TASK.RELATED_TASKS.TYPE_BLOCKED_BY,
  },
};

const LEGACY_INVERSE_LABELS: ReadonlySet<string> = new Set(['blocked by', 'caused by']);

export const getTaskRelationshipLabel = (
  type: TaskRelationshipType,
  isReversed: boolean,
): TaskRelationshipLabel => {
  const isInverse = isReversed && !!type.inverseLabel;
  const label = isInverse ? (type.inverseLabel as string) : type.forwardLabel;

  const keys = DEFAULT_LABEL_KEYS[type.id];
  const key = isInverse ? keys?.inverse : keys?.forward;
  // `DEFAULT_LABEL_KEYS` only holds the built-in kind, so its owned labels are
  // the seeded defaults to compare against: translate while unedited, render
  // verbatim once renamed.
  const defaultLabel = isInverse
    ? BLOCKING_TASK_RELATIONSHIP_TYPE.inverseLabel
    : BLOCKING_TASK_RELATIONSHIP_TYPE.forwardLabel;
  if (key && defaultLabel === label) {
    return { key };
  }
  return { text: label };
};

export const buildTaskRelationshipPickerOptions = (
  types: readonly TaskRelationshipType[],
  { isIncludeBlocking = true }: { isIncludeBlocking?: boolean } = {},
): TaskRelationshipPickerOption[] =>
  types
    .filter((type) => isIncludeBlocking || type.id !== BLOCKING_TASK_RELATIONSHIP_TYPE_ID)
    .sort(compareTaskRelationshipTypes)
    .flatMap((type) => {
      const forward: TaskRelationshipPickerOption = {
        key: `${type.id}:f`,
        typeId: type.id,
        isReversed: false,
        label: getTaskRelationshipLabel(type, false),
      };
      if (!type.inverseLabel) return [forward];
      return [
        forward,
        {
          key: `${type.id}:r`,
          typeId: type.id,
          isReversed: true,
          label: getTaskRelationshipLabel(type, true),
        },
      ];
    });

/** Whether the task holding `relationship` reads the type's inverse label. */
export const getHolderRelationshipReading = (
  relationship: TaskRelationship,
  isDirected: boolean,
): boolean => isDirected && relationship.reversed === true;

/** Flips a reading for the other endpoint; a symmetric type has only one. */
export const getOtherEndpointReading = (
  isDirected: boolean,
  isReversed: boolean,
): boolean => (isDirected ? !isReversed : false);

/**
 * Whether a relationship reads the type's inverse label from `viewer`.
 * `reversed` is stored relative to the task holding the copy, so the endpoint
 * reading the same copy gets the opposite reading.
 */
const readsInverse = (
  viewerHoldsCopy: boolean,
  relationship: TaskRelationship,
  isDirected: boolean,
): boolean => {
  const holderReading = getHolderRelationshipReading(relationship, isDirected);
  return viewerHoldsCopy
    ? holderReading
    : getOtherEndpointReading(isDirected, holderReading);
};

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
 * Resolves one scanned endpoint pair into a `RelatedTask`, applying the
 * display rules both related-task views share. Unknown type ids (deleted type,
 * or a type from a newer client) are not displayed, but the stored
 * relationship is kept. A merged type resolves to its group's winner, so
 * `type.id` is the vocabulary id to show and dedupe. Duplicates collapse by
 * `taskRelationshipDedupeKey` against `seen`, which tracks the keys already
 * shown to the viewer, so the first scan pass to produce a key wins. Returns
 * `undefined` when the pair is not displayed.
 */
const toRelatedTask = (
  viewerTaskId: string,
  relatedTask: Task,
  relationship: TaskRelationship,
  viewerHoldsCopy: boolean,
  types: TaskRelationshipTypeLookup,
  seen: Set<string>,
): RelatedTask | undefined => {
  if (viewerTaskId === relatedTask.id) return undefined;
  const type = types[relationship.typeId];
  if (!type) return undefined;
  const isReversed = readsInverse(viewerHoldsCopy, relationship, !!type.inverseLabel);
  const key = taskRelationshipDedupeKey(relatedTask.id, type.id, isReversed);
  if (seen.has(key)) return undefined;
  seen.add(key);
  return {
    task: relatedTask,
    typeId: type.id,
    isReversed,
    label: getTaskRelationshipLabel(type, isReversed),
  };
};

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
): Map<string, RelatedTask[]> => {
  const relatedTasksByTaskId = new Map<string, RelatedTask[]>();
  const seenByTaskId = new Map<string, Set<string>>();

  forEachStoredRelationshipPair(
    taskState,
    (viewerTaskId, relatedTask, relationship, viewerHoldsCopy) => {
      let seen = seenByTaskId.get(viewerTaskId);
      if (!seen) {
        seen = new Set();
        seenByTaskId.set(viewerTaskId, seen);
      }
      const related = toRelatedTask(
        viewerTaskId,
        relatedTask,
        relationship,
        viewerHoldsCopy,
        types,
        seen,
      );
      if (!related) return;
      let relatedTasks = relatedTasksByTaskId.get(viewerTaskId);
      if (!relatedTasks) {
        relatedTasks = [];
        relatedTasksByTaskId.set(viewerTaskId, relatedTasks);
      }
      relatedTasks.push(related);
    },
  );

  return relatedTasksByTaskId;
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

  const result: RelatedTask[] = [];
  const seen = new Set<string>();
  forEachStoredRelationshipPair(
    taskState,
    (viewerTaskId, relatedTask, relationship, viewerHoldsCopy) => {
      // Only this task's own copies (pass one) and the copies other tasks hold
      // about it (pass two) are displayed; the rest of the scan is skipped
      // per pair, so no per-viewer container beyond `result` is built.
      if (viewerTaskId !== taskId) return;
      const related = toRelatedTask(
        viewerTaskId,
        relatedTask,
        relationship,
        viewerHoldsCopy,
        types,
        seen,
      );
      if (related) result.push(related);
    },
  );

  return result;
};

/** The only type the blocking rule reads, as the relationship scan takes it. */
const BLOCKING_TYPE_LOOKUP: TaskRelationshipTypeLookup = {
  [BLOCKING_TASK_RELATIONSHIP_TYPE_ID]: BLOCKING_TASK_RELATIONSHIP_TYPE,
};

/**
 * Open tasks that block `taskId`. A blocked-by reading is the inverse of the
 * built-in kind, so this reuses the same direction resolution as the panel:
 * a relationship stored on either endpoint produces the same answer, and only
 * the stored type id (never a label) decides what counts as blocking.
 *
 * The result is derived from task state on every call: nothing about being
 * blocked is persisted, so no op, conflict or replay path is involved. A
 * completed blocker does not block; "won't do" also sets `isDone`, so it stops
 * blocking too.
 */
export const getBlockingTasks = (taskState: TaskState, taskId: string): Task[] =>
  getRelatedTasks(taskState, BLOCKING_TYPE_LOOKUP, taskId)
    .filter(
      (related) =>
        related.typeId === BLOCKING_TASK_RELATIONSHIP_TYPE_ID &&
        related.isReversed &&
        !related.task.isDone,
    )
    .map((related) => related.task);

/**
 * The open tasks blocking any of `taskIds`, resolved in one pass over the
 * task state and merged: each blocker appears once, and a blocker that is
 * itself requested is left out — completing a blocker and its blocked task
 * together is one intent, so a batch must not warn about its own members.
 * A completion confirming many tasks at once reads through this instead of
 * looping `getBlockingTasks` per id, which rescanned all tasks each time.
 *
 * Direction resolution is the same single point the per-task read goes
 * through (`getStoredFactReading`, as `getRelatedTasks`/`toRelatedTask` use
 * it): a relationship stored on either endpoint gives the same answer, only
 * the stored type id decides what counts as blocking, a completed blocker
 * does not block, and subtask pairs never appear (the pair scan skips them).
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
        // A task blocking itself cannot exist, but mirror the display rule.
        relatedTask.id === viewerTaskId ||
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
