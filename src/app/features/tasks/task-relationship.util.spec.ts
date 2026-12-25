import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { nanoid } from 'nanoid';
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

  it('succeeds via the last position when every earlier position is at the alphabet bottom', () => {
    // Only the last character can move down, so the constructed ID keeps the
    // all-lowest prefix and decrements the final position. The suffix is
    // topped up (see MIN_SUFFIX_CHARS), so repeated calls still mint distinct
    // IDs instead of handing every session the same single lower character.
    const sourceId = '-'.repeat(20) + 'z';
    const ids = Array.from({ length: 10 }, () => createRelatedTaskId(sourceId, []));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id < sourceId).toBeTrue();
      expect(id.startsWith('-'.repeat(20))).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, id, 'causes').holderTaskId).toBe(id);
    }
  });

  it('sustains 50 successive creations, each using the previous result as its source', () => {
    // Rejection sampling failed here 97% of the time for chains of ten: once
    // the source sits low in the Nano alphabet, almost no random draw sorts
    // below it. Constructing one decrementable position per call keeps every
    // step admissible.
    let sourceId = nanoid();
    const taken = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const id = createRelatedTaskId(sourceId, taken);
      expect(id < sourceId).toBeTrue();
      taken.add(id);
      sourceId = id;
    }
  });

  it('produces admissible, unique IDs across 200 random sources', () => {
    const sources = Array.from({ length: 200 }, () => nanoid());
    const ids = sources.map((sourceId) => createRelatedTaskId(sourceId, []));

    expect(new Set(ids).size).toBe(ids.length);
    sources.forEach((sourceId, i) => {
      expect(ids[i] < sourceId).toBeTrue();
      expect(getCanonicalTaskRelationship(sourceId, ids[i], 'causes').holderTaskId).toBe(
        ids[i],
      );
    });
  });

  it('regenerates when a constructed ID collides with an existing task instead of losing it', () => {
    // The `random` seam makes the collision deterministic: the same scripted
    // stream mints the same candidate both times, so the second call's first
    // construction collides with the existing task and must regenerate (fresh
    // position, character and suffix) instead of returning an ID whose add
    // would be silently swallowed by `addOne`.
    const sourceId = '-'.repeat(19) + 'zz';
    const makeScriptedRandom = () => {
      let next = 0;
      return (maxExclusive: number) => next++ % maxExclusive;
    };

    const first = createRelatedTaskId(sourceId, [], makeScriptedRandom());
    const existing = new Set([first]);
    const id = createRelatedTaskId(sourceId, existing, makeScriptedRandom());

    expect(id).not.toBe(first);
    expect(id < sourceId).toBeTrue();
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

  it('throws a loud, actionable error when no lower ID exists at all', () => {
    // The lowest possible Nano ID: every position already holds the alphabet's
    // lowest character in code-unit order, so nothing can be constructed below
    // it. The failure is loud and no task is lost.
    expect(() => createRelatedTaskId(LOWEST_NANO_ID, [])).toThrowError(
      /no lower ID exists/,
    );
  });
});
