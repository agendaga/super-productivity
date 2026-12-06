import { Action, ActionReducer } from '@ngrx/store';
import { relationshipTypeSharedMetaReducer } from './relationship-type-shared.reducer';
import { createBaseState, createMockTask } from './test-utils';
import { RootState } from '../../root-state';
import { TASK_FEATURE_NAME } from '../../../features/tasks/store/task.reducer';
import { Task } from '../../../features/tasks/task.model';
import {
  deleteTaskRelationshipType,
  TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER,
} from '../../../features/task-relationship-type/store/task-relationship-type.actions';
import { OpType } from '../../../op-log/core/operation.types';

const withTasks = (tasks: Partial<Task>[]): RootState => {
  const base = createBaseState();
  const entities = Object.fromEntries(
    tasks.map((task) => [task.id, createMockTask(task)]),
  ) as Record<string, Task>;
  return {
    ...base,
    [TASK_FEATURE_NAME]: {
      ...base[TASK_FEATURE_NAME],
      ids: Object.keys(entities),
      entities,
    },
  };
};

describe('relationshipTypeSharedMetaReducer', () => {
  let mockReducer: jasmine.Spy;
  let metaReducer: ActionReducer<unknown, Action>;

  beforeEach(() => {
    mockReducer = jasmine.createSpy('reducer').and.callFake((state, _action) => state);
    metaReducer = relationshipTypeSharedMetaReducer(mockReducer);
  });

  it('strips the deleted type from every task while keeping other relationships', () => {
    const state = withTasks([
      {
        id: 'a',
        relationships: [
          { targetTaskId: 'b', typeId: 'type-a' },
          { targetTaskId: 'b', typeId: 'related-to' },
        ],
      },
      {
        id: 'b',
        relationships: [{ targetTaskId: 'a', typeId: 'type-a', reversed: true }],
      },
      { id: 'c', relationships: [{ targetTaskId: 'a', typeId: 'causes' }] },
    ]);

    metaReducer(state, deleteTaskRelationshipType({ id: 'type-a' }));

    const entities = (mockReducer.calls.mostRecent().args[0] as RootState)[
      TASK_FEATURE_NAME
    ].entities;
    expect(entities['a']?.relationships).toEqual([
      { targetTaskId: 'b', typeId: 'related-to' },
    ]);
    expect(entities['b']?.relationships).toEqual([]);
    expect(entities['c']?.relationships).toEqual([
      { targetTaskId: 'a', typeId: 'causes' },
    ]);
  });

  it('cascades in the same reducer call, so the delete stays one op', () => {
    const state = withTasks([
      { id: 'a', relationships: [{ targetTaskId: 'b', typeId: 'type-a' }] },
      { id: 'b' },
    ]);

    metaReducer(state, deleteTaskRelationshipType({ id: 'type-a' }));

    expect(mockReducer).toHaveBeenCalledTimes(1);
    const [cascadedState, action] = mockReducer.calls.mostRecent().args;
    expect(
      (cascadedState as RootState)[TASK_FEATURE_NAME].entities['a']?.relationships,
    ).toEqual([]);
    // The cascade is derived state; the reducer still sees the original action
    // and the operation only ever declares the type entity.
    expect(action.type).toBe(deleteTaskRelationshipType.type);
    expect(action.meta.entityType).toBe('TASK_RELATIONSHIP_TYPE');
    expect(action.meta.entityId).toBe('type-a');
  });

  it('strips the whole declared collision group from every task in the same pass', () => {
    const state = withTasks([
      {
        id: 'a',
        relationships: [
          { targetTaskId: 'b', typeId: 'winner' },
          { targetTaskId: 'b', typeId: 'sibling' },
          { targetTaskId: 'b', typeId: 'related-to' },
        ],
      },
      {
        id: 'b',
        relationships: [{ targetTaskId: 'a', typeId: 'sibling', reversed: true }],
      },
      { id: 'c', relationships: [{ targetTaskId: 'a', typeId: 'causes' }] },
    ]);

    metaReducer(
      state,
      deleteTaskRelationshipType({ id: 'winner', additionalIds: ['sibling'] }),
    );

    expect(mockReducer).toHaveBeenCalledTimes(1);
    const [cascadedState, action] = mockReducer.calls.mostRecent().args;
    const entities = (cascadedState as RootState)[TASK_FEATURE_NAME].entities;
    // Every id of the group is stripped, from every task that references it.
    expect(entities['a']?.relationships).toEqual([
      { targetTaskId: 'b', typeId: 'related-to' },
    ]);
    expect(entities['b']?.relationships).toEqual([]);
    // An unrelated type survives untouched.
    expect(entities['c']?.relationships).toEqual([
      { targetTaskId: 'a', typeId: 'causes' },
    ]);
    expect(action.type).toBe(deleteTaskRelationshipType.type);
    // The footprint is DECLARED by the action (what conflict detection groups
    // on), not re-derived from the tasks.
    expect(action.meta.entityIds).toEqual(['winner', 'sibling']);
  });

  it('returns the same state object when no task uses the type', () => {
    const state = withTasks([
      { id: 'a', relationships: [{ targetTaskId: 'b', typeId: 'related-to' }] },
      { id: 'b' },
      { id: 'c' },
    ]);

    metaReducer(state, deleteTaskRelationshipType({ id: 'causes' }));

    expect(mockReducer.calls.mostRecent().args[0]).toBe(state);
  });

  it('leaves every other action untouched', () => {
    const state = withTasks([
      { id: 'a', relationships: [{ targetTaskId: 'b', typeId: 'type-a' }] },
      { id: 'b' },
    ]);

    metaReducer(state, { type: 'SOME_OTHER_ACTION' });

    expect(mockReducer.calls.mostRecent().args[0]).toBe(state);
  });

  it('stamps the delete-wins marker together with the cascading delete', () => {
    const action = deleteTaskRelationshipType({ id: 'type-a' });

    expect(action[TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]).toBe(true);
    expect(action.meta.opType).toBe(OpType.Delete);
  });
});
