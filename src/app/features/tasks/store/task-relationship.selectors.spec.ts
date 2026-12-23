import { Task, TaskRelationship } from '../task.model';
import { stateOf } from '../task.test-helper';
import { createMockTask } from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
import {
  selectRelatedTasks,
  selectRelationshipTypeUsageByTypeId,
} from './task-relationship.selectors';
import { getRelatedTasks } from '../task-relationship.util';
import { buildTaskRelationshipTypeVocabulary } from '../../task-relationship-type/task-relationship-type.vocabulary';
import { TaskRelationshipType } from '../../task-relationship-type/task-relationship-type.model';

/** User types only: the built-in kinds store the literal and need no lookup. */
const RELATED_TO: TaskRelationshipType = {
  id: 'related-to',
  forwardLabel: 'related to',
  modified: 0,
};
const CAUSES: TaskRelationshipType = {
  id: 'causes',
  forwardLabel: 'causes',
  inverseLabel: 'caused by',
  modified: 0,
};
const DEPENDS_ON: TaskRelationshipType = {
  id: 'depends-on',
  forwardLabel: 'depends on',
  modified: 1,
};

const VOCABULARY = buildTaskRelationshipTypeVocabulary([RELATED_TO, CAUSES, DEPENDS_ON]);

const task = (
  id: string,
  relationships?: TaskRelationship[],
  extra: Partial<Task> = {},
): Task => createMockTask({ id, relationships, ...extra });

const rel = (targetTaskId: string, type: TaskRelationship['type']): TaskRelationship => ({
  targetTaskId,
  type,
});

const typedRel = (
  targetTaskId: string,
  typeId: string,
  reversed?: boolean,
): TaskRelationship => ({
  targetTaskId,
  typeId,
  ...(reversed ? { reversed: true } : {}),
});

/** One displayed row: [other task id, literal or user type id, direction]. */
const read = (state: ReturnType<typeof stateOf>, taskId: string): [string, string][] =>
  getRelatedTasks(state, VOCABULARY.typeByTypeId, taskId).map((related) => [
    related.task.id,
    related.type ?? related.typeId ?? '',
  ]);

describe('selectRelatedTasks', () => {
  it('reads an outgoing relationship with its own label', () => {
    const state = stateOf([task('a', [rel('b', 'blocks')]), task('b')]);

    const result = selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'a' });

    expect(result.map((l) => [l.task.id, l.type])).toEqual([['b', 'blocks']]);
    expect(result[0].label).toEqual({ key: 'F.TASK.RELATED_TASKS.TYPE_BLOCKS' });
  });

  it('reads an incoming relationship with the inverse label', () => {
    const state = stateOf([task('a'), task('b', [rel('a', 'blocks')])]);

    const result = selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'a' });

    expect(result.map((l) => [l.task.id, l.type])).toEqual([['b', 'blocked by']]);
  });

  it('reads a canonical relationship from either endpoint with inverse labels', () => {
    const state = stateOf([task('a', [rel('z', 'blocked by')]), task('z')]);

    expect(
      selectRelatedTasks
        .projector(state, VOCABULARY, { taskId: 'a' })
        .map((l) => [l.task.id, l.type]),
    ).toEqual([['z', 'blocked by']]);
    expect(
      selectRelatedTasks
        .projector(state, VOCABULARY, { taskId: 'z' })
        .map((l) => [l.task.id, l.type]),
    ).toEqual([['a', 'blocks']]);
  });

  it('merges relationships stored on both ends, each read from the given task', () => {
    const state = stateOf([
      task('a', [rel('b', 'causes')]),
      task('b', [rel('a', 'blocks')]),
      task('c', [rel('a', 'related to')]),
    ]);

    const fromA = selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'a' });
    const fromB = selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'b' });

    expect(fromA.map((l) => [l.task.id, l.type])).toEqual([
      ['b', 'causes'],
      ['b', 'blocked by'],
      ['c', 'related to'],
    ]);
    expect(fromB.map((l) => [l.task.id, l.type])).toEqual([
      ['a', 'blocks'],
      ['a', 'caused by'],
    ]);
  });

  it('shows the same fact once when both ends store it', () => {
    const state = stateOf([
      task('a', [rel('b', 'blocks')]),
      task('b', [rel('a', 'blocked by')]),
    ]);

    const result = selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'a' });

    expect(result.map((l) => [l.task.id, l.type])).toEqual([['b', 'blocks']]);
  });

  it('filters dangling target ids', () => {
    const state = stateOf([
      task('a', [rel('gone', 'blocks'), rel('b', 'causes')]),
      task('b'),
    ]);

    const result = selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'a' });

    expect(result.map((l) => l.task.id)).toEqual(['b']);
  });

  it('omits archived-style targets without changing the stored relationship', () => {
    const source = task('a', [rel('old', 'blocks')]);
    const state = stateOf([source]);

    expect(selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'a' })).toEqual([]);
    expect(source.relationships).toEqual([rel('old', 'blocks')]);
  });

  it('hides relationships in both panels while either endpoint is a subtask', () => {
    const state = stateOf([
      task('a', [rel('b', 'blocks')]),
      task('b', undefined, { parentId: 'parent' }),
      task('parent', undefined, { subTaskIds: ['b'] }),
    ]);

    expect(selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'a' })).toEqual([]);
    expect(selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'b' })).toEqual([]);
    expect(state.entities.a?.relationships).toEqual([rel('b', 'blocks')]);
  });

  it('shows the relationship again after the subtask is promoted', () => {
    const promotedState = stateOf([
      task('a', [rel('b', 'blocks')]),
      task('b'),
      task('parent', undefined, { subTaskIds: [] }),
    ]);

    expect(
      selectRelatedTasks
        .projector(promotedState, VOCABULARY, { taskId: 'a' })
        .map((l) => [l.task.id, l.type]),
    ).toEqual([['b', 'blocks']]);
    expect(
      selectRelatedTasks
        .projector(promotedState, VOCABULARY, { taskId: 'b' })
        .map((l) => [l.task.id, l.type]),
    ).toEqual([['a', 'blocked by']]);
  });

  it('returns nothing for a task that is not in the state', () => {
    const state = stateOf([task('b', [rel('a', 'blocks')])]);

    expect(selectRelatedTasks.projector(state, VOCABULARY, { taskId: 'a' })).toEqual([]);
  });
});

describe('user-managed type reads (getRelatedTasks)', () => {
  it('reads an outgoing user-type relationship with its forward label', () => {
    const state = stateOf([task('a', [typedRel('b', 'causes')]), task('b')]);

    expect(read(state, 'a')).toEqual([['b', 'causes']]);
  });

  it('reads an incoming user-type relationship as the inverse reading', () => {
    const state = stateOf([task('a'), task('b', [typedRel('a', 'causes')])]);

    expect(
      getRelatedTasks(state, VOCABULARY.typeByTypeId, 'a').map(
        (l) => [l.task.id, l.typeId, l.isReversed, l.label] as const,
      ),
    ).toEqual([['b', 'causes', true, { text: 'caused by' }]]);
  });

  it('keeps the two directions of a directed type apart', () => {
    const state = stateOf([
      task('a', [typedRel('z', 'causes'), typedRel('y', 'causes', true)]),
      task('z'),
      task('y'),
    ]);

    expect(
      getRelatedTasks(state, VOCABULARY.typeByTypeId, 'a').map(
        (l) => [l.task.id, l.typeId, l.isReversed] as const,
      ),
    ).toEqual([
      ['z', 'causes', false],
      ['y', 'causes', true],
    ]);
  });

  it('has one reading for a symmetric type from both ends', () => {
    const state = stateOf([task('a', [typedRel('z', 'related-to')]), task('z')]);

    expect(read(state, 'a')).toEqual([['z', 'related-to']]);
    expect(read(state, 'z')).toEqual([['a', 'related-to']]);
  });

  it('hides a user-type relationship whose type id no longer resolves', () => {
    const source = task('a', [typedRel('b', 'deleted-type')]);
    const state = stateOf([source, task('b')]);

    expect(read(state, 'a')).toEqual([]);
    expect(source.relationships).toEqual([typedRel('b', 'deleted-type')]);
  });

  it('resolves a merged type id to the collision winner for display', () => {
    const older = {
      id: 'older',
      forwardLabel: 'depends on',
      modified: 10,
      createdAt: 10,
    };
    const newer = {
      id: 'newer',
      forwardLabel: 'DEPENDS ON',
      inverseLabel: 'depends on this',
      modified: 20,
      createdAt: 20,
    };
    const vocabulary = buildTaskRelationshipTypeVocabulary([older, newer]);
    const state = stateOf([task('a', [typedRel('b', 'older')]), task('b')]);

    const [related] = getRelatedTasks(state, vocabulary.typeByTypeId, 'a');

    expect(related.typeId).toBe('newer');
    expect(related.isReversed).toBe(false);
    expect(related.label).toEqual({ text: 'DEPENDS ON' });
    // The stored relationship keeps its original id.
    expect(state.entities.a?.relationships).toEqual([typedRel('b', 'older')]);
  });

  it('renders built-in labels through translation keys and user labels verbatim', () => {
    const state = stateOf([
      task('a', [rel('b', 'blocks'), typedRel('c', 'depends-on')]),
      task('b'),
      task('c'),
    ]);

    const labels = getRelatedTasks(state, VOCABULARY.typeByTypeId, 'a').map(
      (related) => related.label,
    );

    expect(labels[0].key).toBeTruthy();
    expect(labels[0].text).toBeUndefined();
    expect(labels[1]).toEqual({ text: 'depends on' });
  });

  it('shows the same user-type fact once when both ends store mirrored copies', () => {
    const state = stateOf([
      task('a', [typedRel('b', 'causes')]),
      task('b', [typedRel('a', 'causes', true)]),
    ]);

    expect(read(state, 'a')).toEqual([['b', 'causes']]);
  });
});

describe('selectRelationshipTypeUsageByTypeId', () => {
  it('counts stored user-type relationships per type, including subtasks', () => {
    const state = stateOf([
      task('a', [typedRel('b', 'causes'), typedRel('c', 'causes')], {
        subTaskIds: ['sub'],
      }),
      task('sub', [typedRel('b', 'related-to')], { parentId: 'a' }),
      task('b', [typedRel('a', 'causes', true)]),
      task('c'),
    ]);

    expect(
      Object.fromEntries(
        selectRelationshipTypeUsageByTypeId.projector(state, VOCABULARY),
      ),
    ).toEqual({
      causes: 3,
      // Stored type id literal, not an identifier.
      // eslint-disable-next-line @typescript-eslint/naming-convention
      'related-to': 1,
    });
  });

  it('does not count built-in literal relationships', () => {
    const state = stateOf([task('a', [rel('b', 'blocks')]), task('b')]);

    expect(selectRelationshipTypeUsageByTypeId.projector(state, VOCABULARY).size).toBe(0);
  });

  it('counts relationships stored under a merged type toward the winner', () => {
    // Both records share a label, so the vocabulary merges them. A relationship
    // written before the merge keeps its old id and must still freeze the
    // winner's direction.
    const older = {
      id: 'older',
      forwardLabel: 'depends on',
      modified: 10,
      createdAt: 10,
    };
    const newer = {
      id: 'newer',
      forwardLabel: 'DEPENDS ON',
      inverseLabel: 'depends on this',
      modified: 20,
      createdAt: 20,
    };
    const vocabulary = buildTaskRelationshipTypeVocabulary([older, newer]);
    const state = stateOf([task('a', [typedRel('b', 'older')]), task('b')]);

    expect(
      Object.fromEntries(
        selectRelationshipTypeUsageByTypeId.projector(state, vocabulary),
      ),
    ).toEqual({ newer: 1 });
  });

  it('ignores an unknown type id, which has no settings row', () => {
    const state = stateOf([task('a', [typedRel('b', 'gone-type')]), task('b')]);

    expect(selectRelationshipTypeUsageByTypeId.projector(state, VOCABULARY).size).toBe(0);
  });

  it('returns an empty map when nothing is related', () => {
    const state = stateOf([task('a'), task('b')]);

    expect(selectRelationshipTypeUsageByTypeId.projector(state, VOCABULARY).size).toBe(0);
  });
});
