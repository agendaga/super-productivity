import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, input, output, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { Store } from '@ngrx/store';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import { NavigateToTaskService } from '../../../../core-ui/navigate-to-task/navigate-to-task.service';
import { TaskService } from '../../task.service';
import { Task, TaskRelationship, TaskState } from '../../task.model';
import { SelectTaskComponent } from '../../select-task/select-task.component';
import { selectAllTasks } from '../../store/task.selectors';
import { selectAppFeaturesConfig } from '../../../config/store/global-config.reducer';
import { selectTaskFeatureState } from '../../store/task.selectors';
import { createMockTask } from '../../../../root-store/meta/task-shared-meta-reducers/test-utils';
import { selectAllProjects } from '../../../project/store/project.selectors';
import { Project } from '../../../project/project.model';
import { selectTaskRelationshipTypeVocabulary } from '../../../task-relationship-type/store/task-relationship-type.reducer';
import { buildTaskRelationshipTypeVocabulary } from '../../../task-relationship-type/task-relationship-type.vocabulary';
import { TaskRelationshipType } from '../../../task-relationship-type/task-relationship-type.model';
import { TaskBlockingService } from '../../task-blocking.service';
import { TaskRelatedTasksPanelComponent } from './task-related-tasks-panel.component';
import { T } from '../../../../t.const';

@Component({
  selector: 'select-task',
  template: '',
})
class SelectTaskStubComponent {
  readonly taskChange = output<Task | string>();
  readonly taskCreate = output<{ title: string; projectId: string | null }>();
  readonly isIncludeParentTasks = input(false);
  readonly excludedTaskIds = input<readonly string[]>([]);
  readonly defaultProjectId = input<string | null>(null);
}

const CAUSES: TaskRelationshipType = {
  id: 'causes',
  forwardLabel: 'causes',
  inverseLabel: 'caused by',
  modified: 0,
};
const RELATED_TO: TaskRelationshipType = {
  id: 'related-to',
  forwardLabel: 'related to',
  modified: 0,
};
const VOCABULARY = buildTaskRelationshipTypeVocabulary([CAUSES, RELATED_TO]);

const rel = (
  targetTaskId: string,
  typeId: string,
  reversed?: boolean,
): TaskRelationship => ({
  targetTaskId,
  typeId,
  ...(reversed ? { reversed: true } : {}),
});

const stateOf = (tasks: Task[]): TaskState => ({
  ids: tasks.map((t) => t.id),
  entities: Object.fromEntries(tasks.map((t) => [t.id, t])),
  currentTaskId: null,
  selectedTaskId: null,
  lastCurrentTaskId: null,
  isDataLoaded: true,
});

describe('TaskRelatedTasksPanelComponent', () => {
  let fixture: ComponentFixture<TaskRelatedTasksPanelComponent>;
  let mockTaskService: jasmine.SpyObj<TaskService>;
  let mockNavigate: jasmine.SpyObj<NavigateToTaskService>;

  const setup = async (
    tasks: Task[],
    sourceId: string,
    projects: Project[] = [],
  ): Promise<void> => {
    const taskState = stateOf(tasks);
    const mockStore = {
      selectSignal: (selector: unknown) => {
        if (selector === selectTaskRelationshipTypeVocabulary) return signal(VOCABULARY);
        if (selector === selectTaskFeatureState) return signal(taskState);
        if (selector === selectAllProjects) return signal(projects);
        if (selector === selectAppFeaturesConfig)
          return signal({ isRelatedTasksEnabled: true });
        throw new Error('Unexpected selector');
      },
      select: (selector: unknown) => (selector === selectAllTasks ? of(tasks) : of([])),
      dispatch: () => undefined,
    };
    mockTaskService = jasmine.createSpyObj('TaskService', ['update', 'add']);
    mockNavigate = jasmine.createSpyObj('NavigateToTaskService', ['navigate']);

    await TestBed.configureTestingModule({
      imports: [TaskRelatedTasksPanelComponent, TranslateModule.forRoot()],
      providers: [
        { provide: Store, useValue: mockStore },
        { provide: TaskService, useValue: mockTaskService },
        {
          provide: TaskBlockingService,
          useValue: { isEnabled: () => true },
        },
        { provide: NavigateToTaskService, useValue: mockNavigate },
      ],
    })
      .overrideComponent(TaskRelatedTasksPanelComponent, {
        remove: { imports: [SelectTaskComponent] },
        add: { imports: [SelectTaskStubComponent] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(TaskRelatedTasksPanelComponent);
    fixture.componentRef.setInput(
      'task',
      tasks.find((t) => t.id === sourceId),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  const rows = (): HTMLElement[] =>
    Array.from(fixture.nativeElement.querySelectorAll('.related-tasks-panel__item'));

  const picker = (): SelectTaskStubComponent =>
    fixture.debugElement.query(By.directive(SelectTaskStubComponent))
      .componentInstance as SelectTaskStubComponent;

  const chooseType = (type: string): void => {
    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    select.value = type;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  };

  it('shows each related task with the label read from this task', async () => {
    await setup(
      [
        createMockTask({ id: 'a', title: 'Source', relationships: [rel('b', 'blocks')] }),
        createMockTask({ id: 'b', title: 'Target' }),
        createMockTask({
          id: 'c',
          title: 'Blocker',
          relationships: [rel('a', 'blocks')],
        }),
      ],
      'a',
    );

    const texts = rows().map((row) => row.textContent ?? '');
    expect(texts.length).toBe(2);
    expect(texts[0]).toContain(T.F.TASK.RELATED_TASKS.TYPE_BLOCKS);
    expect(texts[0]).toContain('Target');
    expect(texts[1]).toContain(T.F.TASK.RELATED_TASKS.TYPE_BLOCKED_BY);
    expect(texts[1]).toContain('Blocker');

    (rows()[0].querySelector('.related-tasks-panel__open') as HTMLElement).click();

    expect(mockNavigate.navigate).toHaveBeenCalledOnceWith('b', false);
  });

  it('marks a different-project related task with its project icon, same-project without', async () => {
    const otherProject = {
      id: 'p2',
      title: 'Other Project',
      icon: 'list_alt',
    } as unknown as Project;
    await setup(
      [
        createMockTask({
          id: 'a',
          title: 'Source',
          projectId: 'p1',
          relationships: [rel('b', 'blocks'), rel('c', 'blocks')],
        }),
        createMockTask({ id: 'b', title: 'Elsewhere', projectId: 'p2' }),
        createMockTask({ id: 'c', title: 'SamePlace', projectId: 'p1' }),
      ],
      'a',
      [otherProject],
    );

    const rowOf = (title: string): HTMLElement =>
      rows().find((row) => (row.textContent ?? '').includes(title)) as HTMLElement;

    const icon = rowOf('Elsewhere').querySelector(
      'task-relationship-project-icon.related-tasks-panel__project-icon',
    );
    expect(icon).not.toBeNull();
    expect(icon?.textContent).toContain('list_alt');
    expect(
      rowOf('SamePlace').querySelector('.related-tasks-panel__project-icon'),
    ).toBeNull();
  });

  it('adds the chosen type to this task only, keeping its existing relationships', async () => {
    await setup(
      [
        createMockTask({ id: 'a', title: 'Source', relationships: [rel('c', 'causes')] }),
        createMockTask({ id: 'b', title: 'Target' }),
        createMockTask({ id: 'c', title: 'Other' }),
      ],
      'a',
    );

    chooseType('causes:f');
    picker().taskChange.emit(createMockTask({ id: 'b', title: 'Target' }));

    expect(mockTaskService.update).toHaveBeenCalledOnceWith('a', {
      relationships: [rel('c', 'causes'), rel('b', 'causes')],
    });
  });

  it('offers every relationship label and stores the inverse reading selected here', async () => {
    await setup(
      [
        createMockTask({ id: 'a', title: 'Source' }),
        createMockTask({ id: 'b', title: 'Target' }),
      ],
      'a',
    );

    const select = fixture.nativeElement.querySelector('select') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      'blocks:f',
      'blocks:r',
      'causes:f',
      'causes:r',
      'related-to:f',
    ]);

    chooseType('blocks:r');
    picker().taskChange.emit(createMockTask({ id: 'b', title: 'Target' }));

    expect(mockTaskService.update).toHaveBeenCalledOnceWith('a', {
      relationships: [rel('b', 'blocks', true)],
    });
  });

  it('wraps long related-task titles while keeping the remove control available', async () => {
    await setup(
      [
        createMockTask({
          id: 'a',
          title: 'Source',
          relationships: [rel('b', 'blocks')],
        }),
        createMockTask({
          id: 'b',
          title:
            'A very long related task title that should wrap instead of overlapping its remove control',
        }),
      ],
      'a',
    );

    const row = rows()[0];
    const title = row.querySelector('.related-tasks-panel__title') as HTMLElement;

    expect(getComputedStyle(title).whiteSpace).toBe('normal');
    expect(row.querySelector('.related-tasks-panel__remove')).not.toBeNull();
  });

  it('stores a relationship created from the higher-ID task on the lower-ID task with its inverse label', async () => {
    await setup(
      [
        createMockTask({ id: 'a', title: 'Lower' }),
        createMockTask({ id: 'z', title: 'Higher' }),
      ],
      'z',
    );

    chooseType('blocks:f');
    picker().taskChange.emit(createMockTask({ id: 'a', title: 'Lower' }));

    expect(mockTaskService.update).toHaveBeenCalledOnceWith('a', {
      relationships: [rel('z', 'blocks', true)],
    });
  });

  it('keeps keys pressed on the type select from reaching the surrounding panel', async () => {
    await setup([createMockTask({ id: 'a', title: 'Source' })], 'a');
    const onKeydown = jasmine.createSpy('onKeydown');
    fixture.nativeElement.addEventListener('keydown', onKeydown);

    fixture.nativeElement
      .querySelector('select')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));

    expect(onKeydown).not.toHaveBeenCalled();
  });

  it('does not add anything for a typed title that is not a picked task', async () => {
    await setup([createMockTask({ id: 'a', title: 'Source' })], 'a');

    picker().taskChange.emit('half typed');

    expect(mockTaskService.update).not.toHaveBeenCalled();
  });

  describe('targets offered by the picker', () => {
    const excluded = (): readonly string[] => picker().excludedTaskIds();

    it('offers parent tasks as targets', async () => {
      await setup([createMockTask({ id: 'a', title: 'Source' })], 'a');

      expect(picker().isIncludeParentTasks()).toBeTrue();
    });

    it('excludes the source task, its parent, its subtasks and any subtask', async () => {
      await setup(
        [
          createMockTask({ id: 'p', title: 'Parent', subTaskIds: ['a', 'c'] }),
          createMockTask({ id: 'a', title: 'Source', parentId: 'p', subTaskIds: ['s'] }),
          createMockTask({ id: 's', title: 'Sub', parentId: 'a' }),
          createMockTask({ id: 'c', title: 'Sibling', parentId: 'p' }),
          createMockTask({ id: 'b', title: 'Other' }),
        ],
        'a',
      );

      expect(excluded()).toEqual(jasmine.arrayWithExactContents(['a', 'p', 's', 'c']));
    });

    it('excludes a subtask of an unrelated parent while offering that parent', async () => {
      await setup(
        [
          createMockTask({ id: 'a', title: 'Source' }),
          createMockTask({ id: 'u', title: 'Unrelated parent', subTaskIds: ['v'] }),
          createMockTask({ id: 'v', title: 'Unrelated parent sub', parentId: 'u' }),
        ],
        'a',
      );

      expect(excluded()).toContain('v');
      expect(excluded()).not.toContain('u');
    });

    it('excludes targets already related with the chosen type, stored on either side', async () => {
      await setup(
        [
          createMockTask({
            id: 'a',
            title: 'Source',
            relationships: [rel('b', 'blocks')],
          }),
          createMockTask({ id: 'b', title: 'Target' }),
          createMockTask({
            id: 'c',
            title: 'Mirrored',
            relationships: [rel('a', 'blocks', true)],
          }),
          createMockTask({ id: 'd', title: 'Free' }),
        ],
        'a',
      );

      chooseType('blocks:f');

      expect(excluded()).toEqual(jasmine.arrayWithExactContents(['a', 'b', 'c']));
    });

    it('updates the excluded targets when the chosen type changes', async () => {
      await setup(
        [
          createMockTask({
            id: 'a',
            title: 'Source',
            relationships: [rel('b', 'related-to')],
          }),
          createMockTask({ id: 'b', title: 'Target' }),
        ],
        'a',
      );
      chooseType('related-to:f');
      expect(excluded()).toContain('b');

      chooseType('blocks:f');

      expect(excluded()).not.toContain('b');
    });
  });

  it('removes a relationship stored on this task', async () => {
    await setup(
      [
        createMockTask({ id: 'a', title: 'Source', relationships: [rel('b', 'blocks')] }),
        createMockTask({ id: 'b', title: 'Target' }),
      ],
      'a',
    );

    (
      fixture.nativeElement.querySelector('.related-tasks-panel__remove') as HTMLElement
    ).click();

    expect(mockTaskService.update).toHaveBeenCalledOnceWith('a', { relationships: [] });
  });

  it('removes a relationship stored on the other task from this end', async () => {
    await setup(
      [
        createMockTask({ id: 'a', title: 'Lower', relationships: [rel('z', 'blocks')] }),
        createMockTask({ id: 'z', title: 'Higher' }),
      ],
      'z',
    );

    (
      fixture.nativeElement.querySelector('.related-tasks-panel__remove') as HTMLElement
    ).click();

    expect(mockTaskService.update).toHaveBeenCalledOnceWith('a', { relationships: [] });
  });

  it('cleans a concurrently duplicated fact with one removal click per stored copy', async () => {
    await setup(
      [
        createMockTask({ id: 'a', title: 'Lower', relationships: [rel('z', 'blocks')] }),
        createMockTask({
          id: 'z',
          title: 'Higher',
          relationships: [rel('a', 'blocks', true)],
        }),
      ],
      'z',
    );

    // First click: this task's list holds the mirrored copy, so it targets z.
    (
      fixture.nativeElement.querySelector('.related-tasks-panel__remove') as HTMLElement
    ).click();

    expect(mockTaskService.update).toHaveBeenCalledOnceWith('z', { relationships: [] });

    // The canonical copy on the holder ('a') still displays; its removal
    // targets the holder. (In the live app the store re-derives the row
    // between the clicks; the mock's static read makes the direct call the
    // honest way to exercise the second removal.)
    const row = fixture.componentInstance.rows()[0];
    fixture.componentInstance.removeRelationship({
      related: row.related,
      isStoredHere: false,
      typeId: row.typeId,
      isReversed: row.isReversed,
    });

    expect(mockTaskService.update).toHaveBeenCalledTimes(2);
    expect(mockTaskService.update).toHaveBeenCalledWith('a', { relationships: [] });
  });

  it('omits a target that is not among live tasks and keeps the stored relationship', async () => {
    // An archived (or otherwise not-loaded) target has no live entity, so the
    // row is hidden; the stored relationship stays for the archive to carry.
    const source = createMockTask({
      id: 'a',
      title: 'Source',
      relationships: [rel('c', 'blocks')],
    });
    // 'c' is not in the live task state, as an archived target is not.
    await setup([source], 'a');

    expect(rows()).toHaveSize(0);
    expect(source.relationships).toEqual([rel('c', 'blocks')]);
  });

  describe('creating a task from the picker', () => {
    it('creates a related task and links it in the same add op', async () => {
      await setup([createMockTask({ id: 'a', title: 'Source' })], 'a');

      chooseType('blocks:f');
      picker().taskCreate.emit({ title: 'Blocker', projectId: 'p1' });

      expect(mockTaskService.add).toHaveBeenCalledOnceWith(
        'Blocker',
        false,
        jasmine.objectContaining({
          projectId: 'p1',
          // The created task holds the relationship: created-with-new stores
          // the inverse reading ("source blocks new" = new "blocked by" source).
          relationships: [rel('a', 'blocks', true)],
        }),
      );
      // The pre-generated ID sorts below the source's, so the created task is
      // the canonical holder.
      const additional = mockTaskService.add.calls.mostRecent().args[2] as {
        id: string;
      };
      expect(additional.id < 'a').toBeTrue();
      expect(mockTaskService.update).not.toHaveBeenCalled();
    });

    it('stores the inverse reading on the created holder', async () => {
      await setup([createMockTask({ id: 'a', title: 'Source' })], 'a');

      chooseType('blocks:f');
      picker().taskCreate.emit({ title: 'Peer', projectId: null });

      expect(mockTaskService.add).toHaveBeenCalledOnceWith(
        'Peer',
        false,
        jasmine.objectContaining({
          relationships: [rel('a', 'blocks', true)],
        }),
      );
      expect(mockTaskService.update).not.toHaveBeenCalled();
    });

    it('offers the source task project as the picker default project', async () => {
      await setup([createMockTask({ id: 'a', title: 'Source', projectId: 'work' })], 'a');

      expect(picker().defaultProjectId()).toBe('work');
    });
  });
});
