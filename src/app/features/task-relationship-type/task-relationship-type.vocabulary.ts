import { TaskRelationshipType } from './task-relationship-type.model';
import { BLOCKING_TASK_RELATIONSHIP_TYPE } from './task-relationship-type.const';
import {
  compareTaskRelationshipTypeId,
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

/**
 * Orders records for winner selection. `createdAt` is part of the definition
 * payload and survives the LWW path unchanged, so every replica holds the same
 * value per id. `modified` cannot be used: the LWW reducer re-stamps it with the
 * local application time on each device, which would let two devices pick
 * different winners for one label group. The id tie-break is the shared
 * code-unit comparison (`compareTaskRelationshipTypeId`), so it is identical
 * everywhere too.
 */
const compareTypeIdentity = (a: TaskRelationshipType, b: TaskRelationshipType): number =>
  (a.createdAt ?? 0) - (b.createdAt ?? 0) || compareTaskRelationshipTypeId(a, b);

export const buildTaskRelationshipTypeVocabulary = (
  storedTypes: readonly TaskRelationshipType[],
): TaskRelationshipTypeVocabulary => {
  // The built-in kind is not a user record and never joins a collision group.
  const types = storedTypes.filter(
    (type) => type.id !== BLOCKING_TASK_RELATIONSHIP_TYPE.id,
  );
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) {
      const next = parent.get(root);
      if (!next) break;
      root = next;
    }
    // Path compression keeps repeated lookups cheap for long collision chains.
    let current = id;
    while (current !== root) {
      const next = parent.get(current);
      if (!next) break;
      parent.set(current, root);
      current = next;
    }
    return root;
  };
  const union = (a: string, b: string): void => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent.set(rootB, rootA);
  };

  for (const type of types) parent.set(type.id, type.id);

  const idsByLabel = new Map<string, string[]>();
  for (const type of types) {
    for (const label of [type.forwardLabel, type.inverseLabel]) {
      if (label === undefined) continue;
      const normalized = normalizeTaskRelationshipTypeLabel(label);
      if (!normalized) continue;
      const ids = idsByLabel.get(normalized);
      if (ids) {
        ids.push(type.id);
      } else {
        idsByLabel.set(normalized, [type.id]);
      }
    }
  }

  for (const ids of idsByLabel.values()) {
    for (let index = 1; index < ids.length; index++) {
      union(ids[0], ids[index]);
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
    const winner = members.reduce((best, candidate) =>
      compareTypeIdentity(candidate, best) > 0 ? candidate : best,
    );
    const ids = members.map((member) => member.id);
    winners.push(winner);
    for (const member of members) {
      typeByTypeId[member.id] = winner;
      winnerIdByTypeId.set(member.id, winner.id);
      idsByGroupId.set(member.id, ids);
    }
  }

  return {
    types: [BLOCKING_TASK_RELATIONSHIP_TYPE, ...sortTaskRelationshipTypes(winners)],
    typeByTypeId: {
      ...typeByTypeId,
      [BLOCKING_TASK_RELATIONSHIP_TYPE.id]: BLOCKING_TASK_RELATIONSHIP_TYPE,
    },
    winnerIdByTypeId: new Map([
      ...winnerIdByTypeId,
      [BLOCKING_TASK_RELATIONSHIP_TYPE.id, BLOCKING_TASK_RELATIONSHIP_TYPE.id],
    ]),
    idsByGroupId: new Map([
      ...idsByGroupId,
      [BLOCKING_TASK_RELATIONSHIP_TYPE.id, [BLOCKING_TASK_RELATIONSHIP_TYPE.id]],
    ]),
  };
};
