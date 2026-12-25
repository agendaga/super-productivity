import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { stateOf } from './task.test-helper';
import {
  createRelatedTaskId,
  getCanonicalTaskRelationship,
  getRelatedTasksByTaskId,
} from './task-relationship.util';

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
});
