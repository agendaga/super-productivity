import { TaskRelationshipType } from './task-relationship-type.model';
import { BLOCKING_TASK_RELATIONSHIP_TYPE } from './task-relationship-type.const';
import {
  compareTaskRelationshipTypes,
  normalizeTaskRelationshipTypeLabel,
  sortTaskRelationshipTypes,
} from './task-relationship-type.util';

/**
 * The relationship vocabulary as it should be read: the built-in blocking kind
 * plus one winning definition per user label-collision group, derived purely
 * from the stored records. See ARCHITECTURE-DECISIONS.md Decision #12 for the
 * design.
 */
export interface TaskRelationshipTypeVocabulary {
  /** The built-in kind, then winning user definitions in picker order. */
  types: TaskRelationshipType[];
  /** Every stored type id to its winning definition. */
  typeByTypeId: Readonly<Record<string, TaskRelationshipType | undefined>>;
  /** Every stored type id to the winning id (identity for winners). */
  winnerIdByTypeId: ReadonlyMap<string, string>;
  /** Every stored id to all ids in its label-collision group. */
  idsByGroupId: ReadonlyMap<string, readonly string[]>;
}

export const buildTaskRelationshipTypeVocabulary = (
  storedTypes: readonly TaskRelationshipType[],
): TaskRelationshipTypeVocabulary => {
  // The built-in kind is not a user record and never joins a collision group.
  const types = storedTypes.filter(
    (type) => type.id !== BLOCKING_TASK_RELATIONSHIP_TYPE.id,
  );
  // Each normalized label needs only one representative. Link matching
  // records as we encounter them, including bridges across label groups.
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    // Halve the remaining path at each step, without recursive calls.
    let current = id;
    let next = parent.get(current);
    while (next !== undefined) {
      const ancestor = parent.get(next) ?? next;
      parent.set(current, ancestor);
      current = ancestor;
      next = parent.get(current);
    }
    return current;
  };
  const firstByLabel = new Map<string, string>();
  for (const type of types) {
    for (const label of [type.forwardLabel, type.inverseLabel]) {
      if (label === undefined) continue;
      const normalized = normalizeTaskRelationshipTypeLabel(label);
      if (!normalized) continue;
      const first = firstByLabel.get(normalized);
      if (first === undefined) {
        firstByLabel.set(normalized, type.id);
      } else {
        const root = find(type.id);
        const other = find(first);
        if (root !== other) parent.set(root, other);
      }
    }
  }

  const membersByRoot = new Map<string, TaskRelationshipType[]>();
  for (const type of types) {
    const root = find(type.id);
    const members = membersByRoot.get(root);
    if (members) {
      members.push(type);
    } else {
      membersByRoot.set(root, [type]);
    }
  }

  const typeByTypeId: Record<string, TaskRelationshipType | undefined> = {};
  const winnerIdByTypeId = new Map<string, string>();
  const idsByGroupId = new Map<string, readonly string[]>();
  const winners: TaskRelationshipType[] = [];

  for (const members of membersByRoot.values()) {
    // With the built-in excluded, picker order compares creation time then id.
    const winner = members.reduce((best, candidate) =>
      compareTaskRelationshipTypes(candidate, best) > 0 ? candidate : best,
    );
    const ids = members.map((member) => member.id);
    winners.push(winner);
    for (const member of members) {
      typeByTypeId[member.id] = winner;
      winnerIdByTypeId.set(member.id, winner.id);
      idsByGroupId.set(member.id, ids);
    }
  }

  const builtIn = BLOCKING_TASK_RELATIONSHIP_TYPE;
  typeByTypeId[builtIn.id] = builtIn;
  winnerIdByTypeId.set(builtIn.id, builtIn.id);
  idsByGroupId.set(builtIn.id, [builtIn.id]);
  return {
    types: [builtIn, ...sortTaskRelationshipTypes(winners)],
    typeByTypeId: { ...typeByTypeId },
    winnerIdByTypeId,
    idsByGroupId,
  };
};
