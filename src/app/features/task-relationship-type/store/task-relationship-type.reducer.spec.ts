import {
  initialTaskRelationshipTypeState,
  selectAllTaskRelationshipTypes,
  selectTaskRelationshipTypeById,
  taskRelationshipTypeReducer,
} from './task-relationship-type.reducer';
import * as TaskRelationshipTypeActions from './task-relationship-type.actions';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import {
  TaskRelationshipType,
  TaskRelationshipTypeState,
} from '../task-relationship-type.model';
import {
  BLOCKING_TASK_RELATIONSHIP_TYPE,
  LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL,
  LegacyTaskRelationshipLabel,
} from '../task-relationship-type.const';
import { AppDataCompleteLegacy } from '../../../imex/sync/sync.model';
import { OpType } from '../../../op-log/core/operation.types';

const createType = (
  id: string,
  partial: Partial<TaskRelationshipType> = {},
): TaskRelationshipType => ({
  id,
  forwardLabel: `label ${id}`,
  modified: 1,
  ...partial,
});

const createStateWithTypes = (types: TaskRelationshipType[]): TaskRelationshipTypeState =>
  types.reduce<TaskRelationshipTypeState>(
    (state, type) => ({
      ...state,
      ids: [...state.ids, type.id],
      entities: { ...state.entities, [type.id]: type },
    }),
    { ids: [], entities: {} },
  );

describe('taskRelationshipTypeReducer', () => {
  describe('initial state', () => {
    it('starts with an empty user vocabulary', () => {
      const result = taskRelationshipTypeReducer(undefined, { type: 'UNKNOWN' });

      expect(result.ids).toEqual([]);
      expect(result.entities).toEqual({});
    });

    it('keeps the initial state stable when a reducer starts from it', () => {
      const seed = createStateWithTypes([createType('custom')]);
      const after = taskRelationshipTypeReducer(
        seed,
        TaskRelationshipTypeActions.deleteTaskRelationshipType({ id: 'custom' }),
      );

      expect(after.ids).not.toContain('custom');
      expect(seed.ids).toContain('custom');
    });
  });

  describe('crud', () => {
    it('adds a type', () => {
      const type = createType('custom');
      const result = taskRelationshipTypeReducer(
        undefined,
        TaskRelationshipTypeActions.addTaskRelationshipType({
          taskRelationshipType: type,
        }),
      );

      expect(result.entities['custom']).toEqual(type);
      expect(result.ids).toContain('custom');
    });

    it('replaces a type with its complete edited definition', () => {
      const result = taskRelationshipTypeReducer(
        createStateWithTypes([createType('depends-on')]),
        TaskRelationshipTypeActions.updateTaskRelationshipType({
          taskRelationshipType: {
            id: 'depends-on',
            forwardLabel: 'blockiert',
            inverseLabel: 'blockiert von',
            modified: 5,
          },
        }),
      );

      expect(result.entities['depends-on']).toEqual({
        id: 'depends-on',
        forwardLabel: 'blockiert',
        inverseLabel: 'blockiert von',
        modified: 5,
      });
    });

    it('clears the inverse label when the new definition is symmetric', () => {
      const result = taskRelationshipTypeReducer(
        createStateWithTypes([createType('depends-on')]),
        TaskRelationshipTypeActions.updateTaskRelationshipType({
          taskRelationshipType: {
            id: 'depends-on',
            forwardLabel: 'blockiert',
            modified: 5,
          },
        }),
      );

      expect(result.entities['depends-on']).toEqual({
        id: 'depends-on',
        forwardLabel: 'blockiert',
        modified: 5,
      });
    });

    it('recreates an absent type from a full update', () => {
      const before = taskRelationshipTypeReducer(
        undefined,
        TaskRelationshipTypeActions.deleteTaskRelationshipType({
          id: 'depends-on',
        }),
      );
      const after = taskRelationshipTypeReducer(
        before,
        TaskRelationshipTypeActions.updateTaskRelationshipType({
          taskRelationshipType: createType('depends-on', { modified: 9 }),
        }),
      );

      expect(after.entities['depends-on']).toEqual(
        createType('depends-on', { modified: 9 }),
      );
      expect(after.ids).toContain('depends-on');
    });

    it('deletes a user type without touching the others', () => {
      const state = createStateWithTypes([createType('a'), createType('b')]);
      const result = taskRelationshipTypeReducer(
        state,
        TaskRelationshipTypeActions.deleteTaskRelationshipType({ id: 'a' }),
      );

      expect(result.ids).toEqual(['b']);
      expect(result.entities['a']).toBeUndefined();
    });

    it('deletes every id of a merged group', () => {
      const state = createStateWithTypes([createType('winner'), createType('merged')]);
      const result = taskRelationshipTypeReducer(
        state,
        TaskRelationshipTypeActions.deleteTaskRelationshipType({
          id: 'winner',
          additionalIds: ['merged'],
        }),
      );

      expect(result.ids).toEqual([]);
      expect(result.entities['winner']).toBeUndefined();
      expect(result.entities['merged']).toBeUndefined();
    });
  });

  describe('persistence meta', () => {
    it('addresses the type entity for add/update/delete', () => {
      const type = createType('custom');

      expect(
        TaskRelationshipTypeActions.addTaskRelationshipType({
          taskRelationshipType: type,
        }).meta,
      ).toEqual({
        isPersistent: true,
        entityType: 'TASK_RELATIONSHIP_TYPE',
        entityId: 'custom',
        opType: OpType.Create,
      });
      expect(
        TaskRelationshipTypeActions.updateTaskRelationshipType({
          taskRelationshipType: createType('custom'),
        }).meta,
      ).toEqual({
        isPersistent: true,
        entityType: 'TASK_RELATIONSHIP_TYPE',
        entityId: 'custom',
        opType: OpType.Update,
      });
      expect(
        TaskRelationshipTypeActions.deleteTaskRelationshipType({ id: 'custom' }).meta,
      ).toEqual({
        isPersistent: true,
        entityType: 'TASK_RELATIONSHIP_TYPE',
        entityId: 'custom',
        // No siblings: the footprint is the single id, wire-identical to a
        // plain single-entity delete and not a multi-entity op.
        entityIds: ['custom'],
        opType: OpType.Delete,
      });
      expect(
        TaskRelationshipTypeActions.deleteTaskRelationshipType({
          id: 'winner',
          additionalIds: ['merged-a', 'merged-b'],
        }).meta,
      ).toEqual({
        isPersistent: true,
        entityType: 'TASK_RELATIONSHIP_TYPE',
        entityId: 'winner',
        // The cascade footprint is DECLARED: conflict detection groups a
        // concurrent edit of a collision sibling with the delete (#18).
        entityIds: ['winner', 'merged-a', 'merged-b'],
        opType: OpType.Delete,
      });
    });
  });

  describe('loadAllData', () => {
    it('keeps the initial (empty) state when the persisted data predates the slice', () => {
      const result = taskRelationshipTypeReducer(
        undefined,
        loadAllData({ appDataComplete: {} as AppDataCompleteLegacy }),
      );

      expect(result).toEqual(initialTaskRelationshipTypeState);
    });

    it('loads a persisted vocabulary as-is', () => {
      const types = [createType('custom')];
      const result = taskRelationshipTypeReducer(
        undefined,
        loadAllData({
          appDataComplete: {
            taskRelationshipType: createStateWithTypes(types),
          } as unknown as AppDataCompleteLegacy,
        }),
      );

      expect(result.ids).toEqual(['custom']);
      expect(result.entities).toEqual({ custom: types[0] });
    });

    it('does not resurrect a user-deleted type from an empty slice', () => {
      const result = taskRelationshipTypeReducer(
        undefined,
        loadAllData({
          appDataComplete: {
            taskRelationshipType: { ids: [], entities: {} },
          } as unknown as AppDataCompleteLegacy,
        }),
      );

      expect(result.ids).toEqual([]);
      expect(result.entities).toEqual({});
    });

    it('keeps the user types a persisted slice contains while loading the rest', () => {
      const state = createStateWithTypes([createType('depends-on')]);
      const result = taskRelationshipTypeReducer(
        undefined,
        loadAllData({
          appDataComplete: {
            taskRelationshipType: state,
          } as unknown as AppDataCompleteLegacy,
        }),
      );

      expect(result.ids).toEqual(['depends-on']);
    });
  });

  describe('selectors', () => {
    it('selects all types in insertion order', () => {
      const state = createStateWithTypes([createType('a'), createType('b')]);

      expect(
        selectAllTaskRelationshipTypes.projector(state).map((type) => type.id),
      ).toEqual(['a', 'b']);
    });

    it('selects one type by id', () => {
      const type = createType('a');
      const state = createStateWithTypes([type]);

      expect(selectTaskRelationshipTypeById.projector(state, { id: 'a' })).toEqual(type);
      expect(selectTaskRelationshipTypeById.projector(state, { id: 'nope' })).toBe(
        undefined,
      );
    });
  });

  describe('legacy label mapping', () => {
    const LEGACY_LABELS: LegacyTaskRelationshipLabel[] = [
      'related to',
      'blocks',
      'blocked by',
      'causes',
      'caused by',
    ];

    it('maps every stored label literal onto a stable type id', () => {
      for (const label of LEGACY_LABELS) {
        expect(LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL[label]).toBeTruthy();
      }
    });

    it('resolves the blocking labels to the code-owned kind, not a stored row', () => {
      for (const label of ['blocks', 'blocked by'] as const) {
        const id = LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL[label];
        expect(id).toBe(BLOCKING_TASK_RELATIONSHIP_TYPE.id);
        expect([
          BLOCKING_TASK_RELATIONSHIP_TYPE.forwardLabel,
          BLOCKING_TASK_RELATIONSHIP_TYPE.inverseLabel,
        ]).toContain(label);
      }
    });

    it('maps the removed default labels to ids with no stored definition', () => {
      const state = taskRelationshipTypeReducer(undefined, { type: 'UNKNOWN' });

      for (const label of ['related to', 'causes', 'caused by'] as const) {
        const id = LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL[label];
        expect(state.entities[id]).toBeUndefined();
      }
    });
  });
});
