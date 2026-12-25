import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { stateOf } from './task.test-helper';
import {
  createRelatedTaskId,
  deriveBelowSourceId,
  getCanonicalTaskRelationship,
  getRelatedTasksByTaskId,
} from './task-relationship.util';

/** The lowest possible Nano ID: every character is the alphabet's first one. */
const LOWEST_NANO_ID = '-'.repeat(21);

describe('getCanonicalTaskRelationship', () => {
  it('stores the source reading when the source ID sorts first', () => {
    expect(getCanonicalTaskRelationship('a', 'z', 'causes')).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', type: 'causes' },
    });
  });

  it('stores the inverse reading on the lower-ID task when created from the other end', () => {
    expect(getCanonicalTaskRelationship('z', 'a', 'causes')).toEqual({
      holderTaskId: 'a',
      relationship: { targetTaskId: 'z', type: 'caused by' },
    });
  });

  it('compares IDs by deterministic JavaScript code-unit order', () => {
    expect(getCanonicalTaskRelationship('Z', 'a', 'causes')).toEqual({
      holderTaskId: 'Z',
      relationship: { targetTaskId: 'a', type: 'causes' },
    });
  });

  describe('getRelatedTasksByTaskId', () => {
    it('groups every label for each task from both endpoint perspectives', () => {
      const state = stateOf([
        createMockTask({
          id: 'a',
          relationships: [
            { targetTaskId: 'b', type: 'causes' },
            { targetTaskId: 'b', type: 'related to' },
          ],
        }),
        createMockTask({
          id: 'b',
          relationships: [{ targetTaskId: 'a', type: 'related to' }],
        }),
      ]);

      const linksByTaskId = getRelatedTasksByTaskId(state);

      expect(linksByTaskId.get('a')?.map(({ task, type }) => [task.id, type])).toEqual([
        ['b', 'causes'],
        ['b', 'related to'],
      ]);
      expect(linksByTaskId.get('b')?.map(({ task, type }) => [task.id, type])).toEqual([
        ['a', 'related to'],
        ['a', 'caused by'],
      ]);
    });
  });
});

describe('createRelatedTaskId', () => {
  it('generates an ID that sorts below the source, making the created task the holder', () => {
    const sourceId = 'a-large-source-id';
    for (let i = 0; i < 20; i++) {
      const id = createRelatedTaskId(sourceId);
      expect(id < sourceId).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, id, 'causes').holderTaskId).toBe(id);
    }
  });

  it('stays below the lowest possible source, where no Nano draw can sort lower', () => {
    // The lowest Nano ID sorts above or equal to every Nano ID, so the random
    // draws always miss and the deterministic fallback has to produce the ID.
    for (let i = 0; i < 5; i++) {
      expect(createRelatedTaskId(LOWEST_NANO_ID) < LOWEST_NANO_ID).toBeTrue();
    }
  });

  it('mints distinct IDs across repeated creations from one source', () => {
    // The fallback is deterministic, so the walk has to skip the IDs previous
    // create-and-link calls already took from the same source.
    const ids = Array.from({ length: 5 }, () => createRelatedTaskId(LOWEST_NANO_ID));
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('deriveBelowSourceId', () => {
  it('walks the source one Nano character down at its last steppable position', () => {
    expect(deriveBelowSourceId('z'.repeat(21))).toBe('z'.repeat(20) + 'y');
    expect(deriveBelowSourceId('a'.repeat(21))).toBe('a'.repeat(20) + '_');
    expect(deriveBelowSourceId('0'.repeat(21))).toBe('0'.repeat(20) + '-');
  });

  it('steps down at an earlier position when the trailing ones are at the bottom', () => {
    // The trailing `-` cannot go lower, so the walk continues left of it and
    // fills the freed positions with the alphabet's highest character.
    expect(deriveBelowSourceId('b' + '-'.repeat(20))).toBe('a' + 'z'.repeat(20));
  });

  it('shortens a source that is the lowest same-length ID', () => {
    // Nothing sorts below the all-lowest ID at its own length; a prefix does.
    expect(deriveBelowSourceId('-'.repeat(3))).toBe('--');
  });

  it('keeps repeated derivations distinct by skipping what was already handed out', () => {
    // A fresh source, so this test does not depend on which IDs earlier tests
    // already took from other sources (jasmine runs specs in random order).
    const sourceId = 'v'.repeat(21);
    const ids = Array.from({ length: 4 }, () => deriveBelowSourceId(sourceId));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id < sourceId).toBeTrue();
  });

  it('keeps repeated derivations from the lowest source distinct, too', () => {
    // Exact values depend on which IDs earlier callers already took from this
    // source, so assert the invariants the walk guarantees instead.
    const ids = Array.from({ length: 4 }, () => deriveBelowSourceId(LOWEST_NANO_ID));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(LOWEST_NANO_ID.startsWith(id)).toBeTrue();
      expect(id.length).toBeLessThan(LOWEST_NANO_ID.length);
    }
  });
});
