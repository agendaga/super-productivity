import { selectAppFeaturesConfig } from '../config/store/global-config.reducer';
import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { Task, TaskState } from './task.model';
import { selectTaskFeatureState } from './store/task.selectors';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectTaskRelationshipTypeVocabulary } from '../task-relationship-type/store/task-relationship-type.reducer';
import { buildTaskRelationshipTypeVocabulary } from '../task-relationship-type/task-relationship-type.vocabulary';
import { TaskRelationshipDisplayService } from './task-relationship-display.service';

const stateOf = (tasks: Task[]): TaskState => ({
  ids: tasks.map((task) => task.id),
  entities: Object.fromEntries(tasks.map((task) => [task.id, task])),
  currentTaskId: null,
  selectedTaskId: null,
  lastCurrentTaskId: null,
  isDataLoaded: true,
});

describe('TaskRelationshipDisplayService', () => {
  let taskState: WritableSignal<TaskState>;

  const features = signal({ isRelatedTasksEnabled: true });
  const setup = (tasks: Task[]): TaskRelationshipDisplayService => {
    features.set({ isRelatedTasksEnabled: true });
    taskState = signal(stateOf(tasks));
    const storeMock = {
      // Fail loudly on a new selector dependency instead of silently returning
      // an empty signal that would make the assertion pass for the wrong reason.
      selectSignal: (selector: unknown) => {
        if (selector === selectAppFeaturesConfig) return features;
        if (selector === selectTaskFeatureState) return taskState;
        if (selector === selectAllProjects) return signal([]);
        if (selector === selectTaskRelationshipTypeVocabulary) {
          return signal(buildTaskRelationshipTypeVocabulary([]));
        }
        throw new Error('Unexpected selector in TaskRelationshipDisplayService');
      },
    };
    TestBed.configureTestingModule({
      providers: [{ provide: Store, useValue: storeMock }],
    });
    return TestBed.inject(TaskRelationshipDisplayService);
  };

  it('does not traverse links before first demand or on disabled updates', () => {
    const read = jasmine
      .createSpy('relationships')
      .and.returnValue([{ targetTaskId: 'b', typeId: 'blocks' }]);
    const a = Object.defineProperty(createMockTask({ id: 'a' }), 'relationships', {
      get: read,
    });
    const tasks = [a, createMockTask({ id: 'b' })];
    const service = setup(tasks);
    TestBed.flushEffects();
    expect(read).not.toHaveBeenCalled();
    features.set({ isRelatedTasksEnabled: false });
    const links = service.relatedTasksForTask('a');
    taskState.set(stateOf([...tasks, createMockTask({ id: 'c' })]));
    TestBed.flushEffects();
    expect(links()).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    features.set({ isRelatedTasksEnabled: true });
    TestBed.flushEffects();
    expect(links().length).toBe(1);
    read.calls.reset();
    features.set({ isRelatedTasksEnabled: false });
    TestBed.flushEffects();
    taskState.set(stateOf(tasks));
    TestBed.flushEffects();
    expect(read).not.toHaveBeenCalled();
    expect(links()).toEqual([]);
  });

  it('prunes the signal of a task that leaves the task state', () => {
    const a = createMockTask({ id: 'a' });
    // Stored on the higher-ID end: the read side merges it for both ends.
    const b = createMockTask({
      id: 'b',
      relationships: [{ targetTaskId: 'a', typeId: 'blocks', reversed: true }],
    });
    const service = setup([a, b]);

    const aSignal = service.relatedTasksForTask('a');
    const bSignal = service.relatedTasksForTask('b');
    TestBed.flushEffects();
    expect(service.relatedTasksForTask('b')).toBe(bSignal);
    expect(bSignal().length).toBe(1);

    // b is deleted: its signal is pruned (a re-request re-creates it), and a's
    // signal flips to empty.
    taskState.set(stateOf([a]));
    TestBed.flushEffects();

    expect(aSignal()).toEqual([]);
    const bAgain = service.relatedTasksForTask('b');
    expect(bAgain).not.toBe(bSignal);
    expect(bAgain()).toEqual([]);
  });

  it('updates a held signal when the task state changes', () => {
    const a = createMockTask({ id: 'a' });
    const b = createMockTask({ id: 'b' });
    const service = setup([a, b]);

    const aSignal = service.relatedTasksForTask('a');
    TestBed.flushEffects();
    expect(aSignal()).toEqual([]);

    const bWithLink = createMockTask({
      id: 'b',
      relationships: [{ targetTaskId: 'a', typeId: 'blocks', reversed: true }],
    });
    taskState.set(stateOf([a, bWithLink]));
    TestBed.flushEffects();

    expect(aSignal().length).toBe(1);
    expect(aSignal()[0].typeId).toBe('blocks');
    expect(aSignal()[0].isReversed).toBe(false);
  });
});
