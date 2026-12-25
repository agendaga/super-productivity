import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { Observable, combineLatest, of } from 'rxjs';
import { filter, map, shareReplay, startWith, switchMap, take } from 'rxjs/operators';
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

/**
 * The open-blockers graph plus whether it is safe to act on. Compressed
 * (`GZ1:`) records decode ASYNCHRONOUSLY, so between a record landing in the
 * store and its decode resolving the graph is unknown: `isSettled` is false
 * and `openBlockers` is undefined. Consumers must treat that window as
 * fail-safe — prompt or suppress, never silently authorize — because a graph
 * emitted there predates a record that is already in state.
 */
export type OpenBlockersSnapshot =
  | {
      /** Every deps record currently in the store is decoded; the graph is current. */
      readonly isSettled: true;
      readonly openBlockers: ReadonlyMap<string, readonly Task[]>;
    }
  | {
      /** A records update is still decoding; the graph is unknown. */
      readonly isSettled: false;
      readonly openBlockers?: never;
    };

const SETTLED = (
  openBlockers: ReadonlyMap<string, readonly Task[]>,
): OpenBlockersSnapshot => ({ isSettled: true, openBlockers });
const PENDING: OpenBlockersSnapshot = { isSettled: false };

const isSettledSnapshot = (
  snapshot: OpenBlockersSnapshot,
): snapshot is Extract<OpenBlockersSnapshot, { isSettled: true }> => snapshot.isSettled;

/**
 * One decoded deps record. `null` blockers mark the pre-decode window of a
 * generation (emitted synchronously via `startWith`), letting the stage say
 * "records present, not all decoded" in the same tick the store changes.
 */
type DecodedRecord = readonly [taskId: string, blockedBy: readonly string[] | null];

interface RecordsStage {
  readonly isSettled: boolean;
  readonly records: readonly (readonly [string, readonly string[]])[];
}

const SETTLED_NO_RECORDS: RecordsStage = { isSettled: true, records: [] };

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
  private _openBlockers$?: Observable<OpenBlockersSnapshot>;

  /**
   * taskId → the tasks that still block it, derived from the plugin's synced
   * records plus the task state, as an {@link OpenBlockersSnapshot}: while a
   * records update is still decoding (`isSettled: false`) the graph is
   * UNKNOWN, because compressed records decode asynchronously — a graph
   * emitted in that window predates a record already in state. Emits a
   * settled empty map while the plugin is disabled. Plain records (the
   * common case — blocker lists are tiny) decode synchronously, so the
   * settled emission follows the store change in the same tick.
   *
   * The stream is shared: the auto-complete suppression effect joins one
   * pipeline, and while it has no subscriber (and while the plugin is
   * disabled) the plugin's records are neither subscribed to nor decoded.
   * Discrete completions do NOT read this stream — `confirmCompleteMany`
   * builds a fresh pipeline per call so its decision can never ride a replay
   * that predates a record already in state.
   */
  get openBlockersByTaskId$(): Observable<OpenBlockersSnapshot> {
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
    // A fresh pipeline per confirmation, NOT the shared stream: compressed
    // records decode asynchronously, and with no live subscriber the shared
    // replay can hold a graph that predates a record already in state (the
    // record's "still decoding" emission happened on a pipeline nobody was
    // watching). Subscribing anew reads the CURRENT state, and the settled
    // filter below stalls until every record now in state has decoded —
    // a records update arriving mid-wait re-arms the wait (its stage first
    // goes unsettled again). Uncertainty therefore delays the decision, it
    // never silently authorizes on a stale graph.
    return this._buildOpenBlockers$().pipe(
      filter(isSettledSnapshot),
      take(1),
      switchMap(({ openBlockers }) => {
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

  private _buildOpenBlockers$(): Observable<OpenBlockersSnapshot> {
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
    // resubscribes and reads the committed records afresh. `switchMap` keys
    // each records generation to the latest store emission: a newer
    // generation replaces the inner pipeline, so only the latest
    // generation's settle ever passes.
    const recordsStage$ = isPluginEnabled$.pipe(
      switchMap((isPluginEnabled) =>
        isPluginEnabled
          ? this._store
              .select(selectPluginUserDataFeatureState)
              .pipe(switchMap((entries) => this._decodeRecordsStage$(entries ?? [])))
          : of(SETTLED_NO_RECORDS),
      ),
    );

    return combineLatest([
      isPluginEnabled$,
      recordsStage$,
      this._store.select(selectTaskFeatureState),
    ]).pipe(
      map(([isPluginEnabled, stage, taskState]) => {
        if (!isPluginEnabled) return SETTLED(EMPTY_BLOCKERS);
        // A record in state whose decode has not resolved: the graph must not
        // be read, so the snapshot says unknown (fail-safe for consumers).
        if (!stage.isSettled) return PENDING;
        const blockersByTaskId = new Map<string, readonly string[]>();
        for (const [taskId, blockedBy] of stage.records) {
          if (blockedBy.length) blockersByTaskId.set(taskId, blockedBy);
        }
        return SETTLED(this._openBlockersOf(blockersByTaskId, taskState));
      }),
    );
  }

  /**
   * One stage generation per records emission, settling when every record in
   * it has decoded. Each record's decode starts with a synchronous `null`
   * marker, so the generation reports "not settled" in the same tick the
   * store changes — before any asynchronous decompression resolves — and
   * plain records (the common case) settle in that same tick.
   */
  private _decodeRecordsStage$(entries: PluginUserData[]): Observable<RecordsStage> {
    const records$: Observable<DecodedRecord>[] = [];
    for (const entry of entries) {
      const taskId = taskIdFromDependencyEntityId(entry.id);
      if (taskId) {
        records$.push(
          decodeBlockersRecord(entry.data).pipe(
            startWith(null),
            map((blockedBy) => [taskId, blockedBy] as const),
          ),
        );
      }
    }
    if (records$.length === 0) return of(SETTLED_NO_RECORDS);
    return combineLatest(records$).pipe(
      map((records) => ({
        isSettled: records.every(([, blockedBy]) => blockedBy !== null),
        records: records.filter(
          (record): record is readonly [string, readonly string[]] => record[1] !== null,
        ),
      })),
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
