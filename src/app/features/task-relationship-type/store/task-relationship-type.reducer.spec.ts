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
  DEFAULT_TASK_RELATIONSHIP_TYPES,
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
    it('seeds the default vocabulary', () => {
      const result = taskRelationshipTypeReducer(undefined, { type: 'UNKNOWN' });

      expect(result.ids).toEqual(DEFAULT_TASK_RELATIONSHIP_TYPES.map((t) => t.id));
      expect(result.ids).toEqual(['related-to', 'blocks', 'causes']);
      for (const type of DEFAULT_TASK_RELATIONSHIP_TYPES) {
        expect(result.entities[type.id]).toEqual(type);
      }
    });

    it('marks only the directed defaults with an inverse label', () => {
      const result = taskRelationshipTypeReducer(undefined, { type: 'UNKNOWN' });

      expect(result.entities['related-to']?.inverseLabel).toBeUndefined();
      expect(result.entities['blocks']?.inverseLabel).toBe('blocked by');
      expect(result.entities['causes']?.inverseLabel).toBe('caused by');
    });

    it('keeps the initial state stable when a reducer starts from it', () => {
      const after = taskRelationshipTypeReducer(
        initialTaskRelationshipTypeState,
        TaskRelationshipTypeActions.deleteTaskRelationshipType({ id: 'blocks' }),
      );

      expect(after.ids).not.toContain('blocks');
      expect(initialTaskRelationshipTypeState.ids).toContain('blocks');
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
        undefined,
        TaskRelationshipTypeActions.updateTaskRelationshipType({
          taskRelationshipType: {
            id: 'blocks',
            forwardLabel: 'blockiert',
            inverseLabel: 'blockiert von',
            modified: 5,
          },
        }),
      );

      expect(result.entities['blocks']).toEqual({
        id: 'blocks',
        forwardLabel: 'blockiert',
        inverseLabel: 'blockiert von',
        modified: 5,
      });
    });

    it('clears the inverse label when the new definition is symmetric', () => {
      const result = taskRelationshipTypeReducer(
        undefined,
        TaskRelationshipTypeActions.updateTaskRelationshipType({
          taskRelationshipType: {
            id: 'blocks',
            forwardLabel: 'blocks',
            modified: 5,
          },
        }),
      );

      expect(result.entities['blocks']).toEqual({
        id: 'blocks',
        forwardLabel: 'blocks',
        modified: 5,
      });
    });

    it('recreates an absent type from a full update', () => {
      const before = taskRelationshipTypeReducer(
        undefined,
        TaskRelationshipTypeActions.deleteTaskRelationshipType({ id: 'blocks' }),
      );
      const after = taskRelationshipTypeReducer(
        before,
        TaskRelationshipTypeActions.updateTaskRelationshipType({
          taskRelationshipType: createType('blocks', { modified: 9 }),
        }),
      );

      expect(after.entities['blocks']).toEqual(createType('blocks', { modified: 9 }));
      expect(after.ids).toContain('blocks');
    });

    it('deletes a default type', () => {
      const result = taskRelationshipTypeReducer(
        undefined,
        TaskRelationshipTypeActions.deleteTaskRelationshipType({ id: 'related-to' }),
      );

      expect(result.ids).toEqual(['blocks', 'causes']);
      expect(result.entities['related-to']).toBeUndefined();
    });

    it('deletes every id of a merged group', () => {
      const withCustom = taskRelationshipTypeReducer(
        undefined,
        TaskRelationshipTypeActions.addTaskRelationshipType({
          taskRelationshipType: createType('custom'),
        }),
      );
      const result = taskRelationshipTypeReducer(
        withCustom,
        TaskRelationshipTypeActions.deleteTaskRelationshipType({
          id: 'blocks',
          additionalIds: ['custom'],
        }),
      );

      expect(result.ids).toEqual(['related-to', 'causes']);
      expect(result.entities['blocks']).toBeUndefined();
      expect(result.entities['custom']).toBeUndefined();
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
        opType: OpType.Delete,
      });
    });
  });

  describe('loadAllData', () => {
    it('keeps the seeded defaults when the persisted data predates the slice', () => {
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

    it('does not resurrect deleted defaults from an empty slice', () => {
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

    it('keeps a default the user deleted while loading the rest', () => {
      const state = createStateWithTypes([DEFAULT_TASK_RELATIONSHIP_TYPES[1]]);
      const result = taskRelationshipTypeReducer(
        undefined,
        loadAllData({
          appDataComplete: {
            taskRelationshipType: state,
          } as unknown as AppDataCompleteLegacy,
        }),
      );

      expect(result.ids).toEqual(['blocks']);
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

  describe('default vocabulary covers the pre-type-id labels', () => {
    const LEGACY_LABELS: LegacyTaskRelationshipLabel[] = [
      'related to',
      'blocks',
      'blocked by',
      'causes',
      'caused by',
    ];

    it('maps every stored label literal onto a seeded default type', () => {
      const state = taskRelationshipTypeReducer(undefined, { type: 'UNKNOWN' });

      for (const label of LEGACY_LABELS) {
        const id = LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL[label];
        const type = state.entities[id];

        expect(type)
          .withContext(`no default type seeded for legacy label "${label}"`)
          .toBeDefined();
        const labels = [type?.forwardLabel, type?.inverseLabel];
        expect(labels).toContain(label);
      }
    });
  });
});
