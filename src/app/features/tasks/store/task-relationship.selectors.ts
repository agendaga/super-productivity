import { createSelector } from '@ngrx/store';
import { getRelatedTasks } from '../task-relationship.util';
import { selectTaskFeatureState } from './task.selectors';
import { selectTaskRelationshipTypeEntities } from '../../task-relationship-type/store/task-relationship-type.reducer';

export const selectRelatedTasks = createSelector(
  selectTaskFeatureState,
  selectTaskRelationshipTypeEntities,
  (taskState, types, props: { taskId: string }) =>
    getRelatedTasks(taskState, types, props.taskId),
);
