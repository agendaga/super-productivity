import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { of } from 'rxjs';
import { TaskBlockingService } from './task-blocking.service';
import { PluginUserData } from '../../plugins/plugin-persistence.model';
import { TASK_DEPENDENCIES_PLUGIN_ID } from '../../plugins/util/task-dependencies-data.util';
import { selectTaskFeatureState } from './store/task.selectors';
import { selectPluginMetadataFeatureState } from '../../plugins/store/plugin-metadata.reducer';
import { selectPluginUserDataFeatureState } from '../../plugins/store/plugin-user-data.reducer';
import { Task } from './task.model';
import { stateOf } from './task.test-helper';
import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { DialogBlockedTaskComponent } from './dialog-blocked-task/dialog-blocked-task.component';

/** One plugin record as the Task Dependencies plugin stores it. */
const depsEntry = (taskId: string, blockedBy: readonly string[]): PluginUserData => ({
  id: `${TASK_DEPENDENCIES_PLUGIN_ID}:deps:${taskId}`,
  data: JSON.stringify({ v: 1, blockedBy: [...blockedBy] }),
});

describe('TaskBlockingService', () => {
  let dialogOpen: jasmine.Spy;
  let service: TaskBlockingService;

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

    TestBed.configureTestingModule({
      providers: [
        {
          provide: Store,
          useValue: {
            select: (selector: unknown) => {
              if (selector === selectTaskFeatureState) return of(stateOf(tasks));
              if (selector === selectPluginUserDataFeatureState) return of(deps);
              if (selector === selectPluginMetadataFeatureState)
                return of([
                  { id: TASK_DEPENDENCIES_PLUGIN_ID, isEnabled: isPluginEnabled },
                ]);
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

    service.openBlockersByTaskId$.subscribe((openBlockers) => {
      expect(openBlockers.get('waiting')?.map((task) => task.id)).toEqual(['blocker']);
      done();
    });
  });

  it('emits an empty map while the plugin is disabled', (done) => {
    setup(blockedPair(), { isPluginEnabled: false, deps: waitingBlockedByBlocker });

    service.openBlockersByTaskId$.subscribe((openBlockers) => {
      expect(openBlockers.size).toBe(0);
      done();
    });
  });
});
