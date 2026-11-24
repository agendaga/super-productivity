import { createEntityAdapter, EntityAdapter } from '@ngrx/entity';
import {
  Action,
  createFeatureSelector,
  createReducer,
  createSelector,
  on,
} from '@ngrx/store';
import {
  TaskRelationshipType,
  TaskRelationshipTypeState,
} from '../task-relationship-type.model';
import { DEFAULT_TASK_RELATIONSHIP_TYPES } from '../task-relationship-type.const';
import { buildTaskRelationshipTypeVocabulary } from '../task-relationship-type.vocabulary';
import { arrayToDictionary } from '../../../util/array-to-dictionary';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import {
  addTaskRelationshipType,
  deleteTaskRelationshipType,
  updateTaskRelationshipType,
} from './task-relationship-type.actions';

export const TASK_RELATIONSHIP_TYPE_FEATURE_NAME = 'taskRelationshipType';

export const adapter: EntityAdapter<TaskRelationshipType> =
  createEntityAdapter<TaskRelationshipType>();

export const selectTaskRelationshipTypeFeatureState =
  createFeatureSelector<TaskRelationshipTypeState>(TASK_RELATIONSHIP_TYPE_FEATURE_NAME);

export const { selectIds, selectEntities, selectAll, selectTotal } =
  adapter.getSelectors();

export const selectAllTaskRelationshipTypes = createSelector(
  selectTaskRelationshipTypeFeatureState,
  selectAll,
);

export const selectTaskRelationshipTypeEntities = createSelector(
  selectTaskRelationshipTypeFeatureState,
  selectEntities,
);

/**
 * The derived vocabulary: one winning definition per label-collision group.
 * The stored entities stay as the user's devices wrote them; the winner is a
 * pure function of those records, so every replica derives the same answer
 * without a merge operation or a cross-entity write. See
 * `buildTaskRelationshipTypeVocabulary`.
 */
export const selectTaskRelationshipTypeVocabulary = createSelector(
  selectTaskRelationshipTypeEntities,
  (entities) =>
    buildTaskRelationshipTypeVocabulary(
      Object.values(entities).filter(
        (type): type is TaskRelationshipType => type !== undefined,
      ),
    ),
);

export const selectTaskRelationshipTypeById = createSelector(
  selectTaskRelationshipTypeFeatureState,
  (state: TaskRelationshipTypeState, props: { id: string }) => state.entities[props.id],
);

/**
 * Seeds the default vocabulary. This is the only place defaults are created:
 * `withDefaultModelSlices` and this initial state both use it for data that
 * predates the slice, and `loadAllData` replaces it wholesale afterwards — so a
 * user who deletes a default type keeps it deleted (a present-but-empty slice is
 * never re-seeded).
 */
export const initialTaskRelationshipTypeState: TaskRelationshipTypeState =
  adapter.getInitialState<TaskRelationshipTypeState>({
    ids: DEFAULT_TASK_RELATIONSHIP_TYPES.map((type) => type.id),
    entities: arrayToDictionary<TaskRelationshipType>([
      ...DEFAULT_TASK_RELATIONSHIP_TYPES,
    ]),
  });

const _reducer = createReducer<TaskRelationshipTypeState>(
  initialTaskRelationshipTypeState,

  // Data written before this slice existed has no key here: keep the seeded
  // initial state instead of clearing the vocabulary. An empty (or partly
  // emptied) slice is loaded as-is, so deleted defaults stay deleted.
  on(loadAllData, (oldState, { appDataComplete }) => {
    // `loadAllData` also accepts the pre-v14 legacy shape, which cannot carry
    // this slice; read it structurally instead of narrowing the payload union.
    const persisted = (
      appDataComplete as { taskRelationshipType?: TaskRelationshipTypeState }
    ).taskRelationshipType;
    return persisted ? persisted : oldState;
  }),

  on(addTaskRelationshipType, (state, { taskRelationshipType }) =>
    adapter.addOne(taskRelationshipType, state),
  ),

  on(updateTaskRelationshipType, (state, { taskRelationshipType }) =>
    // A full definition replaces the record; an absent `inverseLabel` must
    // clear the old one rather than leave a directed type half-edited.
    adapter.setOne(taskRelationshipType, state),
  ),

  on(deleteTaskRelationshipType, (state, { id, additionalIds }) =>
    adapter.removeMany([id, ...(additionalIds ?? [])], state),
  ),
);

export const taskRelationshipTypeReducer = (
  state: TaskRelationshipTypeState = initialTaskRelationshipTypeState,
  action: Action,
): TaskRelationshipTypeState => _reducer(state, action);
