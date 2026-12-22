import { AppFeaturesConfig } from '../config/global-config.model';
import { nanoid } from 'nanoid';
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
 * The translation key for a relationship type's label, read from the viewing
 * task's perspective.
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
      if (link.type !== BLOCKING_TASK_RELATIONSHIP_TYPE && link.type !== 'blocked by')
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
 * the `blocked by` switch not off. Lives beside `getBlockingTasks` — the rule
 * it gates — so the service and the auto-complete effect share one source and
 * neither has to import an `@Injectable` service module.
 */
export const isTaskBlockingEnabled = (
  features: AppFeaturesConfig | undefined | null,
): boolean =>
  features?.isRelatedTasksEnabled === true &&
  features?.isBlockedByRelationshipsEnabled !== false;
