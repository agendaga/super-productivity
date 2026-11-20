import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { Task, TaskState } from './task.model';
import {
  createRelatedTaskId,
  getCanonicalTaskRelationship,
  getRelatedTasksByTaskId,
  getTaskRelationshipLabel,
  normalizeTaskRelationship,
  sanitizeTaskRelationships,
} from './task-relationship.util';
import { TaskRelationshipType } from '../task-relationship-type/task-relationship-type.model';
import { initialTaskRelationshipTypeState } from '../task-relationship-type/store/task-relationship-type.reducer';

const TYPES = initialTaskRelationshipTypeState.entities;
const DIRECTED: TaskRelationshipType = {
  id: 'blocks',
  forwardLabel: 'blocks',
  inverseLabel: 'blocked by',
  modified: 0,
};
const SYMMETRIC: TaskRelationshipType = {
  id: 'related-to',
  forwardLabel: 'related to',
  modified: 0,
};
const CUSTOM: TaskRelationshipType = {
  id: 'depends-on',
  forwardLabel: 'depends on',
  modified: 1,
};

const stateOf = (tasks: Task[]): TaskState => ({
  ids: tasks.map((task) => task.id),
  entities: Object.fromEntries(tasks.map((task) => [task.id, task])),
  currentTaskId: null,
  selectedTaskId: null,
  lastCurrentTaskId: null,
  isDataLoaded: true,
});

describe('getCanonicalTaskRelationship', () => {
  it('stores the forward reading when the source is the lower-ID holder', () => {
    expect(getCanonicalTaskRelationship('a', 'z', DIRECTED, false)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'blocks' },
    });
  });

  it('stores the inverse reading on the lower-ID task when created from the other end', () => {
    expect(getCanonicalTaskRelationship('z', 'a', DIRECTED, false)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'blocks', reversed: true },
    });
  });

  it('keeps the opposite direction a distinct stored fact from either end', () => {
    expect(getCanonicalTaskRelationship('a', 'z', DIRECTED, true)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'blocks', reversed: true },
    });
    expect(getCanonicalTaskRelationship('z', 'a', DIRECTED, true)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'blocks' },
    });
  });

  it('never stores a direction for a symmetric type', () => {
    expect(getCanonicalTaskRelationship('a', 'z', SYMMETRIC, false)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'related-to' },
    });
    expect(getCanonicalTaskRelationship('z', 'a', SYMMETRIC, false)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'related-to' },
    });
  });

  it('compares IDs by deterministic JavaScript code-unit order', () => {
    expect(getCanonicalTaskRelationship('Z', 'a', DIRECTED, false)).toEqual({
      holderTaskId: 'Z',
      relationship: { targetTaskId: 'a', typeId: 'blocks' },
    });
  });
});

describe('getRelatedTasksByTaskId', () => {
  it('reads each fact from both endpoints with the right label', () => {
    const state = stateOf([
      createMockTask({
        id: 'a',
        relationships: [
          { targetTaskId: 'b', typeId: 'blocks' },
          { targetTaskId: 'b', typeId: 'causes' },
        ],
      }),
      createMockTask({
        id: 'b',
        relationships: [{ targetTaskId: 'a', typeId: 'related-to' }],
      }),
    ]);

    const linksByTaskId = getRelatedTasksByTaskId(state, TYPES);

    expect(
      linksByTaskId
        .get('a')
        ?.map(({ task, typeId, isReversed }) => [task.id, typeId, isReversed]),
    ).toEqual([
      ['b', 'blocks', false],
      ['b', 'causes', false],
      ['b', 'related-to', false],
    ]);
    expect(
      linksByTaskId
        .get('b')
        ?.map(({ task, typeId, isReversed }) => [task.id, typeId, isReversed]),
    ).toEqual([
      ['a', 'related-to', false],
      ['a', 'blocks', true],
      ['a', 'causes', true],
    ]);
  });

  it('skips relationships whose type id is unknown', () => {
    const state = stateOf([
      createMockTask({ id: 'a', relationships: [{ targetTaskId: 'b', typeId: 'gone' }] }),
      createMockTask({ id: 'b' }),
    ]);

    expect(getRelatedTasksByTaskId(state, TYPES).get('a')).toBeUndefined();
  });
});

describe('getTaskRelationshipLabel', () => {
  it('translates a default label while it is unedited', () => {
    expect(getTaskRelationshipLabel(DIRECTED, false).key).toBeTruthy();
    expect(getTaskRelationshipLabel(DIRECTED, true).key).toBeTruthy();
    expect(getTaskRelationshipLabel(DIRECTED, false).text).toBeUndefined();
  });

  it('renders a renamed default verbatim', () => {
    const renamed: TaskRelationshipType = { ...DIRECTED, forwardLabel: 'enables' };

    expect(getTaskRelationshipLabel(renamed, false)).toEqual({ text: 'enables' });
  });

  it('renders a symmetric type the same from both ends', () => {
    const forward = getTaskRelationshipLabel(SYMMETRIC, false);

    expect(forward.key).toBeTruthy();
    expect(getTaskRelationshipLabel(SYMMETRIC, true)).toEqual(forward);
  });

  it('renders a custom label verbatim', () => {
    expect(getTaskRelationshipLabel(CUSTOM, false)).toEqual({ text: 'depends on' });
  });
});

describe('sanitizeTaskRelationships', () => {
  const source = { id: 'a' };

  it('drops a relationship the other endpoint must hold', () => {
    expect(
      sanitizeTaskRelationships({
        source,
        stored: [],
        requested: [{ targetTaskId: '0-lower', typeId: 'blocks' }],
      }),
    ).toEqual([]);
  });

  it('drops duplicates of the same fact but keeps the other direction', () => {
    expect(
      sanitizeTaskRelationships({
        source,
        stored: [],
        requested: [
          { targetTaskId: 'z', typeId: 'blocks' },
          { targetTaskId: 'z', typeId: 'blocks' },
          { targetTaskId: 'z', typeId: 'blocks', reversed: true },
        ],
      }),
    ).toEqual([
      { targetTaskId: 'z', typeId: 'blocks' },
      { targetTaskId: 'z', typeId: 'blocks', reversed: true },
    ]);
  });

  it('normalises a pre-type-id label literal at the boundary', () => {
    expect(normalizeTaskRelationship({ targetTaskId: 'z', type: 'blocked by' })).toEqual({
      targetTaskId: 'z',
      typeId: 'blocks',
      reversed: true,
    });
    expect(normalizeTaskRelationship({ targetTaskId: 'z', type: 'related to' })).toEqual({
      targetTaskId: 'z',
      typeId: 'related-to',
    });
  });

  it('keeps a stored legacy relationship when the update resends it', () => {
    const legacy = { targetTaskId: 'z', type: 'blocked by' };

    expect(
      sanitizeTaskRelationships({
        source,
        stored: [legacy],
        requested: [legacy],
      }),
    ).toEqual([{ targetTaskId: 'z', typeId: 'blocks', reversed: true }]);
  });

  it('drops a legacy relationship whose label is unknown', () => {
    expect(
      sanitizeTaskRelationships({
        source,
        stored: [],
        requested: [{ targetTaskId: 'z', type: 'unknown label' }],
      }),
    ).toEqual([]);
  });
});

describe('createRelatedTaskId', () => {
  it('generates an ID that sorts below the source, making the created task the holder', () => {
    const sourceId = 'a-large-source-id';
    for (let i = 0; i < 20; i++) {
      const id = createRelatedTaskId(sourceId);
      expect(id < sourceId).toBeTrue();
      expect(
        getCanonicalTaskRelationship(sourceId, id, DIRECTED, false).holderTaskId,
      ).toBe(id);
    }
  });
});
