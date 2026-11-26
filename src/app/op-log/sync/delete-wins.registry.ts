import {
  ActionType,
  EntityType,
  extractActionPayload,
  Operation,
  OpType,
} from '../core/operation.types';
import { TAG_DELETE_WINS_MARKER } from '../../features/tag/store/tag.actions';
import { TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER } from '../../features/task-relationship-type/store/task-relationship-type.actions';

/**
 * The marker-based single-entity delete-wins cases — #11489 for tags, #17 for
 * relationship types — as one registry, so classification and marker stripping
 * are derived from one implementation (AGENTS.md sync rule 12: generic paths).
 * A marked single-entity delete wins over a concurrent edit of that entity,
 * like a marked project delete.
 *
 * Unlike projects there is no schema barrier: a released client ignores the
 * marker and resolves by timestamp exactly as before, which only leaves
 * today's membership divergence, never data loss (ARCHITECTURE-DECISIONS.md
 * #7). The marker is therefore the only discriminator. Bulk deletes
 * (`deleteTags` and friends) declare several ids and stay LWW: they are never
 * stamped, and the action type is checked as well. The relationship-type entry
 * exists because without it an offline rename could resurrect a vocabulary
 * entry the user removed, together with every relationship pointing at it.
 *
 * Classification alone does not decide the winner: the shared planner's
 * frontier guard (`hasFrontierDeleteWins` in @sp/sync-core) returns the entity
 * to timestamp LWW when a same-side op causally after the delete re-creates it
 * (a Create or an LWW Update). Projects are classified separately
 * (`isProjectDeleteWinsOperation` in `conflict-resolution.util.ts`): they are
 * the only case with a schema barrier, and they gate on `projectId` instead of
 * the entity `id`.
 */
interface DeleteWinsMarkerConfig {
  entityType: EntityType;
  actionType: ActionType;
  marker: string;
}

const DELETE_WINS_MARKER_CONFIGS: readonly DeleteWinsMarkerConfig[] = [
  {
    entityType: 'TAG',
    actionType: ActionType.TAG_DELETE,
    marker: TAG_DELETE_WINS_MARKER,
  },
  {
    entityType: 'TASK_RELATIONSHIP_TYPE',
    actionType: ActionType.RELATIONSHIP_TYPE_DELETE,
    marker: TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER,
  },
];

/**
 * Whether `operation` is a marked single-entity delete of a kind in the
 * registry above. This only classifies the op; whether it wins is decided by
 * the shared planner's frontier guard.
 */
export const isMarkerDeleteWinsOperation = (operation: Operation): boolean => {
  const config = DELETE_WINS_MARKER_CONFIGS.find(
    (entry) => entry.actionType === operation.actionType,
  );
  // Same hardening as the project classifier: a null/undefined payload must
  // not throw inside `extractActionPayload` and wedge the conflict pass.
  if (
    !config ||
    operation.opType !== OpType.Delete ||
    operation.entityType !== config.entityType ||
    !operation.payload
  ) {
    return false;
  }
  const actionPayload = extractActionPayload(operation.payload);
  // Gate on the AUTHENTICATED entity `id` matching the plaintext `entityId`
  // the conflict is grouped by, so a tampered delete retargeted onto another
  // entity falls back to timestamp LWW (GHSA-8pxh metadata-tampering class).
  return (
    actionPayload[config.marker] === true &&
    typeof actionPayload['id'] === 'string' &&
    operation.entityId === actionPayload['id']
  );
};

/**
 * Removes a delete-wins marker from an entity-shaped payload before the
 * payload is read as a recreated entity row (#11489, #17): a tag or
 * relationship-type delete's `{ id, <deleteWins> }` payload is read as the
 * entity, and the delete-wins marker is no entity field, so it must not
 * survive into a recreated row.
 */
export const stripDeleteWinsMarker = (
  entity: Record<string, unknown>,
  entityType: EntityType,
): Record<string, unknown> => {
  const config = DELETE_WINS_MARKER_CONFIGS.find(
    (entry) => entry.entityType === entityType,
  );
  if (config && config.marker in entity) {
    const copy = { ...entity };
    delete copy[config.marker];
    return copy;
  }
  return entity;
};
