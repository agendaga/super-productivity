import { urlAlphabet } from 'nanoid';
import { SUPER_SYNC_MAX_ENTITY_ID_LENGTH } from '@sp/shared-schema';
import { Task, TaskRelationship, TaskRelationshipType, TaskState } from './task.model';
import { T } from '../../t.const';
import {
  DEPS_STORE_KEY_PREFIX,
  TASK_DEPENDENCIES_ENTITY_ID_PREFIX,
} from '../../plugins/util/task-dependencies-data.util';
import { MAX_PLUGIN_PERSISTENCE_KEY_LENGTH } from '../../plugins/util/plugin-persistence-key.util';
import { MAX_TASK_ID_LENGTH } from '../../../../electron/shared-with-frontend/open-task-url';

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

/**
 * The longest ID `createRelatedTaskId` may construct. A related task's ID has
 * to keep working everywhere a task ID is used, and three budgets apply:
 *
 * - Desktop "Copy task link": the Electron open-task URL guard
 *   (`MAX_TASK_ID_LENGTH` in electron/shared-with-frontend/open-task-url.ts,
 *   enforced by `normalizeOpenTaskId` in both the protocol handler and the
 *   renderer's IPC payload check) accepts ids of at most 200 characters. A
 *   longer ID is copied as a link that reports success but silently fails to
 *   open.
 * - The SuperSync server rejects any entity id longer than
 *   `SUPER_SYNC_MAX_ENTITY_ID_LENGTH` (255) on the wire with
 *   `INVALID_ENTITY_ID`. The bundled Task Dependencies plugin stores one
 *   record per blocked task at entity id `task-dependencies:deps:<taskId>`,
 *   so a task ID that becomes a record's entity id shares that 255-char
 *   budget with the record's 23-char prefix (232 for the task ID).
 * - The plugin passes `deps:<taskId>` as its persistence key, and the host
 *   rejects persistence keys longer than `MAX_PLUGIN_PERSISTENCE_KEY_LENGTH`
 *   (256) — `deps:` (5 chars) leaves 251 for the task ID.
 *
 * The smallest budget (200, the desktop task-link limit) is the one that
 * applies; without it, a chain of create-and-links grows its IDs until a
 * minted ID is rejected by the desktop link guard, the sync server, or the
 * plugin's write throws.
 */
const DESKTOP_OPEN_TASK_URL_ID_BUDGET = MAX_TASK_ID_LENGTH;
const SYNC_WIRE_ID_BUDGET =
  SUPER_SYNC_MAX_ENTITY_ID_LENGTH - TASK_DEPENDENCIES_ENTITY_ID_PREFIX.length;
const PLUGIN_PERSISTENCE_KEY_ID_BUDGET =
  MAX_PLUGIN_PERSISTENCE_KEY_LENGTH - DEPS_STORE_KEY_PREFIX.length;

export const MAX_RELATED_TASK_ID_LENGTH = Math.min(
  DESKTOP_OPEN_TASK_URL_ID_BUDGET,
  SYNC_WIRE_ID_BUDGET,
  PLUGIN_PERSISTENCE_KEY_ID_BUDGET,
);

/** The budget name for the throw message: which limit actually binds. */
const bindingBudgetName = (): string => {
  if (MAX_RELATED_TASK_ID_LENGTH === DESKTOP_OPEN_TASK_URL_ID_BUDGET) {
    return 'desktop task-link';
  }
  if (MAX_RELATED_TASK_ID_LENGTH === SYNC_WIRE_ID_BUDGET) {
    return 'sync wire';
  }
  return 'plugin persistence-key';
};

/** The Nano-alphabet characters sorting strictly below `ch` by code unit. */
const nanoCharsBelow = (ch: string): readonly string[] => {
  let count = 0;
  while (count < NANO_CHARS.length && NANO_CHARS[count] < ch) count++;
  return NANO_CHARS.slice(0, count);
};

/**
 * True when `ch` is a character `String.prototype.trim` removes (the Unicode
 * WhiteSpace and LineTerminator sets: tab, LF, VT, FF, CR, space, NBSP \u00A0,
 * U+1680, U+2000–U+200A, LS/PS \u2028/\u2029, U+202F, U+205F, U+3000 and the
 * BOM \uFEFF). A single character trims to the empty string exactly when it
 * belongs to one of those sets, so this mirrors — character for character —
 * what `normalizeOpenTaskId` (the desktop task-link guard) strips from the
 * decoded id before navigation.
 */
const isTrimmableByTrim = (ch: string): boolean => ch.trim() === '';

/**
 * True when `value` contains no unpaired surrogate (well-formed UTF-16).
 * `encodeURIComponent` throws `URIError` on such strings, so a task ID that
 * is not well-formed is a dead desktop task link.
 */
const isWellFormedUtf16 = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xdc00 && unit <= 0xdfff) return false; // unpaired low surrogate
    if (unit >= 0xd800 && unit <= 0xdbff) {
      // High surrogate: well-formed only when the next unit is its low half.
      if (!(value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff)) {
        return false;
      }
      i++; // the pair was consumed whole
    }
  }
  return true;
};

/**
 * The positions where cutting `source` keeps the kept prefix well-formed
 * UTF-16, precomputed once per call by walking code points
 * (`String.prototype.codePointAt`): a cut at `index` keeps
 * `source.slice(0, index)` and rewrites everything after it into
 * Nano-alphabet ASCII, so the constructed ID can dangle a surrogate only
 * through the kept prefix. A cut between the halves of a surrogate pair would
 * leave the prefix ending on an unpaired high surrogate — on which
 * `encodeURIComponent` (buildOpenTaskUrl) throws — so those positions are not
 * cut boundaries here. A source that already contains a lone surrogate is
 * truncated at it: cuts up to its position keep it out of the prefix, and
 * every later cut would strand it inside the prefix.
 */
const wellFormedCutPositions = (source: string): Set<number> => {
  const cuts = new Set<number>([0]);
  let index = 0;
  while (index < source.length) {
    const codePoint = source.codePointAt(index)!;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
      // Lone surrogate: a full pair is reported as one value above 0xffff, so
      // a value inside the surrogate range is unpaired. Cutting here drops it
      // from the kept prefix; every later cut would strand it.
      cuts.add(index);
      return cuts;
    }
    index += codePoint > 0xffff ? 2 : 1;
    cuts.add(index);
  }
  return cuts;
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
 * (see there). The suffix LENGTH is drawn uniformly between that minimum and
 * what the length cap still allows, which adds entropy while keeping every
 * constructed ID within `MAX_RELATED_TASK_ID_LENGTH`. Only positions that
 * leave room for the minimum suffix within that cap are eligible — the cap
 * exists because a related task's ID must stay usable in the desktop
 * task-link URL, on the SuperSync wire and inside the plugin's record keys
 * (see MAX_RELATED_TASK_ID_LENGTH) — and only cuts on a code-point boundary
 * that keep the kept prefix free of lone surrogates (see
 * wellFormedCutPositions): a cut inside a surrogate pair would leave the ID
 * malformed UTF-16, on which the desktop link's `encodeURIComponent` throws —
 * and only cuts whose ID survives `normalizeOpenTaskId` unchanged: the guard
 * trims the decoded id before navigation, so for a source whose FIRST
 * character is trimmable whitespace only the cut at position 0 (which
 * replaces that character with a Nano-alphabet character, never trimmable)
 * produces an ID the copied link opens as itself; every other cut keeps
 * `source[0]` and would normalize to a different task (or none). The first differing
 * position is the moved-down one, so the result is strictly below the source.
 * The random position, character and suffix make it freshly random per call — independent sessions mint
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
 * decrementable — for a real Nano source that is always the case. The loud
 * throw fires when NO position both admits a lower character and leaves room
 * for the minimum suffix within `MAX_RELATED_TASK_ID_LENGTH` — a cut that
 * would leave the ID malformed UTF-16 is not a position in this sense (see
 * wellFormedCutPositions), and — for a whitespace-leading source — neither is
 * any cut past position 0 (open-safety, see the body), which leaves position
 * 0 as that source's only candidate. The throw fires when no candidate
 * remains; the error names the specific cause, most specific first: the
 * source begins with a character
 * `normalizeOpenTaskId` trims away AND no Nano-alphabet character sorts below
 * it (every prefix-keeping ID would open as a different task, while the
 * position-0 cut has nothing lower to replace the character with — the id
 * cannot be beaten below while staying open-safe); the source is the
 * lexicographically minimal possible ID (every position already holds the
 * alphabet's lowest character in code-unit order); or the source is minimal
 * up to the cap — its first `MAX_RELATED_TASK_ID_LENGTH - MIN_SUFFIX_CHARS`
 * positions all hold the alphabet's lowest character, so every decrementable
 * position would push the constructed ID past the length limit. In all cases
 * no lower open-safe ID exists within the limit, no task is created, and the
 * error is loud and actionable instead of a silently missing task or an ID
 * the desktop link guard, the sync server or the plugin host would reject.
 * `random` is a test seam for the collision specs.
 */
export const createRelatedTaskId = (
  sourceTaskId: string,
  existingTaskIds: ReadonlySet<string> | readonly string[],
  random: (maxExclusive: number) => number = randomIntBelow,
): string => {
  const usedIds =
    existingTaskIds instanceof Set ? existingTaskIds : new Set(existingTaskIds);

  // Open-safety: `normalizeOpenTaskId` (the desktop task-link guard, enforced
  // by both the protocol handler and the renderer's IPC payload check) trims
  // the decoded id before navigation. For every cut past position 0 the
  // constructed ID's first character is `source[0]` — when that is trimmable,
  // the copied link normalizes to a DIFFERENT task (or none). Only the cut at
  // position 0, which replaces `source[0]` with a Nano-alphabet character
  // (never trimmable), can be open-safe for a whitespace-leading source — and
  // it is always well-formed: it drops `source[0]` whole, leading surrogate
  // pair or lone surrogate included (see wellFormedCutPositions, which always
  // admits position 0).
  const lead = sourceTaskId[0];
  const leadIsTrimmable = lead !== undefined && isTrimmableByTrim(lead);

  const decrementablePositions: { index: number; below: readonly string[] }[] = [];
  // Only cuts that keep the ID well-formed UTF-16 are eligible (see
  // wellFormedCutPositions): a cut between the halves of a surrogate pair
  // would leave the kept prefix ending on an unpaired high surrogate, and
  // `buildOpenTaskUrl`'s `encodeURIComponent` would throw on the copied link.
  const validCuts = wellFormedCutPositions(sourceTaskId);
  for (let index = 0; index < sourceTaskId.length; index++) {
    if (!validCuts.has(index)) continue;
    // Open-safety (see above): for a whitespace-leading source only the cut
    // at position 0 produces an ID `normalizeOpenTaskId` leaves unchanged.
    if (leadIsTrimmable && index > 0) continue;
    const below = nanoCharsBelow(sourceTaskId[index]);
    if (
      below.length > 0 &&
      // Keep the whole construction within the length limit: the minimum
      // suffix must still fit after this position (see MAX_RELATED_TASK_ID_LENGTH).
      index + 1 + MIN_SUFFIX_CHARS <= MAX_RELATED_TASK_ID_LENGTH
    ) {
      decrementablePositions.push({ index, below });
    }
  }
  if (decrementablePositions.length === 0) {
    // Order the reasons most specific first: the whitespace lead is a distinct
    // cause (the id cannot be beaten below while staying open-safe) and must
    // name itself even when the source is also otherwise minimal, which on
    // its own would read as one of the two length-limited cases below.
    if (
      lead !== undefined &&
      isTrimmableByTrim(lead) &&
      nanoCharsBelow(lead).length === 0
    ) {
      throw new Error(
        `createRelatedTaskId: "${sourceTaskId}" starts with a character the ` +
          `desktop task-link guard (normalizeOpenTaskId) trims away, and no ` +
          `Nano-alphabet character sorts below it: an ID keeping any prefix ` +
          `of the source would begin with that character and normalize to a ` +
          `different task (or none), while the only open-safe cut (position ` +
          `0, replacing the character with a lower one) has nothing lower to ` +
          `replace it with — the id cannot be beaten below while staying ` +
          `open-safe; no task was created.`,
      );
    }
    throw new Error(
      `createRelatedTaskId: "${sourceTaskId}" admits no lower task ID within ` +
        `the ${MAX_RELATED_TASK_ID_LENGTH}-character limit set by the ` +
        `${bindingBudgetName()} budget: every position that ` +
        `could move down within the Nano alphabet would leave no room for the ` +
        `minimum random suffix (or is already at the alphabet's lowest ` +
        `character), so any lower ID would exceed the limit and be rejected ` +
        `by the desktop task-link guard, the sync wire or the plugin's ` +
        `persistence key; no task was created.`,
    );
  }

  for (let attempt = 0; attempt < 100; attempt++) {
    const { index, below } =
      decrementablePositions[random(decrementablePositions.length)];
    let candidate = sourceTaskId.slice(0, index) + below[random(below.length)];
    const maxSuffixLength = MAX_RELATED_TASK_ID_LENGTH - index - 1;
    const suffixLength =
      MIN_SUFFIX_CHARS + random(maxSuffixLength - MIN_SUFFIX_CHARS + 1);
    for (let i = 0; i < suffixLength; i++) {
      candidate += NANO_CHARS[random(NANO_CHARS.length)];
    }
    // Belt and braces: the eligibility rule already guarantees a well-formed
    // candidate — the kept prefix ends on a code-point boundary and contains
    // no lone surrogate, the moved-down character and the suffix are
    // Nano-alphabet ASCII — but the guarantee is what keeps the desktop task
    // link's `encodeURIComponent` from throwing, so it is asserted instead of
    // trusted. Do not replace this with a try/catch around encodeURIComponent:
    // this fires before any ID leaves the generator.
    if (!isWellFormedUtf16(candidate)) {
      throw new Error(
        `createRelatedTaskId: constructed the malformed UTF-16 ID "${candidate}" ` +
          `below "${sourceTaskId}"; no task was created.`,
      );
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
