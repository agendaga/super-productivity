import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { signal, WritableSignal } from '@angular/core';
import { of } from 'rxjs';
import { TaskBlockingService } from './task-blocking.service';
import { getBlockingTasks, getBlockingTasksForMany } from './task-relationship.util';
import { selectTaskFeatureState } from './store/task.selectors';
import { selectAppFeaturesConfig } from '../config/store/global-config.reducer';
import { Task, TaskState } from './task.model';
import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { DialogBlockedTaskComponent } from './dialog-blocked-task/dialog-blocked-task.component';

const stateOf = (tasks: Task[]): TaskState => ({
  ids: tasks.map((task) => task.id),
  entities: Object.fromEntries(tasks.map((task) => [task.id, task])),
  currentTaskId: null,
  selectedTaskId: null,
  lastCurrentTaskId: null,
  isDataLoaded: true,
});

const features = (
  overrides: Partial<{
    isRelatedTasksEnabled: boolean;
    isBlockedByRelationshipsEnabled: boolean;
  }> = {},
): { isRelatedTasksEnabled: boolean; isBlockedByRelationshipsEnabled?: boolean } => ({
  isRelatedTasksEnabled: true,
  ...overrides,
});

describe('TaskBlockingService', () => {
  let taskState: WritableSignal<TaskState>;
  let appFeatures: WritableSignal<ReturnType<typeof features>>;
  let dialogOpen: jasmine.Spy;
  let service: TaskBlockingService;

  const setup = (
    tasks: Task[],
    featureOverrides: Parameters<typeof features>[0] = {},
    dialogResult: boolean | undefined = true,
  ): void => {
    taskState = signal(stateOf(tasks));
    appFeatures = signal(features(featureOverrides));
    dialogOpen = jasmine.createSpy('open').and.returnValue({
      afterClosed: () => of(dialogResult),
    });

    TestBed.configureTestingModule({
      providers: [
        {
          provide: Store,
          useValue: {
            selectSignal: (selector: unknown) => {
              if (selector === selectTaskFeatureState) return taskState;
              if (selector === selectAppFeaturesConfig) return appFeatures;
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
    createMockTask({
      id: 'blocker',
      title: 'The blocker',
      relationships: [{ targetTaskId: 'waiting', typeId: 'blocks' }],
    }),
    createMockTask({ id: 'waiting', title: 'Waiting' }),
  ];

  it('is off while related tasks are disabled', () => {
    setup([], { isRelatedTasksEnabled: false });

    expect(service.isEnabled()).toBeFalse();
  });

  it('is off when the blocking switch is turned off', () => {
    setup([], { isBlockedByRelationshipsEnabled: false });

    expect(service.isEnabled()).toBeFalse();
  });

  it('confirms without a dialog when nothing blocks the task', (done) => {
    setup([createMockTask({ id: 'free' })]);

    service.confirmComplete('free').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).not.toHaveBeenCalled();
      done();
    });
  });

  it('opens one dialog naming the blockers and returns the user decision', () => {
    setup(blockedPair(), {}, true);

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).toHaveBeenCalledOnceWith(DialogBlockedTaskComponent, {
        data: { blockers: ['The blocker'] },
      });
    });
  });

  it('returns false when the confirmation is cancelled', (done) => {
    setup(blockedPair(), {}, false);

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeFalse();
      done();
    });
  });

  it('does not open a dialog when blocking is switched off', (done) => {
    setup(blockedPair(), { isBlockedByRelationshipsEnabled: false });

    service.confirmComplete('waiting').subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).not.toHaveBeenCalled();
      done();
    });
  });

  it('names each blocker once across a batch', () => {
    setup([
      createMockTask({
        id: 'blocker',
        title: 'The blocker',
        relationships: [
          { targetTaskId: 'waiting-a', typeId: 'blocks' },
          { targetTaskId: 'waiting-b', typeId: 'blocks' },
        ],
      }),
      createMockTask({ id: 'waiting-a' }),
      createMockTask({ id: 'waiting-b' }),
    ]);

    service.confirmCompleteMany(['waiting-a', 'waiting-b']).subscribe(() => {
      expect(dialogOpen).toHaveBeenCalledTimes(1);
      expect(dialogOpen.calls.mostRecent().args[1]).toEqual({
        data: { blockers: ['The blocker'] },
      });
    });
  });

  it('does not warn when a batch completes a blocker and its blocked task together', (done) => {
    setup(blockedPair());

    service.confirmCompleteMany(['blocker', 'waiting']).subscribe((isConfirmed) => {
      expect(isConfirmed).toBeTrue();
      expect(dialogOpen).not.toHaveBeenCalled();
      done();
    });
  });

  it('names only the external blocker of a batch, never one of its own members', () => {
    setup([
      createMockTask({
        id: 'inner',
        title: 'Inner blocker',
        relationships: [{ targetTaskId: 'waiting-b', typeId: 'blocks' }],
      }),
      createMockTask({ id: 'waiting-a' }),
      createMockTask({ id: 'waiting-b' }),
      createMockTask({
        id: 'external',
        title: 'External blocker',
        relationships: [
          { targetTaskId: 'waiting-a', typeId: 'blocks' },
          { targetTaskId: 'waiting-b', typeId: 'blocks' },
        ],
      }),
    ]);

    service.confirmCompleteMany(['inner', 'waiting-a', 'waiting-b']).subscribe(() => {
      expect(dialogOpen).toHaveBeenCalledOnceWith(DialogBlockedTaskComponent, {
        data: { blockers: ['External blocker'] },
      });
    });
  });

  it('resolves the batch like the per-task read on a small fixture (guard against drift)', () => {
    // Ids order the storage: a relationship lives on the lower-id endpoint,
    // so the holders (`d9`, `x1`, `x2`, `w1`) sort below their targets.
    const tasks = [
      createMockTask({
        id: 'w1',
        title: 'Waiting one',
        // Blocks the other batch member: completed together, never named.
        relationships: [{ targetTaskId: 'w2', typeId: 'blocks' }],
      }),
      createMockTask({ id: 'w2', title: 'Waiting two' }),
      createMockTask({
        id: 'd9',
        title: 'Done blocker',
        isDone: true,
        relationships: [{ targetTaskId: 'w1', typeId: 'blocks' }],
      }),
      createMockTask({
        id: 'x1',
        title: 'External one',
        relationships: [
          { targetTaskId: 'w1', typeId: 'blocks' },
          { targetTaskId: 'w2', typeId: 'blocks' },
        ],
      }),
      createMockTask({
        id: 'x2',
        title: 'External two',
        relationships: [{ targetTaskId: 'w1', typeId: 'blocks' }],
      }),
    ];
    setup(tasks);
    const storedState = stateOf(tasks);

    // Id by id, the batch helper resolves exactly what the single-task read
    // does, including order.
    for (const id of ['w1', 'w2']) {
      expect(getBlockingTasksForMany(storedState, [id])).toEqual(
        getBlockingTasks(storedState, id),
      );
    }
    // The batch merges both, dropping its own members and the done blocker.
    expect(
      getBlockingTasksForMany(storedState, ['w1', 'w2']).map((task) => task.title),
    ).toEqual(['External one', 'External two']);
  });

  it('runs the imperative callback when the completion is confirmed', () => {
    setup(blockedPair(), {}, true);
    const onConfirm = jasmine.createSpy('onConfirm');

    service.confirmCompleteAnd('waiting', onConfirm);

    expect(onConfirm).toHaveBeenCalledOnceWith();
  });

  it('does not run the imperative callback when the confirmation is cancelled', () => {
    setup(blockedPair(), {}, false);
    const onConfirm = jasmine.createSpy('onConfirm');

    service.confirmCompleteAnd('waiting', onConfirm);

    expect(onConfirm).not.toHaveBeenCalled();
  });
});
