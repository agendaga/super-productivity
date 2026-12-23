import { TaskRelationshipType } from './task-relationship-type.model';
import {
  cleanTaskRelationshipTypeLabel,
  normalizeTaskRelationshipTypeLabel,
  sortTaskRelationshipTypes,
  validateTaskRelationshipTypeDraft,
} from './task-relationship-type.util';
import { T } from '../../t.const';

const TYPE = (
  id: string,
  forwardLabel: string,
  inverseLabel?: string,
  createdAt?: number,
): TaskRelationshipType => ({
  id,
  forwardLabel,
  ...(inverseLabel ? { inverseLabel } : {}),
  modified: 1,
  ...(createdAt !== undefined ? { createdAt } : {}),
});

const TYPES: TaskRelationshipType[] = [TYPE('related-to', 'related to', undefined, 1)];

describe('task relationship type labels', () => {
  it('cleans surrounding and repeated whitespace but keeps capitalization', () => {
    expect(cleanTaskRelationshipTypeLabel('  Depends   On  ')).toBe('Depends On');
  });

  it('compares labels case- and whitespace-insensitively', () => {
    expect(normalizeTaskRelationshipTypeLabel('  Blocked   BY ')).toBe('blocked by');
  });
});

describe('sortTaskRelationshipTypes', () => {
  it('orders by creation time, with the id as tie-break', () => {
    const sorted = sortTaskRelationshipTypes([
      TYPE('z-custom', 'zeta', undefined, 500),
      TYPE('depends-on', 'depends on', 'depended on', 100),
      TYPE('a-custom', 'alpha', undefined, 500),
      TYPE('related-to', 'related to', undefined, 100),
    ]);

    expect(sorted.map((type) => type.id)).toEqual([
      'depends-on',
      'related-to',
      'a-custom',
      'z-custom',
    ]);
  });

  it('treats a missing creation stamp as the oldest value and ties break by id', () => {
    const sorted = sortTaskRelationshipTypes([
      TYPE('z-legacy', 'zeta'),
      TYPE('a-legacy', 'alpha'),
    ]);

    expect(sorted.map((type) => type.id)).toEqual(['a-legacy', 'z-legacy']);
  });

  // Code-unit order, not locale order: the same deterministic rule the
  // vocabulary's label-collision tie-break uses.
  it('breaks creation ties by code-unit id order, so an uppercase id sorts first', () => {
    const sorted = sortTaskRelationshipTypes([
      TYPE('a-custom', 'alpha', undefined, 5),
      TYPE('A-custom', 'Alpha', undefined, 5),
    ]);

    expect(sorted.map((type) => type.id)).toEqual(['A-custom', 'a-custom']);
  });
});

describe('validateTaskRelationshipTypeDraft', () => {
  it('accepts a new symmetric type with a unique label', () => {
    expect(
      validateTaskRelationshipTypeDraft({ forwardLabel: 'depends on' }, TYPES),
    ).toBeNull();
  });

  it('accepts a new directed type with two unique labels', () => {
    expect(
      validateTaskRelationshipTypeDraft(
        { forwardLabel: 'enables', inverseLabel: 'enabled by' },
        TYPES,
      ),
    ).toBeNull();
  });

  it('requires the forward label', () => {
    expect(validateTaskRelationshipTypeDraft({ forwardLabel: '   ' }, TYPES)).toBe(
      T.F.TASK.RELATED_TASKS.LABEL_REQUIRED,
    );
  });

  it('requires both labels once the type is directed', () => {
    expect(
      validateTaskRelationshipTypeDraft(
        { forwardLabel: 'enables', inverseLabel: '  ' },
        TYPES,
      ),
    ).toBe(T.F.TASK.RELATED_TASKS.INVERSE_LABEL_REQUIRED);
  });

  it('rejects a type whose two labels are the same', () => {
    expect(
      validateTaskRelationshipTypeDraft(
        { forwardLabel: 'Blocks', inverseLabel: 'blocks ' },
        TYPES,
      ),
    ).toBe(T.F.TASK.RELATED_TASKS.SAME_LABEL);
  });

  it('rejects a forward label another type already uses, in any case', () => {
    expect(
      validateTaskRelationshipTypeDraft({ forwardLabel: ' Related  To ' }, TYPES),
    ).toBe(T.F.TASK.RELATED_TASKS.DUPLICATE_LABEL);
  });

  it('rejects the reserved built-in blocking labels', () => {
    // The blocking kind is not a vocabulary row, so the reservation is its own
    // rule: a user type named like it would look gated without being so.
    expect(validateTaskRelationshipTypeDraft({ forwardLabel: 'BLOCKED BY' }, TYPES)).toBe(
      T.F.TASK.RELATED_TASKS.DUPLICATE_LABEL,
    );
    expect(
      validateTaskRelationshipTypeDraft(
        { forwardLabel: 'enables', inverseLabel: 'blocks' },
        TYPES,
      ),
    ).toBe(T.F.TASK.RELATED_TASKS.DUPLICATE_LABEL);
  });

  it('rejects a new inverse label that collides with any existing label', () => {
    expect(
      validateTaskRelationshipTypeDraft(
        { forwardLabel: 'enables', inverseLabel: 'related to' },
        TYPES,
      ),
    ).toBe(T.F.TASK.RELATED_TASKS.DUPLICATE_LABEL);
  });

  it('lets a rename keep its own labels', () => {
    expect(
      validateTaskRelationshipTypeDraft(
        { forwardLabel: 'related to' },
        TYPES,
        'related-to',
      ),
    ).toBeNull();
  });
});
