import {
  isMarkerDeleteWinsOperation,
  stripDeleteWinsMarker,
} from './delete-wins.registry';
import { ActionType, Operation, OpType } from '../core/operation.types';
import { deleteTag, TAG_DELETE_WINS_MARKER } from '../../features/tag/store/tag.actions';
import {
  deleteTaskRelationshipType,
  TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER,
} from '../../features/task-relationship-type/store/task-relationship-type.actions';

/**
 * Unit pins for the shared delete-wins registry (#11489, #17): one classifier
 * and one marker-strip serve every marked single-entity delete, so the kinds
 * cannot drift apart. See ARCHITECTURE-DECISIONS.md Decision #12.
 */
describe('delete-wins registry', () => {
  const tagDelete = (
    overrides: Partial<Operation> = {},
    actionPayload?: unknown,
  ): Operation => ({
    id: 'op-1',
    clientId: 'clientA',
    actionType: ActionType.TAG_DELETE,
    opType: OpType.Delete,
    entityType: 'TAG',
    entityId: 'tag-1',
    payload: {
      actionPayload: actionPayload ?? { id: 'tag-1', [TAG_DELETE_WINS_MARKER]: true },
      entityChanges: [],
    },
    vectorClock: { clientA: 1 },
    timestamp: 1_000,
    schemaVersion: 1,
    ...overrides,
  });

  const typeDelete = (
    overrides: Partial<Operation> = {},
    actionPayload?: unknown,
  ): Operation => ({
    id: 'op-1',
    clientId: 'clientA',
    actionType: ActionType.RELATIONSHIP_TYPE_DELETE,
    opType: OpType.Delete,
    entityType: 'TASK_RELATIONSHIP_TYPE',
    entityId: 'type-a',
    payload: {
      actionPayload: actionPayload ?? {
        id: 'type-a',
        [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: true,
      },
      entityChanges: [],
    },
    vectorClock: { clientA: 1 },
    timestamp: 1_000,
    schemaVersion: 1,
    ...overrides,
  });

  describe('isMarkerDeleteWinsOperation', () => {
    it('stamps the marker on every new delete action of both kinds', () => {
      expect(deleteTag({ id: 'tag-1' })[TAG_DELETE_WINS_MARKER]).toBe(true);
      expect(
        deleteTaskRelationshipType({ id: 'type-a' })[
          TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER
        ],
      ).toBe(true);
    });

    it('admits a marked TAG delete whose payload id matches entityId', () => {
      expect(isMarkerDeleteWinsOperation(tagDelete())).toBe(true);
    });

    it('admits a marked TASK_RELATIONSHIP_TYPE delete whose payload id matches entityId', () => {
      expect(isMarkerDeleteWinsOperation(typeDelete())).toBe(true);
    });

    it('rejects a delete without the marker', () => {
      expect(isMarkerDeleteWinsOperation(tagDelete({}, { id: 'tag-1' }))).toBe(false);
      expect(isMarkerDeleteWinsOperation(typeDelete({}, { id: 'type-a' }))).toBe(false);
      // The marker must be strictly `true`, not any truthy-looking string.
      expect(
        isMarkerDeleteWinsOperation(
          typeDelete(
            {},
            { id: 'type-a', [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: 'true' },
          ),
        ),
      ).toBe(false);
    });

    it('rejects a marked delete retargeted onto another entity (id mismatch)', () => {
      expect(isMarkerDeleteWinsOperation(tagDelete({ entityId: 'tag-victim' }))).toBe(
        false,
      );
      expect(isMarkerDeleteWinsOperation(typeDelete({ entityId: 'victim' }))).toBe(false);
      expect(
        isMarkerDeleteWinsOperation(tagDelete({}, { [TAG_DELETE_WINS_MARKER]: true })),
      ).toBe(false);
    });

    it('rejects malformed ops without throwing (null or undefined payload)', () => {
      expect(
        isMarkerDeleteWinsOperation(
          tagDelete({ payload: null as unknown as Operation['payload'] }),
        ),
      ).toBe(false);
      expect(
        isMarkerDeleteWinsOperation(
          typeDelete({ payload: undefined as unknown as Operation['payload'] }),
        ),
      ).toBe(false);
    });

    it('rejects a wrong opType', () => {
      expect(isMarkerDeleteWinsOperation(tagDelete({ opType: OpType.Update }))).toBe(
        false,
      );
      expect(isMarkerDeleteWinsOperation(typeDelete({ opType: OpType.Create }))).toBe(
        false,
      );
    });

    it('rejects a wrong entityType', () => {
      expect(isMarkerDeleteWinsOperation(tagDelete({ entityType: 'PROJECT' }))).toBe(
        false,
      );
      expect(isMarkerDeleteWinsOperation(typeDelete({ entityType: 'TAG' }))).toBe(false);
    });
  });

  describe('stripDeleteWinsMarker', () => {
    it('removes the marker from a TAG payload', () => {
      expect(
        stripDeleteWinsMarker(
          { id: 'tag-1', title: 'Inbox', [TAG_DELETE_WINS_MARKER]: true },
          'TAG',
        ),
      ).toEqual({ id: 'tag-1', title: 'Inbox' });
    });

    it('removes the marker AND additionalIds from a TASK_RELATIONSHIP_TYPE payload', () => {
      // `additionalIds` is the label-collision cascade of the delete, not a
      // TaskRelationshipType field: the recreate path reads the whole action
      // payload as the entity, so neither may survive into the row.
      expect(
        stripDeleteWinsMarker(
          {
            id: 'type-a',
            forwardLabel: 'Waiting',
            [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: true,
            additionalIds: ['sibling'],
          },
          'TASK_RELATIONSHIP_TYPE',
        ),
      ).toEqual({ id: 'type-a', forwardLabel: 'Waiting' });
    });

    it('keeps every other field of the entity untouched', () => {
      const entity = {
        id: 'type-a',
        forwardLabel: 'Waiting',
        inverseLabel: 'Waited by',
        modified: 5,
        createdAt: 1,
      };
      expect(stripDeleteWinsMarker({ ...entity }, 'TASK_RELATIONSHIP_TYPE')).toEqual(
        entity,
      );
    });

    it('returns the SAME object when there is nothing to strip', () => {
      const tag = { id: 'tag-1', title: 'Inbox' };
      expect(stripDeleteWinsMarker(tag, 'TAG')).toBe(tag);
      const type = { id: 'type-a', forwardLabel: 'Waiting' };
      expect(stripDeleteWinsMarker(type, 'TASK_RELATIONSHIP_TYPE')).toBe(type);
    });

    it('leaves an unregistered entity type unchanged', () => {
      // The project delete-wins classifier (`conflict-resolution.util.ts`) has
      // its own marker and recreate path; it is deliberately not in the
      // registry, so the strip must not touch its rows either.
      const project = { id: 'project-1', title: 'Work' };
      expect(stripDeleteWinsMarker(project, 'PROJECT')).toBe(project);
    });
  });
});
