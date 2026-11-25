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
import { buildTaskRelationshipTypeVocabulary } from '../task-relationship-type.vocabulary';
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
 * Seeds an empty user vocabulary. The blocking kind is code-owned
 * (`BLOCKING_TASK_RELATIONSHIP_TYPE`), so there is no default entity to create:
 * `withDefaultModelSlices` and this initial state both use the empty shape, and
 * `loadAllData` replaces it wholesale afterwards.
 */
export const initialTaskRelationshipTypeState: TaskRelationshipTypeState =
  adapter.getInitialState<TaskRelationshipTypeState>({
    ids: [],
    entities: {},
  });

const _reducer = createReducer<TaskRelationshipTypeState>(
  initialTaskRelationshipTypeState,

  // Data written before this slice existed has no key here: keep the seeded
  // initial state instead of clearing the vocabulary. An empty (or partly
  // emptied) slice is loaded as-is; the blocking kind is not part of it.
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
