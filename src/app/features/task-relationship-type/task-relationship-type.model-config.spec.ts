import {
  validateAppDataProperty,
  validateFull,
} from '../../op-log/validation/validation-fn';
import {
  AppDataComplete,
  MODEL_CONFIGS,
  withDefaultModelSlices,
} from '../../op-log/model/model-config';
import { createValidAppData } from '../../op-log/validation/state-validity-test-utils';
import { initialTaskRelationshipTypeState } from './store/task-relationship-type.reducer';
import { DEFAULT_TASK_RELATIONSHIP_TYPES } from './task-relationship-type.const';
import { TaskRelationshipTypeState } from './task-relationship-type.model';

/**
 * Where the default vocabulary is seeded, and why old data still boots.
 *
 * The slice ships as `defaultData` in `MODEL_CONFIGS`, so every path that fills
 * absent model slices uses it. The store's own initial state uses the same
 * object, which covers the third path — a hydration snapshot written before the
 * slice existed.
 */
describe('taskRelationshipType model config', () => {
  const withoutSlice = (): AppDataComplete => {
    const data = createValidAppData();
    delete (data as Partial<AppDataComplete>).taskRelationshipType;
    return data;
  };

  it('ships the default vocabulary as the model default', () => {
    const cfg = MODEL_CONFIGS.taskRelationshipType;

    expect(cfg.isMainFileModel).toBe(true);
    expect(cfg.repair).toBeDefined();
    expect(cfg.defaultData).toEqual(initialTaskRelationshipTypeState);
    expect(cfg.defaultData?.ids).toEqual(
      DEFAULT_TASK_RELATIONSHIP_TYPES.map((type) => type.id),
    );
  });

  it('seeds the defaults into data written before the slice existed', () => {
    const filled = withDefaultModelSlices(withoutSlice());

    expect(filled.taskRelationshipType).toEqual(initialTaskRelationshipTypeState);
  });

  it('never overwrites a persisted slice, so deleted defaults stay deleted', () => {
    const emptySlice: TaskRelationshipTypeState = { ids: [], entities: {} };
    const data = { ...withoutSlice(), taskRelationshipType: emptySlice };

    expect(withDefaultModelSlices(data).taskRelationshipType).toEqual(emptySlice);
  });

  it('validates data that has no slice (pre-release snapshots, old backups)', () => {
    // `DataToValidate` in validation-fn.ts types the slice optional for exactly
    // this case; the store seeds the defaults from its initial state.
    expect(validateFull(withoutSlice()).isValid).toBe(true);
  });

  it('validates the slice shape once it is present', () => {
    expect(
      validateAppDataProperty(
        'taskRelationshipType',
        createValidAppData().taskRelationshipType,
      ).success,
    ).toBe(true);

    const malformed = {
      ids: ['broken'],
      entities: { broken: { id: 'broken', modified: 0 } },
    } as unknown as TaskRelationshipTypeState;

    expect(validateAppDataProperty('taskRelationshipType', malformed).success).toBe(
      false,
    );
  });
});
