import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { Observable, combineLatest, of } from 'rxjs';
import { map, shareReplay, switchMap, take } from 'rxjs/operators';
import { PluginUserData } from '../../plugins/plugin-persistence.model';
import { selectPluginMetadataFeatureState } from '../../plugins/store/plugin-metadata.reducer';
import { selectPluginUserDataFeatureState } from '../../plugins/store/plugin-user-data.reducer';
import {
  TASK_DEPENDENCIES_PLUGIN_ID,
  decodeBlockersRecord,
  taskIdFromDependencyEntityId,
} from '../../plugins/util/task-dependencies-data.util';
import {
  DialogBlockedTaskComponent,
  DialogBlockedTaskData,
} from './dialog-blocked-task/dialog-blocked-task.component';
import { selectTaskFeatureState } from './store/task.selectors';
import { Task, TaskState } from './task.model';

const EMPTY_BLOCKERS: ReadonlyMap<string, readonly Task[]> = new Map();
/** The shape `_decodeRecords$` emits while no deps record is present. */
const EMPTY_DECODED_RECORDS: (readonly [string, readonly string[]])[] = [];

/**
 * The one place that answers "may this task be completed?" for user intents.
 *
 * Blocking data is owned by the bundled Task Dependencies plugin: its synced
 * `deps:<taskId>` records name each task's blockers, and core only reads them
 * (see ARCHITECTURE-DECISIONS.md). A blocker counts as open while its task
 * exists in the task state and is not done — an archived or deleted blocker is
 * gone from the state, which is the same "resolved" reading the plugin's
 * `getOpenBlockers` makes. Nothing is persisted here, so there is no new op,
 * conflict or replay path. The rule is active only while the plugin is enabled;
 * disabling the plugin turns the prompt off without touching its stored data.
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
  // the selectors is only needed once a completion actually asks. This keeps
  // the service constructible in setups that provide a narrow Store substitute.
  private _openBlockers$?: Observable<ReadonlyMap<string, readonly Task[]>>;

  /**
   * taskId → the tasks that still block it, derived from the plugin's synced
   * records plus the task state. Emits an empty map while the plugin is
   * disabled. The per-entry decode is synchronous for plain records (the
   * common case — blocker lists are tiny) and asynchronous for compressed
   * ones, so consumers must not assume same-tick emission beyond the sources
   * they already treat as live.
   *
   * The stream is shared: the auto-complete suppression effect and every
   * completion confirmation join one pipeline, and while it has no subscriber
   * (and while the plugin is disabled) the plugin's records are neither
   * subscribed to nor decoded.
   */
  get openBlockersByTaskId$(): Observable<ReadonlyMap<string, readonly Task[]>> {
    this._openBlockers$ ??= this._buildOpenBlockers$().pipe(
      shareReplay({ bufferSize: 1, refCount: true }),
    );
    return this._openBlockers$;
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
    return this.openBlockersByTaskId$.pipe(
      take(1),
      switchMap((openBlockers) => {
        const inBatch = new Set(taskIds);
        const titles: string[] = [];
        const named = new Set<string>();
        for (const taskId of taskIds) {
          for (const blocker of openBlockers.get(taskId) ?? []) {
            if (inBatch.has(blocker.id) || named.has(blocker.id)) continue;
            named.add(blocker.id);
            titles.push(blocker.title);
          }
        }
        if (titles.length === 0) return of(true);

        return this._matDialog
          .open<DialogBlockedTaskComponent, DialogBlockedTaskData, boolean>(
            DialogBlockedTaskComponent,
            {
              data: { blockers: titles },
            },
          )
          .afterClosed()
          .pipe(map((isConfirmed) => isConfirmed === true));
      }),
    );
  }

  private _buildOpenBlockers$(): Observable<ReadonlyMap<string, readonly Task[]>> {
    const isPluginEnabled$ = this._store.select(selectPluginMetadataFeatureState).pipe(
      // A narrow store substitute may hold no plugin state at all; read it
      // as "plugin disabled" instead of throwing inside the gate.
      map(
        (metadata) =>
          !!metadata?.some(
            (entry) => entry.id === TASK_DEPENDENCIES_PLUGIN_ID && entry.isEnabled,
          ),
      ),
    );

    // The enabled flag gates the records source itself, so a disabled gate
    // never subscribes to — or decodes — the plugin's records. Re-enabling
    // resubscribes and reads the committed records afresh.
    const blockersByTaskId$ = isPluginEnabled$.pipe(
      switchMap((isPluginEnabled) =>
        isPluginEnabled
          ? this._store
              .select(selectPluginUserDataFeatureState)
              .pipe(switchMap((entries) => this._decodeRecords$(entries ?? [])))
          : of(EMPTY_DECODED_RECORDS),
      ),
      map((records) => {
        const blockersByTaskId = new Map<string, readonly string[]>();
        for (const [taskId, blockedBy] of records) {
          if (blockedBy.length) blockersByTaskId.set(taskId, blockedBy);
        }
        return blockersByTaskId;
      }),
    );

    return combineLatest([
      isPluginEnabled$,
      blockersByTaskId$,
      this._store.select(selectTaskFeatureState),
    ]).pipe(
      map(([isPluginEnabled, blockersByTaskId, taskState]) =>
        isPluginEnabled
          ? this._openBlockersOf(blockersByTaskId, taskState)
          : EMPTY_BLOCKERS,
      ),
    );
  }

  /** One decoded record per deps entry, synchronous while none is compressed. */
  private _decodeRecords$(
    entries: PluginUserData[],
  ): Observable<(readonly [string, readonly string[]])[]> {
    const records: (readonly [string, Observable<readonly string[]>])[] = [];
    for (const entry of entries) {
      const taskId = taskIdFromDependencyEntityId(entry.id);
      if (taskId) records.push([taskId, decodeBlockersRecord(entry.data)] as const);
    }
    if (records.length === 0) return of([]);
    return combineLatest(
      records.map(([taskId, blockedBy$]) =>
        blockedBy$.pipe(map((blockedBy) => [taskId, blockedBy] as const)),
      ),
    );
  }

  private _openBlockersOf(
    blockersByTaskId: ReadonlyMap<string, readonly string[]>,
    taskState: TaskState,
  ): ReadonlyMap<string, readonly Task[]> {
    const entities = taskState?.entities ?? {};
    const openBlockers = new Map<string, readonly Task[]>();
    for (const [taskId, blockedBy] of blockersByTaskId) {
      if (!entities[taskId]) continue;
      const open = blockedBy
        .map((blockerId) => entities[blockerId])
        .filter((blocker): blocker is Task => !!blocker && !blocker.isDone);
      if (open.length) openBlockers.set(taskId, open);
    }
    return openBlockers;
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
