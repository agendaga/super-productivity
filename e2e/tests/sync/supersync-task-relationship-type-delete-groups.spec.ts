import { expect, test } from '../../fixtures/supersync.fixture';
import { closeClient } from '../../utils/supersync-helpers';
import {
  updateType,
  addType,
  deleteRelationshipType,
  readTypes,
  setupTwoClients,
  syncBoth,
} from '../../utils/relationship-types';

for (const order of ['a-first', 'b-first'] as const) {
  test(
    '@supersync independent group deletes converge in order ' + order,
    async ({ browser, baseURL, testRunId }) => {
      const { clientA, clientB } = await setupTwoClients(
        browser,
        baseURL!,
        testRunId,
        'RT-groups',
      );
      try {
        for (const id of ['a', 'b', 'c', 'd']) {
          await addType(clientA, {
            id,
            forwardLabel: id < 'c' ? 'links' : 'depends',
            modified: 1700000000000,
          });
        }
        await syncBoth(clientA, clientB, 'a-first');
        for (const client of [clientA, clientB]) {
          expect(Object.keys(await readTypes(client)).sort()).toEqual([
            'a',
            'b',
            'c',
            'd',
          ]);
        }
        await deleteRelationshipType(clientA, 'b', ['a']);
        await deleteRelationshipType(clientB, 'd', ['c']);
        await syncBoth(clientA, clientB, order);
        for (const client of [clientA, clientB]) {
          expect(Object.keys(await readTypes(client))).toEqual([]);
        }
      } finally {
        await Promise.all([closeClient(clientA), closeClient(clientB)]);
      }
    },
  );
}

// Two stale local views of the same collision sibling can choose different
// primaries. A remote edit of the shared sibling groups both deletes together.
for (const reverse of [false, true]) {
  test(
    '@supersync overlapping local groups survive sibling rename reverse=' + reverse,
    async ({ browser, baseURL, testRunId }) => {
      const { clientA, clientB } = await setupTwoClients(
        browser,
        baseURL!,
        testRunId,
        'RT-overlap',
      );
      try {
        const [local, remote] = reverse ? [clientB, clientA] : [clientA, clientB];
        const keep = { id: 'keep', forwardLabel: 'unrelated', modified: 1700000000000 };
        await addType(local, keep);
        for (const id of ['a', 'b', 'c'])
          await addType(local, { id, forwardLabel: 'links', modified: 1700000000000 });
        await syncBoth(local, remote, 'a-first');
        expect(Object.keys(await readTypes(remote)).sort()).toEqual([
          'a',
          'b',
          'c',
          'keep',
        ]);
        await deleteRelationshipType(local, 'a', ['b']);
        await deleteRelationshipType(local, 'c', ['b']);
        await updateType(remote, {
          id: 'b',
          forwardLabel: 'renamed',
          modified: 1700000001000,
        });
        await syncBoth(local, remote, 'b-first');
        for (const client of [local, remote]) {
          const types = await readTypes(client);
          expect(Object.keys(types)).toEqual(['keep']);
          expect(types['keep'].forwardLabel).toBe(keep.forwardLabel);
        }
      } finally {
        await Promise.all([closeClient(clientA), closeClient(clientB)]);
      }
    },
  );
}
