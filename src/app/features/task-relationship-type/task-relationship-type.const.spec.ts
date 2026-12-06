import {
  BLOCKING_TASK_RELATIONSHIP_TYPE,
  LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL,
} from './task-relationship-type.const';
import { initialTaskRelationshipTypeState } from './store/task-relationship-type.reducer';

/**
 * The legacy label mapping moved here from the reducer spec: it pins the
 * `task-relationship-type.const` values, not the reducer's behavior.
 */
describe('legacy label mapping', () => {
  it('maps every stored label literal onto its exact stable type id', () => {
    expect(LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL['related to']).toBe('related-to');
    expect(LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL['blocks']).toBe(
      BLOCKING_TASK_RELATIONSHIP_TYPE.id,
    );
    expect(LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL['blocked by']).toBe(
      BLOCKING_TASK_RELATIONSHIP_TYPE.id,
    );
    expect(LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL['causes']).toBe('causes');
    expect(LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL['caused by']).toBe('causes');
  });

  it('resolves the blocking labels to the code-owned kind, not a stored row', () => {
    for (const label of ['blocks', 'blocked by'] as const) {
      const id = LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL[label];
      expect(id).toBe(BLOCKING_TASK_RELATIONSHIP_TYPE.id);
      expect([
        BLOCKING_TASK_RELATIONSHIP_TYPE.forwardLabel,
        BLOCKING_TASK_RELATIONSHIP_TYPE.inverseLabel,
      ]).toContain(label);
    }
  });

  it('maps the removed default labels to ids with no stored definition', () => {
    for (const label of ['related to', 'causes', 'caused by'] as const) {
      const id = LEGACY_RELATIONSHIP_TYPE_ID_BY_LABEL[label];
      expect(initialTaskRelationshipTypeState.entities[id]).toBeUndefined();
    }
  });
});
