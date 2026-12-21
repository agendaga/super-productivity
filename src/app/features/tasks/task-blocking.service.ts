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
import { TaskState } from './task.model';
import { getBlockingTasksForMany, isTaskBlockingEnabled } from './task-relationship.util';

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
 * surface. In-app paths call `confirmCompleteAnd` / `confirmComplete` /
 * `confirmCompleteMany` before dispatching, so the gate lives in one rule
 * rather than per dialog.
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

  /** Whether the blocking rule and the built-in picker option are active. */
  isEnabled(): boolean {
    this._appFeatures ??= this._store.selectSignal(selectAppFeaturesConfig);
    return isTaskBlockingEnabled(this._appFeatures());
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

  /**
   * Imperative confirm-then-act form for the common shape: runs `onConfirm`
   * only when the user confirms. `destroyRef` keeps the same cancellation
   * discipline as `confirmComplete`: a confirmation that outlives its
   * component is dropped instead of dispatched from a dead component. Sites
   * composing the decision into a larger stream use `confirmComplete` instead.
   */
  confirmCompleteAnd(
    taskId: string,
    onConfirm: () => void,
    destroyRef?: DestroyRef,
  ): void {
    this.confirmComplete(taskId, destroyRef).subscribe((isConfirmed) => {
      if (isConfirmed) onConfirm();
    });
  }

  /**
   * Batch form: one confirmation for every blocker across `taskIds`, resolved
   * in one pass. A blocker that is itself in the batch is not named:
   * completing it and its blocked task together is one intent, not a warning.
   */
  confirmCompleteMany(taskIds: readonly string[]): Observable<boolean> {
    if (!this.isEnabled()) return of(true);

    this._taskState ??= this._store.selectSignal(selectTaskFeatureState);
    const blockers = getBlockingTasksForMany(this._taskState(), taskIds);
    if (blockers.length === 0) return of(true);

    return this._matDialog
      .open<DialogBlockedTaskComponent, DialogBlockedTaskData, boolean>(
        DialogBlockedTaskComponent,
        {
          data: { blockers: blockers.map((task) => task.title) },
        },
      )
      .afterClosed()
      .pipe(map((isConfirmed) => isConfirmed === true));
  }
}

/** Bind a completion prompt to its component so a late answer cannot dispatch after teardown. */
export const injectConfirmComplete = (): ((
  taskId: string,
  onConfirm: () => void,
) => void) => {
  const blocking = inject(TaskBlockingService);
  const destroyRef = inject(DestroyRef);
  return (taskId, onConfirm) =>
    blocking.confirmCompleteAnd(taskId, onConfirm, destroyRef);
};
