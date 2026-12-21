import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { Task, TaskRelationship, TaskState } from './task.model';
import {
  buildTaskRelationshipPickerOptions,
  createRelatedTaskId,
  getBlockingTasks,
  getCanonicalTaskRelationship,
  getRelatedTasks,
  getRelatedTasksByTaskId,
  getStoredFactReading,
  getTaskRelationshipLabel,
  holdsFact,
  isStoredFact,
  normalizeTaskRelationship,
  sanitizeTaskRelationships,
  TaskRelationshipTypeLookup,
} from './task-relationship.util';
import { TaskRelationshipType } from '../task-relationship-type/task-relationship-type.model';
import { BLOCKING_TASK_RELATIONSHIP_TYPE } from '../task-relationship-type/task-relationship-type.const';

const DIRECTED: TaskRelationshipType = BLOCKING_TASK_RELATIONSHIP_TYPE;
const SYMMETRIC: TaskRelationshipType = {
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
const CUSTOM: TaskRelationshipType = {
  id: 'depends-on',
  forwardLabel: 'depends on',
  modified: 1,
};

const TYPES: TaskRelationshipTypeLookup = {
  [DIRECTED.id]: DIRECTED,
  [SYMMETRIC.id]: SYMMETRIC,
  [CAUSES.id]: CAUSES,
  [CUSTOM.id]: CUSTOM,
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

  it('renders a symmetric user type the same from both ends, verbatim', () => {
    const forward = getTaskRelationshipLabel(SYMMETRIC, false);

    expect(forward).toEqual({ text: 'related to' });
    expect(getTaskRelationshipLabel(SYMMETRIC, true)).toEqual(forward);
  });

  it('renders a custom label verbatim', () => {
    expect(getTaskRelationshipLabel(CUSTOM, false)).toEqual({ text: 'depends on' });
  });
});

describe('stored fact resolution', () => {
  const rel = (
    targetTaskId: string,
    typeId: string,
    reversed?: boolean,
  ): TaskRelationship => ({
    targetTaskId,
    typeId,
    ...(reversed ? { reversed: true } : {}),
  });

  const fact = (isReversed: boolean): { typeId: string; isReversed: boolean } => ({
    typeId: 'blocks',
    isReversed,
  });

  describe('getStoredFactReading', () => {
    it('reads the holder copy as held and the other endpoint inverted', () => {
      const relationship = rel('z', 'blocks', true);

      expect(getStoredFactReading(relationship, TYPES, true)).toEqual({
        typeId: 'blocks',
        isReversed: true,
      });
      expect(getStoredFactReading(relationship, TYPES, false)).toEqual({
        typeId: 'blocks',
        isReversed: false,
      });
    });

    it('resolves a stored id through the lookup to its winner id', () => {
      const merged: TaskRelationshipTypeLookup = {
        legacy_collides: { ...CAUSES, id: 'causes' },
      };

      expect(getStoredFactReading(rel('z', 'legacy_collides'), merged, true)).toEqual({
        typeId: 'causes',
        isReversed: false,
      });
    });

    it('returns undefined for an unknown type id instead of a reading', () => {
      expect(getStoredFactReading(rel('z', 'gone'), TYPES, true)).toBeUndefined();
    });
  });

  describe('isStoredFact / holdsFact', () => {
    it('matches the fact only for the same target, type and direction', () => {
      expect(isStoredFact(rel('z', 'blocks'), 'z', fact(false), TYPES, true)).toBeTrue();
      expect(
        isStoredFact(rel('z', 'blocks', true), 'z', fact(false), TYPES, true),
      ).toBeFalse();
      expect(isStoredFact(rel('a', 'blocks'), 'z', fact(false), TYPES, true)).toBeFalse();
      expect(isStoredFact(rel('z', 'causes'), 'z', fact(false), TYPES, true)).toBeFalse();
    });

    it('does not match an unknown stored type id', () => {
      expect(isStoredFact(rel('z', 'gone'), 'z', fact(false), TYPES, true)).toBeFalse();
    });

    it('scans an endpoint for either stored copy of the fact', () => {
      expect(
        holdsFact(
          [rel('y', 'blocks', true), rel('z', 'blocks')],
          'z',
          fact(false),
          TYPES,
          true,
        ),
      ).toBeTrue();
      expect(
        holdsFact(
          [rel('y', 'blocks', true), rel('z', 'causes')],
          'z',
          fact(false),
          TYPES,
          true,
        ),
      ).toBeFalse();
      expect(holdsFact(undefined, 'z', fact(false), TYPES, true)).toBeFalse();
    });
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

describe('getBlockingTasks', () => {
  it('returns the unfinished task that blocks from the stored forward link', () => {
    const state = stateOf([
      createMockTask({
        id: 'blocker',
        relationships: [{ targetTaskId: 'waiting', typeId: 'blocks' }],
      }),
      createMockTask({ id: 'waiting' }),
    ]);

    expect(getBlockingTasks(state, 'waiting').map((task) => task.id)).toEqual([
      'blocker',
    ]);
  });

  it('reads the link from the waiting task as well', () => {
    const state = stateOf([
      createMockTask({ id: 'blocker' }),
      createMockTask({
        id: 'waiting',
        relationships: [{ targetTaskId: 'blocker', typeId: 'blocks', reversed: true }],
      }),
    ]);

    expect(getBlockingTasks(state, 'waiting').map((task) => task.id)).toEqual([
      'blocker',
    ]);
  });

  it('stops blocking when the blocker is done', () => {
    const state = stateOf([
      createMockTask({
        id: 'blocker',
        isDone: true,
        relationships: [{ targetTaskId: 'waiting', typeId: 'blocks' }],
      }),
      createMockTask({ id: 'waiting' }),
    ]);

    expect(getBlockingTasks(state, 'waiting')).toEqual([]);
  });

  it('ignores the inverse direction and other relationship types', () => {
    const state = stateOf([
      createMockTask({
        id: 'blocked',
        relationships: [{ targetTaskId: 'viewer', typeId: 'blocks', reversed: true }],
      }),
      createMockTask({
        id: 'related',
        relationships: [{ targetTaskId: 'viewer', typeId: 'related-to' }],
      }),
      createMockTask({ id: 'viewer' }),
    ]);

    expect(getBlockingTasks(state, 'viewer')).toEqual([]);
  });
});

describe('buildTaskRelationshipPickerOptions', () => {
  it('offers the built-in blocking kind by default', () => {
    expect(
      buildTaskRelationshipPickerOptions([SYMMETRIC, DIRECTED]).map(
        (option) => option.key,
      ),
    ).toEqual(['blocks:f', 'blocks:r', 'related-to:f']);
  });

  it('hides the built-in kind when blocking is switched off', () => {
    expect(
      buildTaskRelationshipPickerOptions([SYMMETRIC, DIRECTED], {
        isIncludeBlocking: false,
      }).map((option) => option.key),
    ).toEqual(['related-to:f']);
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

describe('single-task relationship reads', () => {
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
      relationships: [
        { targetTaskId: 'a', typeId: 'related-to', reversed: true },
        { targetTaskId: 'a', typeId: 'blocks', reversed: true },
      ],
    }),
    createMockTask({ id: 'child', parentId: 'a' }),
  ]);
  it('keeps own links first, collapses mirrored copies and ignores symmetric direction', () => {
    expect(
      getRelatedTasks(state, TYPES, 'b').map((r) => [r.typeId, r.isReversed]),
    ).toEqual([
      ['related-to', false],
      ['blocks', true],
      ['causes', true],
    ]);
  });
  for (const id of ['a', 'b', 'child', 'missing']) {
    it('matches the full index for ' + id, () => {
      expect(getRelatedTasks(state, TYPES, id)).toEqual(
        getRelatedTasksByTaskId(state, TYPES).get(id) ?? [],
      );
    });
  }
});
