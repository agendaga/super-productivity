import {
  effect,
  inject,
  Injectable,
  Signal,
  signal,
  WritableSignal,
} from '@angular/core';
import { Store } from '@ngrx/store';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectTaskFeatureState } from './store/task.selectors';
import {
  RelatedTask,
  getRelatedTasksByTaskId,
  TaskRelationshipLabel,
} from './task-relationship.util';
import { selectTaskRelationshipTypeVocabulary } from '../task-relationship-type/store/task-relationship-type.reducer';

const EMPTY_RELATIONS: RelatedTask[] = [];

const isSameLabel = (a: TaskRelationshipLabel, b: TaskRelationshipLabel): boolean =>
  a.key === b.key && a.text === b.text;

const areSameRelations = (
  a: readonly RelatedTask[],
  b: readonly RelatedTask[],
): boolean =>
  a.length === b.length &&
  a.every(
    (related, index) =>
      related.task === b[index]?.task &&
      related.typeId === b[index]?.typeId &&
      related.isReversed === b[index]?.isReversed &&
      isSameLabel(related.label, b[index].label),
  );

@Injectable({ providedIn: 'root' })
export class TaskRelationshipDisplayService {
  private readonly _store = inject(Store);
  private readonly _taskState = this._store.selectSignal(selectTaskFeatureState);
  private readonly _vocabulary = this._store.selectSignal(
    selectTaskRelationshipTypeVocabulary,
  );

  readonly projects = this._store.selectSignal(selectAllProjects);

  private _relatedTasksByTaskId = getRelatedTasksByTaskId(
    this._taskState(),
    this._vocabulary().typeByTypeId,
  );
  private readonly _taskRelationsById = new Map<
    string,
    WritableSignal<readonly RelatedTask[]>
  >();

  constructor() {
    effect(() => {
      const taskState = this._taskState();
      const vocabulary = this._vocabulary();
      this._relatedTasksByTaskId = getRelatedTasksByTaskId(
        taskState,
        vocabulary.typeByTypeId,
      );
      this._taskRelationsById.forEach((taskRelations, taskId) => {
        if (!taskState.entities[taskId]) {
          // Prune the signal of a task that left the task state (deleted):
          // otherwise every rendered row's signal would live for the app's
          // lifetime. A later re-request simply re-creates the signal. (#11)
          this._taskRelationsById.delete(taskId);
          return;
        }
        const nextRelations = this._relatedTasksByTaskId.get(taskId) ?? EMPTY_RELATIONS;
        if (!areSameRelations(taskRelations(), nextRelations)) {
          taskRelations.set(nextRelations);
        }
      });
    });
  }

  relatedTasksForTask(taskId: string): Signal<readonly RelatedTask[]> {
    let taskRelations = this._taskRelationsById.get(taskId);
    if (!taskRelations) {
      taskRelations = signal(this._relatedTasksByTaskId.get(taskId) ?? EMPTY_RELATIONS);
      this._taskRelationsById.set(taskId, taskRelations);
    }
    return taskRelations.asReadonly();
  }
}
