import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { stateOf } from './task.test-helper';
import { TaskRelationshipType } from '../task-relationship-type/task-relationship-type.model';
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
  sanitizeTaskRelationships,
  TaskRelationshipTypeLookup,
} from './task-relationship.util';
import { TaskRelationship } from './task.model';

/** User types only: the built-in kinds store the literal and need no lookup. */
const DIRECTED: TaskRelationshipType = {
  id: 'depends-on',
  forwardLabel: 'depends on',
  inverseLabel: 'depended on',
  modified: 0,
};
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

const TYPES: TaskRelationshipTypeLookup = {
  [DIRECTED.id]: DIRECTED,
  [SYMMETRIC.id]: SYMMETRIC,
  [CAUSES.id]: CAUSES,
};

const typedRel = (
  targetTaskId: string,
  typeId: string,
  reversed?: boolean,
): TaskRelationship => ({
  targetTaskId,
  typeId,
  ...(reversed ? { reversed: true } : {}),
});

describe('getCanonicalTaskRelationship', () => {
  it('stores the source reading when the source ID sorts first', () => {
    expect(getCanonicalTaskRelationship('a', 'z', 'blocks')).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', type: 'blocks' },
    });
  });

  it('stores the inverse reading on the lower-ID task when created from the other end', () => {
    expect(getCanonicalTaskRelationship('z', 'a', 'blocks')).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', type: 'blocked by' },
    });
  });

  it('compares IDs by deterministic JavaScript code-unit order', () => {
    expect(getCanonicalTaskRelationship('Z', 'a', 'blocks')).toEqual({
      holderTaskId: 'Z',
      relationship: { targetTaskId: 'a', type: 'blocks' },
    });
  });

  it('stores the forward reading of a user type when the source is the lower-ID holder', () => {
    expect(getCanonicalTaskRelationship('a', 'z', DIRECTED, false)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'depends-on' },
    });
  });

  it('stores the inverse reading on the lower-ID task when created from the other end', () => {
    expect(getCanonicalTaskRelationship('z', 'a', DIRECTED, false)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'depends-on', reversed: true },
    });
  });

  it('keeps the opposite direction a distinct stored fact from either end', () => {
    expect(getCanonicalTaskRelationship('a', 'z', DIRECTED, true)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'depends-on', reversed: true },
    });
    expect(getCanonicalTaskRelationship('z', 'a', DIRECTED, true)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'depends-on' },
    });
  });

  it('never stores a direction for a symmetric user type', () => {
    expect(getCanonicalTaskRelationship('a', 'z', SYMMETRIC, false)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'related-to' },
    });
    expect(getCanonicalTaskRelationship('z', 'a', SYMMETRIC, false)).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', typeId: 'related-to' },
    });
  });
});

describe('getRelatedTasksByTaskId', () => {
  it('groups every label for each task from both endpoint perspectives', () => {
    const state = stateOf([
      createMockTask({
        id: 'a',
        relationships: [
          { targetTaskId: 'b', type: 'blocks' },
          { targetTaskId: 'b', type: 'causes' },
        ],
      }),
      createMockTask({
        id: 'b',
        relationships: [{ targetTaskId: 'a', type: 'related to' }],
      }),
    ]);

    const linksByTaskId = getRelatedTasksByTaskId(state);

    expect(linksByTaskId.get('a')?.map(({ task, type }) => [task.id, type])).toEqual([
      ['b', 'blocks'],
      ['b', 'causes'],
      ['b', 'related to'],
    ]);
    expect(linksByTaskId.get('b')?.map(({ task, type }) => [task.id, type])).toEqual([
      ['a', 'related to'],
      ['a', 'blocked by'],
      ['a', 'caused by'],
    ]);
  });

  it('reads a user type from both endpoints with the right reading', () => {
    const state = stateOf([
      createMockTask({
        id: 'a',
        relationships: [typedRel('b', 'depends-on'), typedRel('b', 'related-to')],
      }),
      createMockTask({ id: 'b' }),
    ]);

    const linksByTaskId = getRelatedTasksByTaskId(state, TYPES);

    expect(
      linksByTaskId
        .get('a')
        ?.map(({ task, typeId, isReversed, label }) => [
          task.id,
          typeId,
          isReversed,
          label,
        ]),
    ).toEqual([
      ['b', 'depends-on', false, { text: 'depends on' }],
      ['b', 'related-to', false, { text: 'related to' }],
    ]);
    expect(
      linksByTaskId
        .get('b')
        ?.map(({ task, typeId, isReversed, label }) => [
          task.id,
          typeId,
          isReversed,
          label,
        ]),
    ).toEqual([
      ['a', 'depends-on', true, { text: 'depended on' }],
      ['a', 'related-to', false, { text: 'related to' }],
    ]);
  });

  it('skips user-type relationships whose type id is unknown', () => {
    const source = createMockTask({
      id: 'a',
      relationships: [typedRel('b', 'gone')],
    });
    const state = stateOf([source, createMockTask({ id: 'b' })]);

    expect(getRelatedTasksByTaskId(state, TYPES).get('a')).toBeUndefined();
    expect(source.relationships).toEqual([typedRel('b', 'gone')]);
  });
});

describe('getTaskRelationshipLabel', () => {
  it('renders a directed user type from both readings, verbatim', () => {
    expect(getTaskRelationshipLabel(DIRECTED, false)).toEqual({ text: 'depends on' });
    expect(getTaskRelationshipLabel(DIRECTED, true)).toEqual({ text: 'depended on' });
  });

  it('renders a symmetric user type the same from both ends', () => {
    const forward = getTaskRelationshipLabel(SYMMETRIC, false);

    expect(forward).toEqual({ text: 'related to' });
    expect(getTaskRelationshipLabel(SYMMETRIC, true)).toEqual(forward);
  });
});

describe('stored fact resolution', () => {
  const fact = (isReversed: boolean): { typeId: string; isReversed: boolean } => ({
    typeId: 'depends-on',
    isReversed,
  });

  describe('getStoredFactReading', () => {
    it('reads the holder copy as held and the other endpoint inverted', () => {
      const relationship = typedRel('z', 'depends-on', true);

      expect(getStoredFactReading(relationship, TYPES, true)).toEqual({
        typeId: 'depends-on',
        isReversed: true,
      });
      expect(getStoredFactReading(relationship, TYPES, false)).toEqual({
        typeId: 'depends-on',
        isReversed: false,
      });
    });

    it('resolves a stored id through the lookup to its winner id', () => {
      const merged: TaskRelationshipTypeLookup = {
        legacy_collides: { ...CAUSES, id: 'causes' },
      };

      expect(
        getStoredFactReading(typedRel('z', 'legacy_collides'), merged, true),
      ).toEqual({
        typeId: 'causes',
        isReversed: false,
      });
    });

    it('returns undefined for an unknown type id instead of a reading', () => {
      expect(getStoredFactReading(typedRel('z', 'gone'), TYPES, true)).toBeUndefined();
    });

    it('returns undefined for a built-in literal, which resolves no fact here', () => {
      expect(
        getStoredFactReading({ targetTaskId: 'z', type: 'blocks' }, TYPES, true),
      ).toBeUndefined();
    });
  });

  describe('isStoredFact / holdsFact', () => {
    it('matches the fact only for the same target, type and direction', () => {
      expect(
        isStoredFact(typedRel('z', 'depends-on'), 'z', fact(false), TYPES, true),
      ).toBeTrue();
      expect(
        isStoredFact(typedRel('z', 'depends-on', true), 'z', fact(false), TYPES, true),
      ).toBeFalse();
      expect(
        isStoredFact(typedRel('a', 'depends-on'), 'z', fact(false), TYPES, true),
      ).toBeFalse();
      expect(
        isStoredFact(typedRel('z', 'causes'), 'z', fact(false), TYPES, true),
      ).toBeFalse();
    });

    it('does not match an unknown stored type id', () => {
      expect(
        isStoredFact(typedRel('z', 'gone'), 'z', fact(false), TYPES, true),
      ).toBeFalse();
    });

    it('scans an endpoint for either stored copy of the fact', () => {
      expect(
        holdsFact(
          [typedRel('y', 'depends-on', true), typedRel('z', 'depends-on')],
          'z',
          fact(false),
          TYPES,
          true,
        ),
      ).toBeTrue();
      expect(
        holdsFact(
          [typedRel('y', 'depends-on', true), typedRel('z', 'causes')],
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

  it('keeps stored entries without re-checking them', () => {
    expect(
      sanitizeTaskRelationships({
        source,
        stored: [{ targetTaskId: 'z', type: 'blocks' }],
        requested: [{ targetTaskId: 'z', type: 'blocks' }],
      }),
    ).toEqual([{ targetTaskId: 'z', type: 'blocks' }]);
  });

  it('drops a built-in relationship the other endpoint must hold', () => {
    expect(
      sanitizeTaskRelationships({
        source,
        stored: [],
        requested: [{ targetTaskId: '0-lower', type: 'blocks' }],
      }),
    ).toEqual([]);
  });

  it('drops a user-type relationship the other endpoint must hold', () => {
    expect(
      sanitizeTaskRelationships({
        source,
        stored: [],
        requested: [typedRel('0-lower', 'depends-on')],
      }),
    ).toEqual([]);
  });

  it('stores a user-type relationship on the lower-ID endpoint with its direction', () => {
    expect(
      sanitizeTaskRelationships({
        source,
        stored: [],
        requested: [
          typedRel('z', 'depends-on'),
          typedRel('z', 'depends-on'),
          typedRel('z', 'depends-on', true),
        ],
      }),
    ).toEqual([typedRel('z', 'depends-on'), typedRel('z', 'depends-on', true)]);
  });

  it('keeps a stored user-type relationship when the update resends it', () => {
    const stored = typedRel('z', 'depends-on', true);

    expect(
      sanitizeTaskRelationships({
        source,
        stored: [stored],
        requested: [stored],
      }),
    ).toEqual([stored]);
  });

  it('drops an invalid user-type row with neither a literal nor a type id', () => {
    expect(
      sanitizeTaskRelationships({
        source,
        stored: [],
        requested: [{ targetTaskId: 'z' } as TaskRelationship],
      }),
    ).toEqual([]);
  });
});

describe('buildTaskRelationshipPickerOptions', () => {
  it('offers one option per reading of a directed type and one for a symmetric type', () => {
    expect(
      buildTaskRelationshipPickerOptions([SYMMETRIC, DIRECTED]).map((option) => [
        option.key,
        option.label,
      ]),
    ).toEqual([
      ['related-to:f', { text: 'related to' }],
      ['depends-on:f', { text: 'depends on' }],
      ['depends-on:r', { text: 'depended on' }],
    ]);
  });
});

describe('createRelatedTaskId', () => {
  it('generates an ID that sorts below the source, making the created task the holder', () => {
    const sourceId = 'a-large-source-id';
    for (let i = 0; i < 20; i++) {
      const id = createRelatedTaskId(sourceId);
      expect(id < sourceId).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, id, 'blocks').holderTaskId).toBe(id);
      expect(
        getCanonicalTaskRelationship(sourceId, id, DIRECTED, false).holderTaskId,
      ).toBe(id);
    }
  });
});

describe('getBlockingTasks', () => {
  it('returns the unfinished task that blocks from the stored forward link', () => {
    const state = stateOf([
      createMockTask({
        id: 'blocker',
        relationships: [{ targetTaskId: 'waiting', type: 'blocks' }],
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
        relationships: [{ targetTaskId: 'blocker', type: 'blocked by' }],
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
        relationships: [{ targetTaskId: 'waiting', type: 'blocks' }],
      }),
      createMockTask({ id: 'waiting' }),
    ]);

    expect(getBlockingTasks(state, 'waiting')).toEqual([]);
  });

  it('ignores the inverse direction and other relationship types', () => {
    const state = stateOf([
      createMockTask({
        id: 'blocked',
        relationships: [{ targetTaskId: 'viewer', type: 'blocked by' }],
      }),
      createMockTask({
        id: 'related',
        relationships: [{ targetTaskId: 'viewer', type: 'related to' }],
      }),
      createMockTask({ id: 'viewer' }),
    ]);

    expect(getBlockingTasks(state, 'viewer')).toEqual([]);
  });

  it('never gates completion over a user-managed type', () => {
    // A user type means a label, not a rule: its rows describe facts to show,
    // so they never ask before completing.
    const state = stateOf([
      createMockTask({
        id: 'blocker',
        relationships: [typedRel('waiting', 'depends-on')],
      }),
      createMockTask({ id: 'waiting' }),
    ]);

    expect(getBlockingTasks(state, 'waiting')).toEqual([]);
  });
});

describe('single-task relationship reads', () => {
  const state = stateOf([
    createMockTask({
      id: 'a',
      relationships: [
        typedRel('b', 'depends-on'),
        typedRel('b', 'causes'),
        { targetTaskId: 'y', type: 'related to' },
      ],
    }),
    createMockTask({
      id: 'b',
      relationships: [
        typedRel('a', 'related-to', true),
        typedRel('a', 'depends-on', true),
        { targetTaskId: 'x', type: 'blocks' },
      ],
    }),
    createMockTask({ id: 'child', parentId: 'a' }),
  ]);

  it('keeps own links first, collapses mirrored copies and ignores symmetric direction', () => {
    expect(
      getRelatedTasks(state, TYPES, 'b').map((r) => [r.typeId, r.isReversed, r.type]),
    ).toEqual([
      ['related-to', false, undefined],
      ['depends-on', true, undefined],
      ['causes', true, undefined],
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
