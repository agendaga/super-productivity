import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { stateOf } from './task.test-helper';
import {
  createRelatedTaskId,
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
      const id = createRelatedTaskId(sourceId, []);
      expect(id < sourceId).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, id, 'causes').holderTaskId).toBe(id);
    }
  });

  it('mints fresh, distinct IDs for identical inputs, as independent sessions would', () => {
    // The old deterministic fallback derived the same ID for the same source
    // in every session and on every device, so one of two create-and-links
    // was silently swallowed by `addOne`. Generation is stateless and freshly
    // random: two independent call sequences with identical arguments (fresh
    // module graph, same source, same existing ids) must still get different,
    // usable IDs.
    const sourceId = 'a-large-source-id';
    const firstSession = Array.from({ length: 20 }, () =>
      createRelatedTaskId(sourceId, []),
    );
    const secondSession = Array.from({ length: 20 }, () =>
      createRelatedTaskId(sourceId, []),
    );
    const all = [...firstSession, ...secondSession];

    expect(new Set(all).size).toBe(all.length);
    for (const id of all) {
      expect(id < sourceId).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, id, 'causes').holderTaskId).toBe(id);
    }
  });

  it('regenerates when a draw collides with an existing task instead of losing it', () => {
    // The `draw` seam makes the collision deterministic: the first draw sorts
    // below the source but is already taken by an existing task, the second
    // sorts above it, and only the third is acceptable.
    const existing = new Set(['taken-id']);
    const draws = ['taken-id', 'z'.repeat(21), '0-fresh-id'];
    let drawIndex = 0;

    const id = createRelatedTaskId('zz-source', existing, () => draws[drawIndex++]);

    expect(drawIndex).toBe(3);
    expect(id).toBe('0-fresh-id');
    expect(id < 'zz-source').toBeTrue();
    expect(existing.has(id)).toBeFalse();
  });

  it('sustains 30+ successive creations from one source without a hang or throw', () => {
    const sourceId = 'a-source';
    const taken = new Set<string>();
    const ids = Array.from({ length: 40 }, () => {
      const id = createRelatedTaskId(sourceId, taken);
      taken.add(id);
      return id;
    });

    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id < sourceId).toBeTrue();
  });

  it('throws a loud, actionable error when no draw can sort below the source', () => {
    // The lowest possible Nano ID: every Nano draw sorts at or above it, so
    // re-rolling cannot help. The old deterministic fallback silently crafted
    // shortened IDs here; now the failure is loud and no task is lost.
    expect(() => createRelatedTaskId(LOWEST_NANO_ID, [])).toThrowError(/exhausted 100/);
  });
});
