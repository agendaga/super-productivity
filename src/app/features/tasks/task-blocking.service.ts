import { DestroyRef, inject, Injectable, Signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { map, Observable, of } from 'rxjs';
import { AppFeaturesConfig } from '../config/global-config.model';
import { selectAppFeaturesConfig } from '../config/store/global-config.reducer';
import {
  DialogBlockedTaskComponent,
  DialogBlockedTaskData,
} from './dialog-blocked-task/dialog-blocked-task.component';
import { selectTaskFeatureState } from './store/task.selectors';
import { Task, TaskState } from './task.model';
import { getBlockingTasks } from './task-relationship.util';

/**
 * The one enablement predicate for the blocking rule: related tasks on, and
 * the `blocked by` switch not off. Shared with the auto-complete effect so a
 * third flag change cannot split the two call sites.
 */
export const isTaskBlockingEnabled = (
  features: AppFeaturesConfig | undefined | null,
): boolean =>
  features?.isRelatedTasksEnabled === true &&
  features?.isBlockedByRelationshipsEnabled !== false;

/**
 * The one place that answers "may this task be completed?" for user intents.
 *
 * Being blocked is derived from the stored relationships plus the blocker's
 * done state (`getBlockingTasks`); nothing is persisted, so there is no new op,
 * conflict or replay path. The rule is active only while related tasks are
 * enabled and the `blocked by` switch is on. Turning the switch off hides the
 * kind from the picker and stops the prompt, but existing links stay readable.
 *
 * Completion paths that are not an in-app decision (Android widget or
 * notification, local REST API, app URI, reminder notification) intentionally
 * complete without asking: they are explicit overrides and have no dialog
 * surface. In-app paths call `confirmComplete` / `confirmCompleteMany` before
 * dispatching, so the gate lives in one rule rather than per dialog.
 */
@Injectable({ providedIn: 'root' })
export class TaskBlockingService {
  private readonly _store = inject(Store);
  private readonly _matDialog = inject(MatDialog);
  // Selected lazily: the gate is injected by many task components, and reading
  // a selector is only needed once a completion actually asks. This keeps the
  // service constructible in setups that provide a narrow Store substitute.
  private _taskState?: Signal<TaskState>;
  private _appFeatures?: Signal<AppFeaturesConfig | undefined>;

  private _getTaskState(): TaskState {
    this._taskState ??= this._store.selectSignal(selectTaskFeatureState);
    return this._taskState();
  }

  private _getAppFeatures(): AppFeaturesConfig | undefined {
    this._appFeatures ??= this._store.selectSignal(selectAppFeaturesConfig);
    return this._appFeatures();
  }

  /** Whether the blocking rule and the built-in picker option are active. */
  isEnabled(): boolean {
    return isTaskBlockingEnabled(this._getAppFeatures());
  }

  /**
   * Open (unfinished) tasks that block `taskId`, in display order. Returns an
   * empty list when the rule is off, so callers need no extra branch.
   */
  getOpenBlockers(taskId: string): Task[] {
    if (!this.isEnabled()) return [];
    return getBlockingTasks(this._getTaskState(), taskId);
  }

  /**
   * Resolves `true` when the completion may proceed. Opens the confirmation
   * naming the blockers otherwise; every in-app completion path uses this so
   * they cannot drift apart.
   *
   * Components pass their `DestroyRef` so the shared confirm-then-act shape
   * carries the same cancellation discipline everywhere: a confirmation that
   * outlives its component is dropped instead of dispatched from a dead
   * component. Callers composing the gate into larger streams omit it.
   */
  confirmComplete(taskId: string, destroyRef?: DestroyRef): Observable<boolean> {
    const confirmed = this.confirmCompleteMany([taskId]);
    return destroyRef ? confirmed.pipe(takeUntilDestroyed(destroyRef)) : confirmed;
  }

  /** Batch form: one confirmation for every blocker across `taskIds`. */
  confirmCompleteMany(taskIds: readonly string[]): Observable<boolean> {
    if (!this.isEnabled()) return of(true);

    const taskState = this._getTaskState();
    const blockersById = new Map<string, Task>();
    for (const taskId of taskIds) {
      for (const blocker of getBlockingTasks(taskState, taskId)) {
        blockersById.set(blocker.id, blocker);
      }
    }
    if (blockersById.size === 0) return of(true);

    return this._matDialog
      .open<DialogBlockedTaskComponent, DialogBlockedTaskData, boolean>(
        DialogBlockedTaskComponent,
        {
          data: { blockers: [...blockersById.values()].map((task) => task.title) },
        },
      )
      .afterClosed()
      .pipe(map((isConfirmed) => isConfirmed === true));
  }
}
