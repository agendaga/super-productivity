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
 * Marker-based single-entity delete-wins as one registry (#11489, #17), so
 * classification and marker stripping share one implementation. See
 * ARCHITECTURE-DECISIONS.md Decision #12 for the design.
 */
interface DeleteWinsMarkerConfig {
  entityType: EntityType;
  actionType: ActionType;
  marker: string;
  /**
   * Payload fields that are not entity fields and must not survive into a
   * recreated row: a relationship-type delete rides its label-collision
   * siblings in `additionalIds` (`deleteTaskRelationshipType`), and the
   * recreate path reads the whole action payload as the entity.
   */
  nonEntityFields?: readonly string[];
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
    nonEntityFields: ['additionalIds'],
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
 * Removes delete-wins marker and other non-entity fields from an entity-shaped
 * payload before the payload is read as a recreated entity row (#11489, #17):
 * a tag or relationship-type delete's `{ id, <deleteWins> }` payload is read as
 * the entity, and neither the delete-wins marker nor the cascade-only fields
 * (a relationship type's `additionalIds`) are entity fields, so they must not
 * survive into a recreated row.
 */
export const stripDeleteWinsMarker = (
  entity: Record<string, unknown>,
  entityType: EntityType,
): Record<string, unknown> => {
  const config = DELETE_WINS_MARKER_CONFIGS.find(
    (entry) => entry.entityType === entityType,
  );
  if (!config) return entity;
  const foreignFields = [config.marker, ...(config.nonEntityFields ?? [])].filter(
    (field) => field in entity,
  );
  if (foreignFields.length === 0) return entity;
  const copy = { ...entity };
  for (const field of foreignFields) delete copy[field];
  return copy;
};
