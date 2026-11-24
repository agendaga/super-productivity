import { signal, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { createMockTask } from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { Task, TaskState } from './task.model';
import { selectTaskFeatureState } from './store/task.selectors';
import { selectAllProjects } from '../project/store/project.selectors';
import { selectTaskRelationshipTypeVocabulary } from '../task-relationship-type/store/task-relationship-type.reducer';
import { buildTaskRelationshipTypeVocabulary } from '../task-relationship-type/task-relationship-type.vocabulary';
import { initialTaskRelationshipTypeState } from '../task-relationship-type/store/task-relationship-type.reducer';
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

  const setup = (tasks: Task[]): TaskRelationshipDisplayService => {
    taskState = signal(stateOf(tasks));
    const storeMock = {
      // Fail loudly on a new selector dependency instead of silently returning
      // an empty signal that would make the assertion pass for the wrong reason.
      selectSignal: (selector: unknown) => {
        if (selector === selectTaskFeatureState) return taskState;
        if (selector === selectAllProjects) return signal([]);
        if (selector === selectTaskRelationshipTypeVocabulary) {
          return signal(
            buildTaskRelationshipTypeVocabulary(
              initialTaskRelationshipTypeState.ids.map(
                (id) => initialTaskRelationshipTypeState.entities[id]!,
              ),
            ),
          );
        }
        throw new Error('Unexpected selector in TaskRelationshipDisplayService');
      },
    };
    TestBed.configureTestingModule({
      providers: [{ provide: Store, useValue: storeMock }],
    });
    return TestBed.inject(TaskRelationshipDisplayService);
  };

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
