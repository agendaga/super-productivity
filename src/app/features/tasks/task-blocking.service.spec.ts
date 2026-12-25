import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { BehaviorSubject, of } from 'rxjs';
import {
  BlockingInputs,
  TaskBlockingService,
  OpenBlockersSnapshot,
  selectBlockingInputs,
} from './task-blocking.service';
import { PluginUserData } from '../../plugins/plugin-persistence.model';
import {
  TASK_DEPENDENCIES_PLUGIN_ID,
  DEPS_STORE_KEY_PREFIX,
} from '../../plugins/util/task-dependencies-data.util';
import { encodeForPersist } from '../../plugins/util/plugin-data-codec';
import { Task } from './task.model';
import { stateOf } from './task.test-helper';
import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { DialogBlockedTaskComponent } from './dialog-blocked-task/dialog-blocked-task.component';

/** One plugin record as the Task Dependencies plugin stores it. */
const depsEntry = (taskId: string, blockedBy: readonly string[]): PluginUserData => ({
  id: `${TASK_DEPENDENCIES_PLUGIN_ID}:deps:${taskId}`,
  data: JSON.stringify({ v: 1, blockedBy: [...blockedBy] }),
});

/**
 * One plugin record whose payload passes the codec's compression threshold,
 * so it is stored `GZ1:`-compressed and decodes asynchronously.
 */
const compressedDepsEntry = async (
  taskId: string,
  blockedBy: readonly string[],
): Promise<PluginUserData> => ({
  id: `${TASK_DEPENDENCIES_PLUGIN_ID}:${DEPS_STORE_KEY_PREFIX}${taskId}`,
  // Padding pushes the payload past the codec's compression threshold; the
  // parser ignores unknown fields.
  data: await encodeForPersist(
    JSON.stringify({ v: 1, blockedBy: [...blockedBy], pad: 'x'.repeat(1100) }),
  ),
});

/** Macrotask loop that outlasts a `GZ1:` decompression in the test browser. */
const untilSettled = async (
  read: () => OpenBlockersSnapshot | undefined,
): Promise<void> => {
  for (let i = 0; i < 50 && !read()?.isSettled; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

/** Macrotask loop that waits for an arbitrary condition. */
const until = async (condition: () => boolean): Promise<void> => {
  for (let i = 0; i < 50 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

/** The settled graph of a snapshot, for assertions. */
const settledBlockers = (
  snapshot: OpenBlockersSnapshot | undefined,
): ReadonlyMap<string, readonly Task[]> | undefined =>
  snapshot?.isSettled === true ? snapshot.openBlockers : undefined;

describe('TaskBlockingService', () => {
  let dialogOpen: jasmine.Spy;
  let service: TaskBlockingService;

  /**
   * The gate reads ONE selector that projects records, task state and the
   * enable flag from one composed state, so the mock models the store's
   * contract directly: one `next` on the subject is ONE dispatch — both
   * slices change together or not at all, exactly as one reducer pass does.
   */
  let inputs$: BehaviorSubject<BlockingInputs>;

  const setInputs = (
    tasks: Task[],
    deps: PluginUserData[],
    isPluginEnabled = true,
  ): void =>
    inputs$.next({
      taskState: stateOf(tasks),
      pluginUserData: deps,
      isPluginEnabled,
    });

  const setup = (
    tasks: Task[],
    {
      isPluginEnabled = true,
      deps = [],
    }: { isPluginEnabled?: boolean; deps?: PluginUserData[] } = {},
    dialogResult: boolean | undefined = true,
  ): void => {
    dialogOpen = jasmine.createSpy('open').and.returnValue({
      afterClosed: () => of(dialogResult),
    });

    inputs$ = new BehaviorSubject<BlockingInputs>({
      taskState: stateOf(tasks),
      pluginUserData: deps,
      isPluginEnabled,
    });

    TestBed.configureTestingModule({
      providers: [
        {
          provide: Store,
          useValue: {
            select: (selector: unknown) => {
              if (selector === selectBlockingInputs) return inputs$;
              throw new Error('Unexpected selector in TaskBlockingService');
            },
          },
        },
        { provide: MatDialog, useValue: { open: dialogOpen } },
      ],
    });
    service = TestBed.inject(TaskBlockingService);
  };

  const blockedPair = (): Task[] => [
    createMockTask({ id: 'blocker', title: 'The blocker' }),
    createMockTask({ id: 'waiting', title: 'Waiting' }),
  ];

  const waitingBlockedByBlocker = [depsEntry('waiting', ['blocker'])];

  it('confirms without a dialog when nothing blocks the task', (done) => {
    setup([createMockTask({ id: 'free' })]);

    service.confirmComplete('free').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).not.toHaveBeenCalled();
      done();
    });
  });

  it('does not prompt while the plugin is disabled, even with blocker records', (done) => {
    setup(blockedPair(), { isPluginEnabled: false, deps: waitingBlockedByBlocker });

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).not.toHaveBeenCalled();
      done();
    });
  });

  it('blocks from the plugin record while the relationships field stays informational', (done) => {
    // A stored informational relationship must never block; only the plugin's
    // deps record does.
    setup(
      [
        createMockTask({
          id: 'blocker',
          title: 'The blocker',
          relationships: [{ targetTaskId: 'waiting', type: 'related to' }],
        }),
        createMockTask({ id: 'waiting', title: 'Waiting' }),
      ],
      { deps: waitingBlockedByBlocker },
    );

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).toHaveBeenCalledOnceWith(DialogBlockedTaskComponent, {
        data: { blockers: ['The blocker'] },
      });
      done();
    });
  });

  it('opens one dialog naming the blockers and returns the user decision', (done) => {
    setup(blockedPair(), { deps: waitingBlockedByBlocker }, true);

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).toHaveBeenCalledOnceWith(DialogBlockedTaskComponent, {
        data: { blockers: ['The blocker'] },
      });
      done();
    });
  });

  it('returns false when the confirmation is cancelled', (done) => {
    setup(blockedPair(), { deps: waitingBlockedByBlocker }, false);

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeFalse();
      done();
    });
  });

  it('treats a done blocker as resolved', (done) => {
    setup(
      [
        createMockTask({ id: 'blocker', isDone: true }),
        createMockTask({ id: 'waiting' }),
      ],
      { deps: waitingBlockedByBlocker },
    );

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).not.toHaveBeenCalled();
      done();
    });
  });

  it('treats a blocker missing from the task state (deleted, archived) as resolved', (done) => {
    setup([createMockTask({ id: 'waiting' })], { deps: waitingBlockedByBlocker });

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).not.toHaveBeenCalled();
      done();
    });
  });

  it('names each blocker once across a batch', (done) => {
    setup(
      [
        createMockTask({ id: 'blocker', title: 'The blocker' }),
        createMockTask({ id: 'waiting-a' }),
        createMockTask({ id: 'waiting-b' }),
      ],
      {
        deps: [depsEntry('waiting-a', ['blocker']), depsEntry('waiting-b', ['blocker'])],
      },
      true,
    );

    service.confirmCompleteMany(['waiting-a', 'waiting-b']).subscribe(() => {
      expect(dialogOpen).toHaveBeenCalledTimes(1);
      expect(dialogOpen.calls.mostRecent().args[1]).toEqual({
        data: { blockers: ['The blocker'] },
      });
      done();
    });
  });

  it('does not warn when a batch completes a blocker and its blocked task together', (done) => {
    setup(blockedPair(), { deps: waitingBlockedByBlocker });

    service.confirmCompleteMany(['blocker', 'waiting']).subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).not.toHaveBeenCalled();
      done();
    });
  });

  it('names only the external blocker of a batch, never one of its own members', (done) => {
    setup(
      [
        createMockTask({ id: 'inner', title: 'Inner blocker' }),
        createMockTask({ id: 'waiting-a' }),
        createMockTask({ id: 'waiting-b' }),
        createMockTask({ id: 'external', title: 'External blocker' }),
      ],
      {
        deps: [
          depsEntry('waiting-b', ['inner']),
          depsEntry('waiting-a', ['external']),
          depsEntry('waiting-b', ['external']),
        ],
      },
      true,
    );

    service.confirmCompleteMany(['inner', 'waiting-a', 'waiting-b']).subscribe(() => {
      expect(dialogOpen).toHaveBeenCalledOnceWith(DialogBlockedTaskComponent, {
        data: { blockers: ['External blocker'] },
      });
      done();
    });
  });

  it('runs the imperative callback when the completion is confirmed', () => {
    setup(blockedPair(), { deps: waitingBlockedByBlocker }, true);
    const onConfirm = jasmine.createSpy('onConfirm');

    service.confirmCompleteAnd('waiting', onConfirm);

    expect(onConfirm).toHaveBeenCalledOnceWith();
  });

  it('does not run the imperative callback when the confirmation is cancelled', () => {
    setup(blockedPair(), { deps: waitingBlockedByBlocker }, false);
    const onConfirm = jasmine.createSpy('onConfirm');

    service.confirmCompleteAnd('waiting', onConfirm);

    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('ignores stored data outside the plugin deps keyspace', (done) => {
    setup(blockedPair(), {
      deps: [
        { id: `${TASK_DEPENDENCIES_PLUGIN_ID}:unrelated`, data: '{"v":1}' },
        {
          id: `other-plugin:deps:waiting`,
          data: JSON.stringify({ v: 1, blockedBy: ['blocker'] }),
        },
        { id: `${TASK_DEPENDENCIES_PLUGIN_ID}:deps:`, data: '{}' },
      ],
    });

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).not.toHaveBeenCalled();
      done();
    });
  });

  it('exposes the open blockers map for the auto-complete suppression', (done) => {
    setup(blockedPair(), { deps: waitingBlockedByBlocker });

    service.openBlockersByTaskId$.subscribe((snapshot) => {
      if (!snapshot.isSettled) return;
      expect(snapshot.openBlockers.get('waiting')?.map((task) => task.id)).toEqual([
        'blocker',
      ]);
      done();
    });
  });

  it('emits an empty map while the plugin is disabled', (done) => {
    setup(blockedPair(), { isPluginEnabled: false, deps: waitingBlockedByBlocker });

    service.openBlockersByTaskId$.subscribe((snapshot) => {
      if (!snapshot.isSettled) return;
      expect(snapshot.openBlockers.size).toBe(0);
      done();
    });
  });

  it('marks the graph unknown while a compressed record is decoding, then reflects it', async () => {
    // The live-subscriber shape of the external reproduction: with the
    // pipeline hot and the graph settled empty, a compressed (`GZ1:`) blocker
    // record lands in state. The snapshot must go UNKNOWN in the same tick —
    // not keep serving the old graph — and only settle once the record has
    // decoded.
    setup(blockedPair(), { deps: [] });

    let snapshot: OpenBlockersSnapshot | undefined;
    service.openBlockersByTaskId$.subscribe((value) => (snapshot = value));
    expect(snapshot?.isSettled).toBeTrue();
    expect(settledBlockers(snapshot)?.size).toBe(0);

    const entry = await compressedDepsEntry('waiting', ['blocker']);
    setInputs(blockedPair(), [entry]);

    // The record is in state but still decoding: the graph must read as
    // unknown right now, in the same tick.
    expect(snapshot?.isSettled).toBeFalse();

    await untilSettled(() => snapshot);
    expect(snapshot?.isSettled).toBeTrue();
    expect(
      settledBlockers(snapshot)
        ?.get('waiting')
        ?.map((task) => task.id),
    ).toEqual(['blocker']);
  });

  it('never re-serves a settled graph from before a record replaced in the same dispatch', () => {
    // The auto-complete suppression samples this stream at action time, and
    // a remote op-log hydration can replace a record AND add its open
    // blocker task in ONE reducer pass. The settled graph keyed to the
    // replaced record must not escape even for one emission — it predates
    // the record now in state — even though the replaced record's own graph
    // would have authorized.
    const waitingTask = createMockTask({ id: 'waiting', title: 'Waiting' });
    setup([waitingTask], {
      deps: [depsEntry('waiting', ['resolved-blocker'])],
    });
    const snapshots: OpenBlockersSnapshot[] = [];
    service.openBlockersByTaskId$.subscribe((value) => snapshots.push(value));

    // Settled baseline (the subscribe burst's last emission is settled): the
    // only named blocker is absent from the task state (deleted, archived),
    // so the graph authorizes.
    const baseline = snapshots[snapshots.length - 1];
    expect(baseline?.isSettled).toBeTrue();
    expect(settledBlockers(baseline)?.size).toBe(0);
    snapshots.length = 0;

    // ONE dispatch: the record now also names a blocker that arrives open in
    // the same reducer pass.
    const openBlocker = createMockTask({ id: 'late-blocker', title: 'Late blocker' });
    setInputs(
      [waitingTask, openBlocker],
      [depsEntry('waiting', ['resolved-blocker', 'late-blocker'])],
    );

    // Every settled snapshot emitted by the dispatch names the new blocker —
    // none of them is the old, authorizing graph.
    const settledAfterDispatch = snapshots.filter((s) => s.isSettled);
    expect(settledAfterDispatch.length).toBeGreaterThan(0);
    for (const snapshot of settledAfterDispatch) {
      expect(snapshot.openBlockers.get('waiting')?.map((task) => task.id)).toEqual([
        'late-blocker',
      ]);
    }
  });

  it('does not authorize a confirmation arriving during a record’s decode window', async () => {
    // Mirrors the external reproduction end to end: a live subscriber keeps
    // the shared pipeline hot, the graph is settled and empty, a compressed
    // blocker record lands, and confirmCompleteMany is called immediately.
    // The stale graph must not authorize silently — the gate stays undecided
    // until the decode resolves and then prompts, naming the blocker.
    // The decision itself is awaited: the confirmation pipeline's decode is
    // independent of the live pipeline's, so only the decision proves the
    // wait ended.
    setup(blockedPair(), { deps: [] });
    service = TestBed.inject(TaskBlockingService);

    let snapshot: OpenBlockersSnapshot | undefined;
    service.openBlockersByTaskId$.subscribe((value) => (snapshot = value));
    expect(snapshot?.isSettled).toBeTrue();

    const entry = await compressedDepsEntry('waiting', ['blocker']);
    setInputs(blockedPair(), [entry]);
    expect(snapshot?.isSettled).toBeFalse();

    let decided: boolean | undefined;
    service.confirmCompleteMany(['waiting']).subscribe((isConfirmed) => {
      decided = isConfirmed;
    });

    // Still inside the decode window: the decision has not been made, and in
    // particular the OLD (empty) graph has not authorized it.
    expect(decided).toBeUndefined();
    expect(dialogOpen).not.toHaveBeenCalled();

    await until(() => decided !== undefined);
    expect(decided).toBeTrue();
    expect(dialogOpen).toHaveBeenCalledOnceWith(DialogBlockedTaskComponent, {
      data: { blockers: ['The blocker'] },
    });
  });

  it('prompts, never authorizes, when ONE dispatch replaces a decoding record and adds its open blocker', async () => {
    // The external reproduction: a compressed 42-blocker record is decoding,
    // the confirmation is waiting, and ONE reducer pass (op-log bulk
    // hydration) replaces it with a plain 41-blocker record and adds its new
    // open blocker task. The confirmation must not be authorized on the old
    // graph (or on a stale pairing); after the dispatch settles it prompts,
    // naming the new blocker.
    setup([createMockTask({ id: 'waiting', title: 'Waiting' })]);
    service = TestBed.inject(TaskBlockingService);

    let snapshot: OpenBlockersSnapshot | undefined;
    service.openBlockersByTaskId$.subscribe((value) => (snapshot = value));
    expect(snapshot?.isSettled).toBeTrue();

    const waitingTask = createMockTask({ id: 'waiting', title: 'Waiting' });
    const oldBlockers = Array.from({ length: 42 }, (_, i) => `old-blocker-${i}`);
    const compressed = await compressedDepsEntry('waiting', oldBlockers);
    setInputs([waitingTask], [compressed]);
    expect(snapshot?.isSettled).toBeFalse();

    let decided: boolean | undefined;
    service.confirmCompleteMany(['waiting']).subscribe((isConfirmed) => {
      decided = isConfirmed;
    });
    expect(decided).toBeUndefined();
    expect(dialogOpen).not.toHaveBeenCalled();

    // ONE dispatch: the replaced record drops one old blocker and adds the
    // newly created open blocker, which lands in the task state in the same
    // reducer pass.
    const lateBlocker = createMockTask({ id: 'late-blocker', title: 'Late blocker' });
    setInputs(
      [waitingTask, lateBlocker],
      [depsEntry('waiting', [...oldBlockers.slice(1), 'late-blocker'])],
    );

    expect(decided).toBeTrue();
    expect(dialogOpen).toHaveBeenCalledOnceWith(DialogBlockedTaskComponent, {
      data: { blockers: ['Late blocker'] },
    });
  });
});
