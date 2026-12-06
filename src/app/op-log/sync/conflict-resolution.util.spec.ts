import {
  isDeleteWinsOperation,
  LWW_PLANNING_OPTIONS,
  mergeMarkedDeleteWinsOps,
} from './conflict-resolution.util';
import { isMarkerDeleteWinsOperation } from './delete-wins.registry';
import {
  ActionType,
  extractActionPayload,
  Operation,
  OpType,
} from '../core/operation.types';
import {
  deleteTag,
  deleteTags,
  TAG_DELETE_WINS_MARKER,
} from '../../features/tag/store/tag.actions';
import {
  deleteTaskRelationshipType,
  TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER,
} from '../../features/task-relationship-type/store/task-relationship-type.actions';

/**
 * #11489: a marked single-tag delete wins over a concurrent edit of the tag,
 * like a marked project delete. These pin the classifier's admission rules.
 */
describe('tag delete-wins classifier (#11489)', () => {
  const tagDelete = (
    overrides: Partial<Operation> = {},
    actionPayload?: unknown,
  ): Operation => ({
    id: 'op-1',
    clientId: 'clientA',
    actionType: ActionType.TAG_DELETE,
    opType: OpType.Delete,
    entityType: 'TAG',
    entityId: 'tag-1',
    payload: {
      actionPayload: actionPayload ?? { id: 'tag-1', [TAG_DELETE_WINS_MARKER]: true },
      entityChanges: [],
    },
    vectorClock: { clientA: 1 },
    timestamp: 1_000,
    schemaVersion: 1,
    ...overrides,
  });

  it('stamps the marker on every new deleteTag action, but not on deleteTags', () => {
    expect(deleteTag({ id: 'tag-1' })[TAG_DELETE_WINS_MARKER]).toBe(true);
    expect(
      (deleteTags({ ids: ['tag-1'] }) as unknown as Record<string, unknown>)[
        TAG_DELETE_WINS_MARKER
      ],
    ).toBeUndefined();
  });

  it('admits a marked single-tag delete whose payload id matches entityId', () => {
    expect(isDeleteWinsOperation(tagDelete())).toBe(true);
    expect(LWW_PLANNING_OPTIONS.isDeleteWinsAction(tagDelete())).toBe(true);
  });

  it('admits the marker regardless of schema version (no barrier)', () => {
    expect(isDeleteWinsOperation(tagDelete({ schemaVersion: 1 }))).toBe(true);
    expect(
      isDeleteWinsOperation(tagDelete({ schemaVersion: undefined as unknown as number })),
    ).toBe(true);
  });

  it('rejects an unmarked tag delete (released client / stored before)', () => {
    expect(isDeleteWinsOperation(tagDelete({}, { id: 'tag-1' }))).toBe(false);
    expect(
      isDeleteWinsOperation(
        tagDelete({}, { id: 'tag-1', [TAG_DELETE_WINS_MARKER]: 'true' }),
      ),
    ).toBe(false);
  });

  it('rejects deleteTags even when a payload carries the marker', () => {
    const bulk = tagDelete(
      {
        actionType: ActionType.TAG_DELETE_MULTIPLE,
        entityId: undefined,
        entityIds: ['tag-1', 'tag-2'],
      },
      { ids: ['tag-1', 'tag-2'], id: 'tag-1', [TAG_DELETE_WINS_MARKER]: true },
    );
    expect(isDeleteWinsOperation(bulk)).toBe(false);
  });

  it('rejects a marked delete retargeted onto another tag (entityId mismatch)', () => {
    expect(isDeleteWinsOperation(tagDelete({ entityId: 'tag-victim' }))).toBe(false);
    expect(isDeleteWinsOperation(tagDelete({}, { [TAG_DELETE_WINS_MARKER]: true }))).toBe(
      false,
    );
  });

  it('rejects malformed ops without throwing', () => {
    expect(
      isDeleteWinsOperation(
        tagDelete({ payload: null as unknown as Operation['payload'] }),
      ),
    ).toBe(false);
    expect(isDeleteWinsOperation(tagDelete({ opType: OpType.Update }))).toBe(false);
    expect(isDeleteWinsOperation(tagDelete({ entityType: 'PROJECT' }))).toBe(false);
  });

  it('accepts the marker in a flat (non multi-entity) payload', () => {
    expect(
      isDeleteWinsOperation(
        tagDelete({ payload: { id: 'tag-1', [TAG_DELETE_WINS_MARKER]: true } }),
      ),
    ).toBe(true);
  });

  it('picks a marked tag delete as the replacement base, preserving its payload', () => {
    const update = tagDelete({
      id: 'upd',
      opType: OpType.Update,
      actionType: ActionType.TAG_UPDATE,
    });
    const marked = tagDelete({ id: 'del' });
    const merged = mergeMarkedDeleteWinsOps([update, marked]);
    expect(merged?.id).toBe('del');
    expect(merged?.payload).toEqual(marked.payload);
    expect(mergeMarkedDeleteWinsOps([tagDelete({}, { id: 'tag-1' })])).toBeUndefined();
  });
  it('takes the latest marked tag delete as the replacement base (#11489)', () => {
    const older = tagDelete({ id: 'del-old', timestamp: 1_000 });
    const newer = tagDelete({ id: 'del-new', timestamp: 2_000 });
    const tieA = tagDelete({ id: 'del-a', timestamp: 3_000 });
    const tieB = tagDelete({ id: 'del-b', timestamp: 3_000 });
    expect(mergeMarkedDeleteWinsOps([newer, older])?.id).toBe('del-new');
    expect(mergeMarkedDeleteWinsOps([older, newer])?.id).toBe('del-new');
    expect(mergeMarkedDeleteWinsOps([tieB, tieA])?.id).toBe('del-b');
    expect(mergeMarkedDeleteWinsOps([tieA, tieB])?.id).toBe('del-b');
    // A single-entity delete keeps its wire shape: no `entityIds` mirror of
    // `entityId` (the shape getOpEntityIds calls legacy/malformed).
    expect(mergeMarkedDeleteWinsOps([newer, older])?.entityIds).toBeUndefined();
  });
});

/**
 * #17: deleting a relationship type removes it and every relationship using it.
 * A concurrent offline rename must not resurrect it, so the delete carries the
 * same delete-wins precedence as a single-tag delete.
 */
describe('task relationship type delete-wins classifier (#17)', () => {
  const typeDelete = (
    overrides: Partial<Operation> = {},
    actionPayload?: unknown,
  ): Operation => ({
    id: 'op-1',
    clientId: 'clientA',
    actionType: ActionType.RELATIONSHIP_TYPE_DELETE,
    opType: OpType.Delete,
    entityType: 'TASK_RELATIONSHIP_TYPE',
    entityId: 'type-a',
    payload: {
      actionPayload: actionPayload ?? {
        id: 'type-a',
        [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: true,
      },
      entityChanges: [],
    },
    vectorClock: { clientA: 1 },
    timestamp: 1_000,
    schemaVersion: 1,
    ...overrides,
  });

  it('stamps the marker on every new delete action', () => {
    expect(
      deleteTaskRelationshipType({ id: 'type-a' })[
        TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER
      ],
    ).toBe(true);
  });

  it('admits a marked delete whose payload id matches entityId', () => {
    expect(isDeleteWinsOperation(typeDelete())).toBe(true);
    expect(LWW_PLANNING_OPTIONS.isDeleteWinsAction(typeDelete())).toBe(true);
  });

  it('rejects an unmarked delete (older local data, or another client)', () => {
    expect(isDeleteWinsOperation(typeDelete({}, { id: 'type-a' }))).toBe(false);
    expect(
      isDeleteWinsOperation(
        typeDelete(
          {},
          { id: 'type-a', [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: 'true' },
        ),
      ),
    ).toBe(false);
  });

  it('rejects a marked delete retargeted onto another type (entityId mismatch)', () => {
    expect(isDeleteWinsOperation(typeDelete({ entityId: 'causes' }))).toBe(false);
    expect(
      isDeleteWinsOperation(
        typeDelete({}, { [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: true }),
      ),
    ).toBe(false);
  });

  it('rejects an update or another entity type carrying the marker', () => {
    expect(isDeleteWinsOperation(typeDelete({ opType: OpType.Update }))).toBe(false);
    expect(isDeleteWinsOperation(typeDelete({ entityType: 'TAG' }))).toBe(false);
    expect(isDeleteWinsOperation(typeDelete({ actionType: ActionType.TAG_DELETE }))).toBe(
      false,
    );
  });

  it('rejects malformed ops without throwing', () => {
    expect(
      isDeleteWinsOperation(
        typeDelete({ payload: null as unknown as Operation['payload'] }),
      ),
    ).toBe(false);
  });

  it('keeps delete-wins for a multi-entity delete declaring its collision group (#18)', () => {
    // The delete of a collision winner declares the whole group on the op
    // (`entityIds`), so a concurrent sibling edit is grouped with it. The
    // classifier keys on the AUTHENTICATED payload `id` matching the primary
    // `entityId`, not on the footprint size — that grouping is what makes the
    // delete win the sibling row instead of wedging on the multi-entity stop.
    expect(
      isDeleteWinsOperation(
        typeDelete({
          entityIds: ['type-a', 'merged'],
        }),
      ),
    ).toBe(true);
    expect(
      LWW_PLANNING_OPTIONS.isDeleteWinsAction(
        typeDelete({
          entityIds: ['type-a', 'merged'],
        }),
      ),
    ).toBe(true);
  });

  it('rejects a multi-entity delete that lacks the marker, so it cannot silently win', () => {
    // Same shape as the marked group delete above, but without the marker
    // (an older client, or an op stored before the marker existed): the op is
    // multi-entity by footprint, yet it must NOT delete-wins. It stays an
    // ordinary multi-entity op, so a crossing with a concurrent sibling edit
    // fails closed instead of being settled by silent precedence.
    const unmarkedGroupDelete = typeDelete(
      { entityIds: ['type-a', 'sibling'] },
      { id: 'type-a', additionalIds: ['sibling'] },
    );
    expect(isDeleteWinsOperation(unmarkedGroupDelete)).toBe(false);
    expect(LWW_PLANNING_OPTIONS.isDeleteWinsAction(unmarkedGroupDelete)).toBe(false);
    expect(isMarkerDeleteWinsOperation(unmarkedGroupDelete)).toBe(false);
  });

  it('picks a marked type delete as the replacement base, latest wins', () => {
    const update = typeDelete({
      id: 'upd',
      opType: OpType.Update,
      actionType: ActionType.RELATIONSHIP_TYPE_UPDATE,
    });
    const older = typeDelete({ id: 'del-old', timestamp: 1_000 });
    const newer = typeDelete({ id: 'del-new', timestamp: 2_000 });

    expect(mergeMarkedDeleteWinsOps([update, older])?.id).toBe('del-old');
    expect(mergeMarkedDeleteWinsOps([newer, older])?.id).toBe('del-new');
    expect(mergeMarkedDeleteWinsOps([typeDelete({}, { id: 'type-a' })])).toBeUndefined();
  });

  it('unions the collision-group footprints of same-entity marked deletes (two tabs)', () => {
    // Two tabs share one op log (web build). Each computed its cascade
    // footprint from what it had read at dispatch time, so each delete knows a
    // different collision sibling. The single winning replacement must carry
    // the union, or the sibling only the earlier op knew survives the delete
    // on a client that receives just the replacement.
    const knowsA = typeDelete({
      id: 'del-a',
      timestamp: 1_000,
      entityIds: ['type-a', 'sib-a'],
    });
    const knowsB = typeDelete({
      id: 'del-b',
      timestamp: 2_000,
      entityIds: ['type-a', 'sib-b'],
    });

    const merged = mergeMarkedDeleteWinsOps([knowsA, knowsB]);
    expect(merged?.id).toBe('del-b');
    // Sorted code-unit order, not log order: the same footprint in the same
    // order on every client.
    expect(merged?.entityIds).toEqual(['sib-a', 'sib-b', 'type-a']);
    expect(mergeMarkedDeleteWinsOps([knowsB, knowsA])?.id).toBe('del-b');
    // No payload carries `additionalIds`, so the merge widens the footprint
    // only and the base payload is preserved untouched.
    expect(merged?.payload).toEqual(knowsB.payload);
  });

  it('unions the collision siblings in the replacement payload too (two tabs)', () => {
    // The reducers remove rows by `action.additionalIds`, not by the declared
    // footprint (`entityIds`), so the replacement payload must carry the same
    // union the footprint does: a client that receives just the replacement
    // would otherwise resurrect the sibling only the earlier delete's payload
    // had removed.
    const knowsA = typeDelete(
      {
        id: 'del-a',
        timestamp: 1_000,
        entityIds: ['type-a', 'sib-a'],
      },
      {
        id: 'type-a',
        additionalIds: ['sib-a'],
        [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: true,
      },
    );
    const knowsB = typeDelete(
      {
        id: 'del-b',
        timestamp: 2_000,
        entityIds: ['type-a', 'sib-b'],
      },
      {
        id: 'type-a',
        additionalIds: ['sib-b'],
        [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: true,
      },
    );

    const mergedAB = mergeMarkedDeleteWinsOps([knowsA, knowsB]);
    const mergedBA = mergeMarkedDeleteWinsOps([knowsB, knowsA]);
    // Order-independent: both merges yield the same replacement op.
    for (const merged of [mergedAB, mergedBA]) {
      expect(merged?.id).toBe('del-b');
      expect(merged?.entityIds).toEqual(['sib-a', 'sib-b', 'type-a']);
      expect(extractActionPayload(merged?.payload)).toEqual({
        id: 'type-a',
        additionalIds: ['sib-a', 'sib-b'],
        [TASK_RELATIONSHIP_TYPE_DELETE_WINS_MARKER]: true,
      });
    }
  });
});
