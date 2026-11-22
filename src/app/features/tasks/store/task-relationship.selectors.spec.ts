import { TaskState, Task, TaskRelationship } from '../task.model';
import { createMockTask } from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
import {
  selectRelatedTasks,
  selectRelationshipTypeUsageByTypeId,
} from './task-relationship.selectors';
import { initialTaskRelationshipTypeState } from '../../task-relationship-type/store/task-relationship-type.reducer';

const TYPES = initialTaskRelationshipTypeState.entities;

const stateOf = (tasks: Task[]): TaskState => ({
  ids: tasks.map((t) => t.id),
  entities: Object.fromEntries(tasks.map((t) => [t.id, t])),
  currentTaskId: null,
  selectedTaskId: null,
  lastCurrentTaskId: null,
  isDataLoaded: true,
});

const task = (
  id: string,
  relationships?: TaskRelationship[],
  extra: Partial<Task> = {},
): Task => createMockTask({ id, relationships, ...extra });

const rel = (
  targetTaskId: string,
  typeId: string,
  reversed?: boolean,
): TaskRelationship => ({
  targetTaskId,
  typeId,
  ...(reversed ? { reversed: true } : {}),
});

const read = (state: TaskState, taskId: string): [string, string, boolean][] =>
  selectRelatedTasks
    .projector(state, TYPES, { taskId })
    .map((related) => [related.task.id, related.typeId, related.isReversed]);

describe('selectRelatedTasks', () => {
  it('reads an outgoing relationship with the forward label', () => {
    const state = stateOf([task('a', [rel('b', 'blocks')]), task('b')]);

    expect(read(state, 'a')).toEqual([['b', 'blocks', false]]);
  });

  it('reads an incoming relationship with the inverse label', () => {
    const state = stateOf([task('a'), task('b', [rel('a', 'blocks')])]);

    expect(read(state, 'a')).toEqual([['b', 'blocks', true]]);
  });

  it('reads a canonical relationship from either endpoint with inverse labels', () => {
    const state = stateOf([task('a', [rel('z', 'blocks', true)]), task('z')]);

    expect(read(state, 'a')).toEqual([['z', 'blocks', true]]);
    expect(read(state, 'z')).toEqual([['a', 'blocks', false]]);
  });

  it('keeps the two directions of a directed type apart', () => {
    const state = stateOf([
      task('a', [rel('z', 'blocks'), rel('y', 'blocks', true)]),
      task('z'),
      task('y'),
    ]);

    expect(read(state, 'a')).toEqual([
      ['z', 'blocks', false],
      ['y', 'blocks', true],
    ]);
  });

  it('has one reading for a symmetric type from both ends', () => {
    const state = stateOf([task('a', [rel('z', 'related-to')]), task('z')]);

    expect(read(state, 'a')).toEqual([['z', 'related-to', false]]);
    expect(read(state, 'z')).toEqual([['a', 'related-to', false]]);
  });

  it('merges relationships stored on both ends, each read from the given task', () => {
    const state = stateOf([
      task('a', [rel('b', 'causes')]),
      task('b', [rel('a', 'blocks')]),
      task('c', [rel('a', 'related-to')]),
    ]);

    expect(read(state, 'a')).toEqual([
      ['b', 'causes', false],
      ['b', 'blocks', true],
      ['c', 'related-to', false],
    ]);
    expect(read(state, 'b')).toEqual([
      ['a', 'blocks', false],
      ['a', 'causes', true],
    ]);
  });

  it('shows the same fact once when both ends store it', () => {
    const state = stateOf([
      task('a', [rel('b', 'blocks')]),
      task('b', [rel('a', 'blocks', true)]),
    ]);

    expect(read(state, 'a')).toEqual([['b', 'blocks', false]]);
  });

  it('filters dangling target ids', () => {
    const state = stateOf([
      task('a', [rel('gone', 'blocks'), rel('b', 'causes')]),
      task('b'),
    ]);

    expect(read(state, 'a')).toEqual([['b', 'causes', false]]);
  });

  it('hides relationships whose type id no longer exists without deleting them', () => {
    const source = task('a', [rel('b', 'deleted-type')]);
    const state = stateOf([source, task('b')]);

    expect(read(state, 'a')).toEqual([]);
    expect(source.relationships).toEqual([rel('b', 'deleted-type')]);
  });

  it('omits archived-style targets without changing the stored relationship', () => {
    const source = task('a', [rel('old', 'blocks')]);
    const state = stateOf([source]);

    expect(selectRelatedTasks.projector(state, TYPES, { taskId: 'a' })).toEqual([]);
    expect(source.relationships).toEqual([rel('old', 'blocks')]);
  });

  it('hides relationships in both panels while either endpoint is a subtask', () => {
    const state = stateOf([
      task('a', [rel('b', 'blocks')]),
      task('b', undefined, { parentId: 'parent' }),
      task('parent', undefined, { subTaskIds: ['b'] }),
    ]);

    expect(selectRelatedTasks.projector(state, TYPES, { taskId: 'a' })).toEqual([]);
    expect(selectRelatedTasks.projector(state, TYPES, { taskId: 'b' })).toEqual([]);
    expect(state.entities.a?.relationships).toEqual([rel('b', 'blocks')]);
  });

  it('shows the relationship again after the subtask is promoted', () => {
    const promotedState = stateOf([
      task('a', [rel('b', 'blocks')]),
      task('b'),
      task('parent', undefined, { subTaskIds: [] }),
    ]);

    expect(read(promotedState, 'a')).toEqual([['b', 'blocks', false]]);
    expect(read(promotedState, 'b')).toEqual([['a', 'blocks', true]]);
  });

  it('resolves default labels through translation keys and custom ones verbatim', () => {
    const state = stateOf([
      task('a', [rel('b', 'blocks'), rel('c', 'my-type')]),
      task('b'),
      task('c'),
    ]);
    const types = {
      ...TYPES,
      // eslint-disable-next-line @typescript-eslint/naming-convention
      'my-type': { id: 'my-type', forwardLabel: 'depends on', modified: 1 },
    };

    const labels = selectRelatedTasks
      .projector(state, types, { taskId: 'a' })
      .map((related) => related.label);

    expect(labels[0].key).toBeTruthy();
    expect(labels[0].text).toBeUndefined();
    expect(labels[1]).toEqual({ text: 'depends on' });
  });

  it('returns nothing for a task that is not in the state', () => {
    const state = stateOf([task('b', [rel('a', 'blocks')])]);

    expect(selectRelatedTasks.projector(state, TYPES, { taskId: 'a' })).toEqual([]);
  });
});

describe('selectRelationshipTypeUsageByTypeId', () => {
  it('counts stored relationships per type, including subtasks', () => {
    const state = stateOf([
      task('a', [rel('b', 'blocks'), rel('c', 'blocks')], { subTaskIds: ['sub'] }),
      task('sub', [rel('b', 'causes')], { parentId: 'a' }),
      task('b', [rel('a', 'blocks', true)]),
      task('c'),
    ]);

    expect(
      Object.fromEntries(selectRelationshipTypeUsageByTypeId.projector(state)),
    ).toEqual({ blocks: 3, causes: 1 });
  });

  it('keeps a dangling reference counted so direction stays locked', () => {
    // The type is unknown to the read path but the relationship is still stored,
    // so a re-created (or renamed back) type must not offer a direction change.
    const state = stateOf([task('a', [rel('b', 'gone-type')]), task('b')]);

    expect(selectRelationshipTypeUsageByTypeId.projector(state).get('gone-type')).toBe(1);
  });

  it('returns an empty map when nothing is related', () => {
    const state = stateOf([task('a'), task('b')]);

    expect(selectRelationshipTypeUsageByTypeId.projector(state).size).toBe(0);
  });
});
