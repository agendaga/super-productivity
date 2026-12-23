import { computed, effect, inject, Injectable, Signal } from '@angular/core';
import { selectAppFeaturesConfig } from '../config/store/global-config.reducer';
import { Store } from '@ngrx/store';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectTaskFeatureState } from './store/task.selectors';
import { RelatedTask, getRelatedTasksByTaskId } from './task-relationship.util';
import { selectTaskRelationshipTypeVocabulary } from '../task-relationship-type/store/task-relationship-type.reducer';

const EMPTY_RELATIONS: RelatedTask[] = [];

const isSameLabel = (a: RelatedTask['label'], b: RelatedTask['label']): boolean =>
  a.key === b.key && a.text === b.text;

const areSameRelations = (
  a: readonly RelatedTask[],
  b: readonly RelatedTask[],
): boolean =>
  a.length === b.length &&
  a.every(
    (related, index) =>
      related.task === b[index]?.task &&
      related.type === b[index]?.type &&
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

  private readonly _features = this._store.selectSignal(selectAppFeaturesConfig);
  private readonly _index = computed(() =>
    this._features()?.isRelatedTasksEnabled
      ? getRelatedTasksByTaskId(this._taskState(), this._vocabulary().typeByTypeId)
      : undefined,
  );
  private readonly _rows = new Map<string, Signal<readonly RelatedTask[]>>();

  // Prune deleted tasks without forcing the lazy index to run.
  private readonly _prune = effect(() => {
    if (!this._features()?.isRelatedTasksEnabled) return;
    const entities = this._taskState().entities;
    for (const id of this._rows.keys()) {
      if (!entities[id]) this._rows.delete(id);
    }
  });

  relatedTasksForTask(taskId: string): Signal<readonly RelatedTask[]> {
    let rows = this._rows.get(taskId);
    if (!rows) {
      rows = computed(() => this._index()?.get(taskId) ?? EMPTY_RELATIONS, {
        equal: areSameRelations,
      });
      this._rows.set(taskId, rows);
    }
    return rows;
  }
}
