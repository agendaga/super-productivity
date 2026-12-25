import { computed, effect, inject, Injectable, Signal } from '@angular/core';
import { selectAppFeaturesConfig } from '../config/store/global-config.reducer';
import { Store } from '@ngrx/store';
import { Project } from '../project/project.model';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectTaskFeatureState } from './store/task.selectors';
import { RelatedTask, getRelatedTasksByTaskId } from './task-relationship.util';

const EMPTY_RELATIONS: RelatedTask[] = [];

const areSameRelations = (
  a: readonly RelatedTask[],
  b: readonly RelatedTask[],
): boolean =>
  a.length === b.length &&
  a.every(
    (related, index) =>
      related.task === b[index]?.task && related.type === b[index]?.type,
  );

@Injectable({ providedIn: 'root' })
export class TaskRelationshipDisplayService {
  private readonly _store = inject(Store);
  private readonly _taskState = this._store.selectSignal(selectTaskFeatureState);

  readonly projects = this._store.selectSignal(selectAllProjects);

  /**
   * projectId → project, memoized per project-state change. Shared by every
   * related-tasks row so the lookup map is built once instead of once per
   * rendered task row (the component renders once per task in long lists).
   */
  readonly projectsById: Signal<ReadonlyMap<string, Project>> = computed(() => {
    const projectsById = new Map<string, Project>();
    for (const project of this.projects()) projectsById.set(project.id, project);
    return projectsById;
  });

  private readonly _features = this._store.selectSignal(selectAppFeaturesConfig);
  private readonly _index = computed(() =>
    this._features()?.isRelatedTasksEnabled
      ? getRelatedTasksByTaskId(this._taskState())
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
