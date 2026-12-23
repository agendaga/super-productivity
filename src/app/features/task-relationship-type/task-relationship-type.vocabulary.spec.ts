import { TaskRelationshipType } from './task-relationship-type.model';
import { buildTaskRelationshipTypeVocabulary } from './task-relationship-type.vocabulary';

const type = (
  id: string,
  forwardLabel: string,
  options: { inverseLabel?: string; modified?: number; createdAt?: number } = {},
): TaskRelationshipType => ({
  id,
  forwardLabel,
  ...(options.inverseLabel !== undefined ? { inverseLabel: options.inverseLabel } : {}),
  modified: options.modified ?? 0,
  ...(options.createdAt !== undefined ? { createdAt: options.createdAt } : {}),
});

describe('buildTaskRelationshipTypeVocabulary', () => {
  it('exposes an empty vocabulary with no stored types', () => {
    const vocabulary = buildTaskRelationshipTypeVocabulary([]);

    expect(vocabulary.types).toEqual([]);
    expect(vocabulary.typeByTypeId).toEqual({});
    expect(vocabulary.winnerIdByTypeId.size).toBe(0);
    expect(vocabulary.idsByGroupId.size).toBe(0);
  });

  it('returns one winner per independent record', () => {
    const dependsOn = type('depends-on', 'depends on');
    const relatedTo = type('related-to', 'related to');

    const vocabulary = buildTaskRelationshipTypeVocabulary([dependsOn, relatedTo]);

    expect(vocabulary.types).toEqual([dependsOn, relatedTo]);
    expect(vocabulary.winnerIdByTypeId.get('depends-on')).toBe('depends-on');
    expect(vocabulary.winnerIdByTypeId.get('related-to')).toBe('related-to');
    expect(vocabulary.idsByGroupId.get('depends-on')).toEqual(['depends-on']);
  });

  it('merges labels that differ only by case and whitespace', () => {
    const older = type('older', 'depends on');
    const newer = type('newer', '  DEPENDS  ON  ');

    const vocabulary = buildTaskRelationshipTypeVocabulary([older, newer]);

    expect(vocabulary.types).toEqual([older]);
    expect(vocabulary.winnerIdByTypeId.get('older')).toBe('older');
    expect(vocabulary.winnerIdByTypeId.get('newer')).toBe('older');
    expect(vocabulary.idsByGroupId.get('newer')).toEqual(['older', 'newer']);
    expect(vocabulary.typeByTypeId['newer']).toBe(older);
  });

  it('bridges two records through an inverse label', () => {
    // A directed record's inverse label collides with another record's forward
    // label, so both describe the same vocabulary entry from opposite ends.
    const directed = type('depends-on', 'depends on', {
      inverseLabel: 'depended on',
      createdAt: 1,
    });
    const symmetric = type('user-inverse', 'depended on', { createdAt: 2 });

    const vocabulary = buildTaskRelationshipTypeVocabulary([directed, symmetric]);

    expect(vocabulary.types).toEqual([symmetric]);
    expect(vocabulary.winnerIdByTypeId.get('depends-on')).toBe('user-inverse');
  });

  it('keeps a transitive component together', () => {
    const first = type('first', 'a', { inverseLabel: 'b', createdAt: 1 });
    const second = type('second', 'b', { inverseLabel: 'c', createdAt: 2 });
    const third = type('third', 'C', { createdAt: 3 });

    const vocabulary = buildTaskRelationshipTypeVocabulary([first, second, third]);

    expect(vocabulary.types).toEqual([third]);
    expect([...vocabulary.winnerIdByTypeId.entries()]).toEqual([
      ['first', 'third'],
      ['second', 'third'],
      ['third', 'third'],
    ]);
    expect(new Set(vocabulary.idsByGroupId.get('first'))).toEqual(
      new Set(['first', 'second', 'third']),
    );
  });

  it('picks the most recently created record as the winner', () => {
    const older = type('older', 'depends on', { createdAt: 10 });
    const newer = type('newer', 'depends on', { createdAt: 20 });

    const vocabulary = buildTaskRelationshipTypeVocabulary([older, newer]);

    expect(vocabulary.types).toEqual([newer]);
    expect(vocabulary.winnerIdByTypeId.get('older')).toBe('newer');
  });

  it('ignores a locally re-stamped `modified` when picking the winner', () => {
    // The LWW path rewrites `modified` with each device's local application
    // time, so the stamp differs per replica while `createdAt` does not. The
    // winner must be the same on both.
    const older = type('older', 'depends on', { createdAt: 10, modified: 9_999 });
    const newer = type('newer', 'depends on', { createdAt: 20, modified: 1 });

    const onFirstDevice = buildTaskRelationshipTypeVocabulary([older, newer]);
    const onSecondDevice = buildTaskRelationshipTypeVocabulary([
      { ...older, modified: 5 },
      { ...newer, modified: 7 },
    ]);

    expect(onFirstDevice.winnerIdByTypeId.get('older')).toBe('newer');
    expect(onSecondDevice.winnerIdByTypeId.get('older')).toBe('newer');
  });

  it('treats a missing creation stamp as the oldest value', () => {
    const legacy = type('legacy', 'depends on');
    const created = type('created', 'depends on', { createdAt: 1 });

    const vocabulary = buildTaskRelationshipTypeVocabulary([legacy, created]);

    expect(vocabulary.winnerIdByTypeId.get('legacy')).toBe('created');
  });

  it('breaks a creation tie by id in code-unit order, deterministically', () => {
    const a = type('a', 'depends on', { createdAt: 5 });
    const b = type('b', 'depends on', { createdAt: 5 });

    const forward = buildTaskRelationshipTypeVocabulary([a, b]);
    const reversedInput = buildTaskRelationshipTypeVocabulary([b, a]);

    expect(forward.winnerIdByTypeId.get('a')).toBe('b');
    expect(reversedInput.winnerIdByTypeId.get('a')).toBe('b');
    expect(reversedInput.types).toEqual(forward.types);
  });

  it('sorts the winning definitions in picker order', () => {
    const created = type('custom', 'custom', { createdAt: 3 });
    const defaulted = type('depends-on', 'depends on');

    const vocabulary = buildTaskRelationshipTypeVocabulary([created, defaulted]);

    expect(vocabulary.types).toEqual([defaulted, created]);
  });

  it('ignores blank labels without merging the records', () => {
    const blank = type('blank', '   ');
    const other = type('other', '   ');

    const vocabulary = buildTaskRelationshipTypeVocabulary([blank, other]);

    expect(vocabulary.types.length).toBe(2);
    expect(vocabulary.winnerIdByTypeId.get('blank')).toBe('blank');
    expect(vocabulary.winnerIdByTypeId.get('other')).toBe('other');
  });

  it('does not mutate the records it is given', () => {
    const older = type('older', 'depends on', { createdAt: 1 });
    const newer = type('newer', 'depends on', { createdAt: 2 });
    const types = [older, newer];
    const snapshot = structuredClone(types);

    buildTaskRelationshipTypeVocabulary(types);

    expect(types).toEqual(snapshot);
  });
});

it('preserves group order when a late type bridges two existing groups', () => {
  const vocabulary = buildTaskRelationshipTypeVocabulary([
    type('a', 'one'),
    type('b', 'two'),
    type('c', 'ONE', { inverseLabel: 'one' }),
    type('d', 'two', { inverseLabel: 'one', createdAt: 5 }),
  ]);
  for (const id of ['a', 'b', 'c', 'd']) {
    expect(vocabulary.idsByGroupId.get(id)).toEqual(['a', 'b', 'c', 'd']);
    expect(vocabulary.winnerIdByTypeId.get(id)).toBe('d');
  }
});
